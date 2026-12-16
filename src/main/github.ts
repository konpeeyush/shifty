import { app, net, safeStorage } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { DeviceCode, GitHubUser, PullRequestInfo, RepoInfo } from '../shared/types'

export type { DeviceCode, GitHubUser, RepoInfo }

/**
 * GitHub sign-in and API, for collaborating through the user's own repos (no Shifty server).
 * Sign-in uses the OAuth device flow: the app shows a code, the user confirms it on github.com.
 * It needs only the OAuth app's public client id. Without one (or as a shortcut), the GitHub
 * CLI's token is used when `gh` is installed and signed in. The token is stored encrypted.
 */

/** Shifty's GitHub OAuth app (device flow). Public by design: device flow needs no client secret. */
export const GITHUB_CLIENT_ID = process.env.SHIFTY_GITHUB_CLIENT_ID || 'Ov23liazNvgqT3gSQTXj'
const SCOPES = 'repo read:user'

const tokenPath = () => join(app.getPath('userData'), 'github-token')
/** Present after Sign out: the GitHub CLI's login is ignored too, until the next sign-in. */
const signedOutPath = () => join(app.getPath('userData'), 'github-signed-out')

let cached: { token: string; source: 'app' | 'gh' } | null | undefined

async function readStored(): Promise<string | null> {
  try {
    const buf = await fs.readFile(tokenPath())
    return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : null
  } catch {
    return null
  }
}

/** Token from the GitHub CLI, if it's installed and signed in. */
function ghToken(): Promise<string | null> {
  const candidates = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
  const bin = candidates.find((p) => existsSync(p)) ?? 'gh'
  return new Promise((resolve) => {
    execFile(bin, ['auth', 'token'], { timeout: 5000 }, (err, out) => resolve(err ? null : out.trim() || null))
  })
}

export async function getToken(): Promise<{ token: string; source: 'app' | 'gh' } | null> {
  if (cached !== undefined) return cached
  const stored = await readStored()
  if (stored) return (cached = { token: stored, source: 'app' })
  // SHIFTY_NO_GH_CLI=1: ignore the GitHub CLI's login (to try Shifty's own sign-in).
  const skipCli = process.env.SHIFTY_NO_GH_CLI === '1' || existsSync(signedOutPath())
  const gh = skipCli ? null : await ghToken()
  return (cached = gh ? { token: gh, source: 'gh' } : null)
}

async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const auth = await getToken()
  if (!auth) throw new Error('Sign in to GitHub first')
  const res = await net.fetch(`https://api.github.com${path}`, {
    method: init.method ?? 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${auth.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {})
    },
    body: init.body ? JSON.stringify(init.body) : undefined
  })
  const json = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    const msg = json as { message?: string; errors?: { message?: string; code?: string }[] } | null
    // status and code ride along so callers can tell "already exists" or "signed out" from a failure.
    throw Object.assign(new Error(msg?.errors?.[0]?.message ?? msg?.message ?? `GitHub returned ${res.status}`), {
      status: res.status,
      code: msg?.errors?.[0]?.code
    })
  }
  return json as T
}

let userCache: GitHubUser | null = null

/**
 * The signed-in account: null when signed out (no token, or GitHub rejects it). Throws when
 * GitHub can't be reached, so a passing network problem isn't mistaken for a sign-out.
 */
export async function checkUser(): Promise<GitHubUser | null> {
  const auth = await getToken()
  if (!auth) return null
  if (userCache) return userCache
  try {
    const u = await api<{ id: number; login: string; name: string | null; avatar_url: string }>('/user')
    return (userCache = {
      login: u.login,
      name: u.name,
      avatarUrl: u.avatar_url,
      email: `${u.id}+${u.login}@users.noreply.github.com`,
      source: auth.source
    })
  } catch (e) {
    if ((e as { status?: number }).status === 401) return null
    throw e
  }
}

/** The signed-in account, or null when signed out or GitHub can't be reached. */
export const currentUser = () => checkUser().catch(() => null)

export async function signOut() {
  cached = null
  userCache = null
  await fs.rm(tokenPath(), { force: true })
  // A GitHub CLI login isn't ours to remove: Shifty just stops using it.
  await fs.writeFile(signedOutPath(), '').catch(() => undefined)
}

// ---------- device flow ----------

const form = async (url: string, body: Record<string, string>) => {
  const res = await net.fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString()
  })
  return (await res.json()) as Record<string, unknown>
}

export async function startDeviceFlow(): Promise<DeviceCode> {
  if (!GITHUB_CLIENT_ID) throw new Error('GitHub sign-in isn’t set up in this build. Sign in with the GitHub CLI (gh auth login) instead.')
  const r = await form('https://github.com/login/device/code', { client_id: GITHUB_CLIENT_ID, scope: SCOPES })
  if (typeof r.device_code !== 'string') throw new Error(String(r.error_description ?? 'GitHub didn’t start the sign-in'))
  return {
    userCode: String(r.user_code),
    verificationUri: String(r.verification_uri),
    deviceCode: r.device_code,
    interval: Number(r.interval ?? 5),
    expiresIn: Number(r.expires_in ?? 900)
  }
}

/** Waits until the user confirms the code on github.com (or it expires / is cancelled). */
export async function finishDeviceFlow(code: DeviceCode, cancelled: () => boolean): Promise<GitHubUser> {
  let interval = code.interval
  const until = Date.now() + code.expiresIn * 1000
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, interval * 1000))
    if (cancelled()) throw new Error('Sign-in cancelled')
    const r = await form('https://github.com/login/oauth/access_token', {
      client_id: GITHUB_CLIENT_ID,
      device_code: code.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    })
    if (typeof r.access_token === 'string') {
      if (safeStorage.isEncryptionAvailable()) await fs.writeFile(tokenPath(), safeStorage.encryptString(r.access_token))
      await fs.rm(signedOutPath(), { force: true })
      cached = { token: r.access_token, source: 'app' }
      userCache = null
      const user = await currentUser()
      if (!user) throw new Error('Signed in, but GitHub didn’t return the account')
      return user
    }
    if (r.error === 'slow_down') interval += 5
    else if (r.error !== 'authorization_pending') throw new Error(String(r.error_description ?? r.error ?? 'Sign-in failed'))
  }
  throw new Error('The sign-in code expired. Try again.')
}

// ---------- repos ----------

const toRepo = (r: { full_name: string; private: boolean; clone_url: string; html_url: string; default_branch: string; description?: string | null; pushed_at?: string | null; updated_at?: string | null }): RepoInfo => ({
  description: r.description ?? null,
  updatedAt: Date.parse(r.pushed_at ?? r.updated_at ?? '') || 0,
  fullName: r.full_name,
  private: r.private,
  cloneUrl: r.clone_url,
  htmlUrl: r.html_url,
  defaultBranch: r.default_branch
})

export async function createRepo(name: string, isPrivate: boolean, description?: string): Promise<RepoInfo> {
  return toRepo(await api('/user/repos', { method: 'POST', body: { name, private: isPrivate, description, auto_init: false } }))
}

/** Repos the user can push to, most recently updated first. */
export async function listRepos(): Promise<RepoInfo[]> {
  const list = await api<Parameters<typeof toRepo>[0][]>('/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member')
  // Newest push first: GitHub's own "updated" order also counts stars and settings changes.
  return list.map(toRepo).sort((a, b) => b.updatedAt - a.updatedAt)
}

// ---------- issues (comments) ----------

export interface IssueData {
  number: number
  html_url: string
  title: string
  body: string | null
  state: 'open' | 'closed'
  state_reason: 'completed' | 'not_planned' | 'reopened' | null
  comments: number
  created_at: string
  updated_at: string
  user: { login: string; avatar_url: string } | null
  pull_request?: unknown
}
export interface IssueCommentData {
  id: number
  body: string
  created_at: string
  user: { login: string; avatar_url: string } | null
}

const repoPath = (fullName: string) => `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`
const labelsReady = new Set<string>()

/** Makes sure the repo has the label Shifty puts on comment issues. */
export async function ensureLabel(fullName: string, name: string, color: string, description: string) {
  if (labelsReady.has(fullName)) return
  try {
    await api(`${repoPath(fullName)}/labels`, { method: 'POST', body: { name, color, description } })
  } catch (e) {
    // 422 already_exists = it's there; anything else is reported by the issue call that follows.
    const err = e as { status?: number; code?: string }
    if (!(err.status === 422 && err.code === 'already_exists')) return
  }
  labelsReady.add(fullName)
}

export const createIssue = (fullName: string, title: string, body: string, labels: string[]) =>
  api<IssueData>(`${repoPath(fullName)}/issues`, { method: 'POST', body: { title, body, labels } })

export const updateIssue = (fullName: string, number: number, patch: { title?: string; body?: string; state?: 'open' | 'closed'; state_reason?: 'completed' | 'not_planned' | 'reopened' }) =>
  api<IssueData>(`${repoPath(fullName)}/issues/${number}`, { method: 'PATCH', body: patch })

/** Every issue with the label, open and closed (up to 500). */
/** Issues with the label (up to 500); complete = false when there were more than that. */
export async function listIssues(fullName: string, label: string): Promise<{ issues: IssueData[]; complete: boolean }> {
  const out: IssueData[] = []
  for (let page = 1; page <= 5; page++) {
    const list = await api<IssueData[]>(`${repoPath(fullName)}/issues?labels=${encodeURIComponent(label)}&state=all&per_page=100&page=${page}`)
    out.push(...list.filter((i) => !i.pull_request))
    if (list.length < 100) return { issues: out, complete: true }
  }
  return { issues: out, complete: false }
}

export const listIssueComments = (fullName: string, number: number) => api<IssueCommentData[]>(`${repoPath(fullName)}/issues/${number}/comments?per_page=100`)

export const createIssueComment = (fullName: string, number: number, body: string) =>
  api<IssueCommentData>(`${repoPath(fullName)}/issues/${number}/comments`, { method: 'POST', body: { body } })

// ---------- commit avatars ----------

const avatarBySha = new Map<string, string | null>()

/**
 * GitHub pictures for commit authors. A GitHub noreply email names the account directly; the
 * signed-in user's own commits use their picture; other commits already on GitHub are looked up
 * once (one request per branch) and remembered.
 */
export async function commitAvatars(fullName: string | undefined, branch: string | undefined, commits: { oid: string; email?: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const me = await currentUser()
  const missing: string[] = []
  for (const c of commits) {
    const id = c.email?.match(/^(\d+)\+[^@]+@users\.noreply\.github\.com$/i)?.[1]
    if (id) out.set(c.oid, `https://avatars.githubusercontent.com/u/${id}?v=4`)
    else if (me && c.email && c.email.toLowerCase() === me.email.toLowerCase()) out.set(c.oid, me.avatarUrl)
    else if (avatarBySha.has(c.oid)) {
      const a = avatarBySha.get(c.oid)
      if (a) out.set(c.oid, a)
    } else missing.push(c.oid)
  }
  if (missing.length && fullName && branch && me) {
    try {
      const list = await api<{ sha: string; author: { avatar_url: string } | null }[]>(`/repos/${fullName}/commits?sha=${encodeURIComponent(branch)}&per_page=100`)
      for (const c of list) avatarBySha.set(c.sha, c.author?.avatar_url ?? null)
    } catch {
      // offline or not pushed: initials it is
    }
    for (const oid of missing) {
      if (!avatarBySha.has(oid)) avatarBySha.set(oid, null)
      const a = avatarBySha.get(oid)
      if (a) out.set(oid, a)
    }
  }
  return out
}

// ---------- pull requests ----------

interface PullData {
  number: number
  title: string
  html_url: string
  state: 'open' | 'closed'
  draft?: boolean
  merged_at: string | null
  updated_at: string
  comments?: number
  review_comments?: number
  base: { ref: string }
  head: { ref: string; sha: string }
  user: { login: string; avatar_url: string } | null
  requested_reviewers?: { login: string; avatar_url: string }[]
}

/** The repo's settings Shifty needs: default branch and visibility. */
export async function repoInfo(fullName: string): Promise<RepoInfo> {
  return toRepo(await api(repoPath(fullName)))
}

/** Latest review per reviewer, plus who is still asked to review. */
async function reviewsOf(fullName: string, pr: PullData): Promise<PullRequestInfo['reviews']> {
  const list = await api<{ user: { login: string; avatar_url: string } | null; state: string }[]>(`${repoPath(fullName)}/pulls/${pr.number}/reviews?per_page=100`).catch(() => [])
  const by = new Map<string, PullRequestInfo['reviews'][number]>()
  for (const r of list) {
    if (!r.user) continue
    const state = r.state === 'APPROVED' ? 'approved' : r.state === 'CHANGES_REQUESTED' ? 'changes' : r.state === 'COMMENTED' ? 'commented' : null
    if (!state) continue
    // A comment doesn't undo an approval or a change request.
    const cur = by.get(r.user.login)
    if (state === 'commented' && cur && cur.state !== 'commented') continue
    by.set(r.user.login, { login: r.user.login, avatarUrl: r.user.avatar_url, state })
  }
  for (const u of pr.requested_reviewers ?? []) if (!by.has(u.login)) by.set(u.login, { login: u.login, avatarUrl: u.avatar_url, state: 'pending' })
  return [...by.values()]
}

/** CI state of a commit, from both commit statuses and check runs (undefined: no checks). */
async function checksOf(fullName: string, sha: string): Promise<PullRequestInfo['checks']> {
  const [st, runs] = await Promise.all([
    api<{ state: string; total_count: number }>(`${repoPath(fullName)}/commits/${sha}/status`).catch(() => null),
    api<{ check_runs: { status: string; conclusion: string | null }[] }>(`${repoPath(fullName)}/commits/${sha}/check-runs?per_page=100`).catch(() => null)
  ])
  const states: string[] = []
  if (st && st.total_count > 0) states.push(st.state === 'success' ? 'success' : st.state === 'pending' ? 'pending' : 'failure')
  for (const r of runs?.check_runs ?? []) {
    if (r.status !== 'completed') states.push('pending')
    else states.push(['success', 'neutral', 'skipped'].includes(r.conclusion ?? '') ? 'success' : 'failure')
  }
  if (!states.length) return undefined
  return states.includes('failure') ? 'failure' : states.includes('pending') ? 'pending' : 'success'
}

async function toPull(fullName: string, p: PullData): Promise<PullRequestInfo> {
  const full = p.comments === undefined ? await api<PullData>(`${repoPath(fullName)}/pulls/${p.number}`).catch(() => p) : p
  const [reviews, checks] = await Promise.all([reviewsOf(fullName, full), full.state === 'open' ? checksOf(fullName, full.head.sha) : Promise.resolve(undefined)])
  return {
    number: full.number,
    title: full.title,
    url: full.html_url,
    state: full.merged_at ? 'merged' : full.state,
    draft: !!full.draft,
    base: full.base.ref,
    head: full.head.ref,
    author: full.user?.login ?? '',
    avatarUrl: full.user?.avatar_url,
    reviews,
    checks,
    comments: (full.comments ?? 0) + (full.review_comments ?? 0),
    updatedAt: Date.parse(full.updated_at) || 0
  }
}

/** The pull request of a branch: the open one, else the most recent (null when there's none). */
export async function pullForBranch(fullName: string, branch: string): Promise<PullRequestInfo | null> {
  const owner = fullName.split('/')[0]
  const list = await api<PullData[]>(`${repoPath(fullName)}/pulls?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=10&sort=updated&direction=desc`)
  const pick = list.find((p) => p.state === 'open') ?? list[0]
  return pick ? toPull(fullName, pick) : null
}

export async function createPull(fullName: string, opts: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<PullRequestInfo> {
  const p = await api<PullData>(`${repoPath(fullName)}/pulls`, { method: 'POST', body: { title: opts.title, body: opts.body, head: opts.head, base: opts.base, draft: opts.draft } })
  return toPull(fullName, p)
}

// ---------- GitHub Pages (Publish preview) ----------

export interface PagesSite {
  url: string
  /** null: never built yet */
  status: 'built' | 'building' | 'errored' | null
  /** Where it's published from: a branch and folder, or a GitHub Actions workflow */
  source?: { branch: string; path: string }
  workflow: boolean
}

interface PagesData {
  html_url?: string
  status?: string | null
  build_type?: string
  source?: { branch: string; path: string }
}

const toSite = (fullName: string, d: PagesData): PagesSite => {
  const [owner, name] = fullName.split('/')
  return {
    url: (d.html_url ?? `https://${owner.toLowerCase()}.github.io/${name}/`).replace(/\/?$/, '/'),
    status: d.status === 'built' || d.status === 'building' || d.status === 'errored' ? d.status : null,
    source: d.source,
    workflow: d.build_type === 'workflow'
  }
}

/** The repository's GitHub Pages site, or null when it has none. */
export async function pagesSite(fullName: string): Promise<PagesSite | null> {
  try {
    return toSite(fullName, await api<PagesData>(`${repoPath(fullName)}/pages`))
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null
    throw e
  }
}

/** Turns on GitHub Pages, published from the root of `branch`. */
export async function enablePages(fullName: string, branch: string): Promise<PagesSite> {
  try {
    return toSite(fullName, await api<PagesData>(`${repoPath(fullName)}/pages`, { method: 'POST', body: { build_type: 'legacy', source: { branch, path: '/' } } }))
  } catch (e) {
    const err = e as Error & { status?: number }
    if (err.status === 409) return (await pagesSite(fullName))!
    if (err.status === 422 && /plan|private/i.test(err.message))
      throw new Error('GitHub Pages isn’t available for this private repository on your GitHub plan. Make the repository public, or use a plan that includes Pages for private repositories.')
    if (err.status === 403 || err.status === 404) throw new Error('Only the repository’s owner or an admin can turn on GitHub Pages for it.')
    throw err
  }
}

/** Builds the GitHub Pages site again from its branch (after a failed build). */
export async function requestPagesBuild(fullName: string): Promise<void> {
  await api(`${repoPath(fullName)}/pages/builds`, { method: 'POST' })
}

/** The latest commit on a branch on GitHub: when, and its message (null: no such branch). */
export async function branchHead(fullName: string, branch: string): Promise<{ time: number; message: string } | null> {
  try {
    const c = await api<{ commit: { message: string; committer: { date: string } } }>(`${repoPath(fullName)}/commits/${encodeURIComponent(branch)}`)
    return { time: Date.parse(c.commit.committer.date), message: c.commit.message }
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status === 404 || status === 422) return null
    throw e
  }
}
