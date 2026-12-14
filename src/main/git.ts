import * as fs from 'node:fs'
import { join, relative, sep } from 'node:path'
import git from 'isomorphic-git'
import http from 'isomorphic-git/http/node'
import { getToken } from './github'
import { idsForSave, isLayerFile } from './nodes'
import { diffLayers } from './layers'
import { commitMerge, describe, flatTree, planMerge, readSession, writeSession } from './merge'
import type { CompareResult, FileChanges, GitChange as Change, GitCommit, GitHubUser, GitState, MergeChoice, MergeSession, SyncResult } from '../shared/types'

/**
 * Source control for GitHub-linked projects (isomorphic-git: no git install needed).
 * Only a project whose folder is the repo root is managed. Sync is manual, as in VS Code:
 * Save version commits, Sync fetches, merges and pushes.
 */


const dirOf = (root: string) => root

/** Lines Shifty keeps in the project's .gitignore: per-person app state stays local. */
const IGNORE_BLOCK = [
  '# Shifty: per-person app state (frame positions, guides and the icon set are shared)',
  '.canvas/selection.json',
  '.canvas/history/',
  '.canvas/comments.json',
  '.canvas/export.json',
  '.canvas/agent-guide.md',
  '.canvas/merge.json',
  '.DS_Store'
]

export async function ensureGitignore(root: string) {
  const p = join(root, '.gitignore')
  const cur = await fs.promises.readFile(p, 'utf8').catch(() => '')
  const missing = IGNORE_BLOCK.filter((l) => l.startsWith('#') || !cur.split(/\r?\n/).includes(l))
  if (missing.every((l) => l.startsWith('#'))) return
  await fs.promises.writeFile(p, `${cur.replace(/\s*$/, cur ? '\n\n' : '')}${missing.join('\n')}\n`)
}

async function repoRootOf(root: string): Promise<string | null> {
  try {
    return await git.findRoot({ fs, filepath: root })
  } catch {
    return null
  }
}

const githubName = (url?: string) => url?.match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1]

const onAuth = async () => {
  const auth = await getToken()
  if (!auth) throw new Error('Sign in to GitHub first')
  return { username: auth.token, password: 'x-oauth-basic' }
}

async function headOid(dir: string, ref = 'HEAD'): Promise<string | null> {
  try {
    return await git.resolveRef({ fs, dir, ref })
  } catch {
    return null
  }
}

/** Commits on `from` that aren't on `base` (stops after 500). */
async function countSince(dir: string, from: string, base: string | null): Promise<number> {
  if (from === base) return 0
  const log = await git.log({ fs, dir, ref: from, depth: 500 }).catch(() => [])
  const i = base ? log.findIndex((c) => c.oid === base) : -1
  return i === -1 ? log.length : i
}

export async function status(root: string): Promise<GitState> {
  const top = await repoRootOf(root)
  if (!top) return { repo: 'none', changes: [], ahead: 0, behind: 0 }
  if (relative(top, root) !== '') return { repo: 'outer', outerRoot: top, changes: [], ahead: 0, behind: 0 }
  const dir = dirOf(root)
  const branch = (await git.currentBranch({ fs, dir, fullname: false }).catch(() => undefined)) ?? undefined
  const remoteUrl = (await git.getConfig({ fs, dir, path: 'remote.origin.url' }).catch(() => undefined)) as string | undefined
  const changes: Change[] = []
  for (const [path, head, work] of await git.statusMatrix({ fs, dir })) {
    if (head === 0 && work === 2) changes.push({ path, kind: 'added' })
    else if (head === 1 && work === 0) changes.push({ path, kind: 'deleted' })
    else if (head === 1 && work === 2) changes.push({ path, kind: 'modified' })
  }
  changes.sort((a, b) => a.path.localeCompare(b.path))
  const local = await headOid(dir)
  const remote = branch ? await headOid(dir, `refs/remotes/origin/${branch}`) : null
  let ahead = 0
  let behind = 0
  if (local && remote && local !== remote) {
    const [base] = await git.findMergeBase({ fs, dir, oids: [local, remote] }).catch(() => [null])
    ahead = await countSince(dir, local, base ?? null)
    behind = await countSince(dir, remote, base ?? null)
  } else if (local && !remote && remoteUrl) {
    // A branch that isn't on GitHub yet: count from where it left the default branch.
    const main = (await headOid(dir, 'refs/remotes/origin/HEAD')) ?? (await headOid(dir, 'refs/remotes/origin/main')) ?? (await headOid(dir, 'refs/remotes/origin/master'))
    const [base] = main ? await git.findMergeBase({ fs, dir, oids: [local, main] }).catch(() => [null]) : [null]
    ahead = await countSince(dir, local, base ?? null)
  }
  return { repo: 'own', branch, remoteUrl, github: githubName(remoteUrl), hasCommits: !!local, changes, ahead, behind }
}

/** owner/name, branch and version of a project that is its own GitHub repo (null otherwise). Cheap: no file scan. */
export async function githubRepoOf(root: string): Promise<{ fullName: string; branch?: string; head?: string } | null> {
  const top = await repoRootOf(root)
  if (!top || relative(top, root) !== '') return null
  const dir = dirOf(root)
  const url = (await git.getConfig({ fs, dir, path: 'remote.origin.url' }).catch(() => undefined)) as string | undefined
  const fullName = githubName(url)
  if (!fullName) return null
  const branch = (await git.currentBranch({ fs, dir }).catch(() => undefined)) ?? undefined
  return { fullName, branch, head: (await headOid(dir)) ?? undefined }
}

export async function history(root: string, depth = 50): Promise<GitCommit[]> {
  const log = await git.log({ fs, dir: dirOf(root), depth }).catch(() => [])
  return log.map((c) => ({ oid: c.oid, message: c.commit.message.trim(), author: c.commit.author.name, email: c.commit.author.email, time: c.commit.author.timestamp * 1000 }))
}

/** A file's bytes at HEAD (null when it's new). */
export async function readBytesAtHead(root: string, path: string): Promise<Uint8Array | null> {
  const dir = dirOf(root)
  const oid = await headOid(dir)
  if (!oid) return null
  try {
    return (await git.readBlob({ fs, dir, oid, filepath: path.split(sep).join('/') })).blob
  } catch {
    return null
  }
}

/** A file's bytes at a commit (null when it isn't there). */
export async function readBytesAt(root: string, oid: string, path: string): Promise<Uint8Array | null> {
  try {
    return (await git.readBlob({ fs, dir: dirOf(root), oid, filepath: path.split(sep).join('/') })).blob
  } catch {
    return null
  }
}

/** A file's text at HEAD (null when it's new). For diffs. */
export async function readAtHead(root: string, path: string): Promise<string | null> {
  const bytes = await readBytesAtHead(root, path)
  return bytes ? Buffer.from(bytes).toString('utf8') : null
}

const author = (u: GitHubUser) => ({ name: u.name || u.login, email: u.email })

/**
 * Save version: stage every change and commit it. In a project linked to GitHub (or being
 * published to it, `ids`), every layer of the changed design files first gets a node id, so
 * Sync can merge two people's versions layer by layer.
 */
export async function commitAll(root: string, message: string, user: GitHubUser, opts: { ids?: boolean } = {}): Promise<string> {
  const dir = dirOf(root)
  await ensureGitignore(root)
  let st = await status(root)
  if (st.repo !== 'own') throw new Error('This project isn’t a git repository')
  if (!st.changes.length) throw new Error('Nothing to save')
  if (await readSession(root)) throw new Error('Finish or cancel the merge first (Source control shows its conflicts)')
  if (opts.ids ?? !!st.remoteUrl) {
    const files = st.changes.filter((c) => c.kind !== 'deleted' && isLayerFile(c.path)).map((c) => c.path)
    if (files.length && (await idsForSave(root, files))) st = await status(root)
  }
  for (const c of st.changes) {
    if (c.kind === 'deleted') await git.remove({ fs, dir, filepath: c.path })
    else await git.add({ fs, dir, filepath: c.path })
  }
  return git.commit({ fs, dir, message: message.trim() || 'Update design', author: author(user) })
}

/**
 * Sync: fetch, merge GitHub's changes into this branch, push. A fast-forward when only GitHub
 * has new versions; otherwise the merge by layer (merge.ts). Needs a clean working tree (Save
 * version first). Conflicts leave everything as it was and open a merge session: they are
 * resolved on the canvas, then finishMerge writes the merge and pushes.
 */
export async function sync(root: string, user: GitHubUser): Promise<SyncResult> {
  const dir = dirOf(root)
  const st = await status(root)
  if (st.repo !== 'own' || !st.branch || !st.remoteUrl) throw new Error('This project isn’t linked to GitHub')
  if (st.changes.length) throw new Error('Save a version first, then sync')
  const open = await mergeSession(root)
  if (open) return { conflict: open }
  const branch = st.branch
  let pulled = 0
  const remoteHas = await git
    .fetch({ fs, http, dir, remote: 'origin', singleBranch: false, prune: true, onAuth })
    .then(async () => !!(await headOid(dir, `refs/remotes/origin/${branch}`)))
    .catch((e: Error & { code?: string }) => {
      // A new, empty repo has no branch yet: nothing to pull.
      if (e.code === 'NotFoundError' || /Could not find|not found/i.test(e.message)) return false
      throw e
    })
  if (remoteHas) {
    const before = await headOid(dir)
    const theirs = await headOid(dir, `refs/remotes/origin/${branch}`)
    if (theirs && before !== theirs) {
      const [base] = before ? await git.findMergeBase({ fs, dir, oids: [before, theirs] }) : [null]
      pulled = await countSince(dir, theirs, base ?? null)
      if (!before || base === before) {
        // Only GitHub moved on: fast-forward.
        await git.merge({ fs, dir, ours: branch, theirs: `remotes/origin/${branch}`, author: author(user), fastForwardOnly: true })
        await git.checkout({ fs, dir, ref: branch })
      } else if (base !== theirs) {
        const plan = await planMerge(dir, before, theirs)
        if (plan.conflicts.length) {
          await writeSession(root, { branch, ours: before, theirs, choices: {} })
          return { conflict: (await mergeSession(root))! }
        }
        await commitMerge(dir, branch, before, theirs, {}, author(user), 'Merge changes from GitHub')
      }
    }
  }
  const ahead = (await status(root)).ahead
  if (ahead || !remoteHas) await git.push({ fs, http, dir, remote: 'origin', ref: branch, onAuth })
  return { pulled, pushed: ahead }
}

// ---------- merge conflicts ----------

/** The open merge (Sync stopped on conflicts), or null. A session the branch has moved past is dropped. */
export async function mergeSession(root: string): Promise<MergeSession | null> {
  const s = await readSession(root)
  if (!s) return null
  const dir = dirOf(root)
  const branch = await git.currentBranch({ fs, dir }).catch(() => undefined)
  if (branch !== s.branch || (await headOid(dir)) !== s.ours) {
    await writeSession(root, null)
    return null
  }
  const { plan: _plan, ...view } = await describe(root, s)
  return view
}

/** The last plan, so a preview's frame, images and fonts don't each plan the merge again. */
let planCache: { key: string; plan: Promise<Awaited<ReturnType<typeof planMerge>>> } | null = null
const cachedPlan = (dir: string, s: { ours: string; theirs: string; choices: Record<string, MergeChoice> }) => {
  const key = `${dir}|${s.ours}|${s.theirs}|${JSON.stringify(s.choices)}`
  if (planCache?.key !== key) planCache = { key, plan: planMerge(dir, s.ours, s.theirs, s.choices) }
  return planCache.plan
}

/** The merge's version of a file, for the conflict previews: ours / theirs / result (design files marked with data-mid). */
export async function mergePreview(root: string, side: 'ours' | 'theirs' | 'result', path: string): Promise<Uint8Array | string | null> {
  const s = await readSession(root)
  if (!s) return null
  const dir = dirOf(root)
  const f = (await cachedPlan(dir, s)).files.find((x) => x.path === path)
  if (f?.marked) return f.marked[side]
  try {
    if (side !== 'result') return (await git.readBlob({ fs, dir, oid: side === 'theirs' ? s.theirs : s.ours, filepath: path })).blob
    if (!f?.result) return null
    return 'text' in f.result ? f.result.text : (await git.readBlob({ fs, dir, oid: f.result.oid })).blob
  } catch {
    return null
  }
}

/** Records a choice for one conflict (null clears it). */
export async function chooseInMerge(root: string, id: string, choice: MergeChoice | null): Promise<MergeSession | null> {
  const s = await readSession(root)
  if (!s) return null
  if (choice === null) delete s.choices[id]
  else s.choices[id] = choice
  await writeSession(root, s)
  return mergeSession(root)
}

/** Writes the merge with the choices made, then sends it to GitHub. */
export async function finishMerge(root: string, user: GitHubUser): Promise<{ pushed: number }> {
  const s = await readSession(root)
  if (!s) throw new Error('There is no merge to finish')
  const st = await status(root)
  if (st.changes.length) throw new Error('Save or discard your changes first, then finish the merge')
  const dir = dirOf(root)
  if ((await headOid(dir)) !== s.ours) {
    await writeSession(root, null)
    throw new Error('This branch changed since the sync started. Sync again.')
  }
  await commitMerge(dir, s.branch, s.ours, s.theirs, s.choices, author(user), 'Merge changes from GitHub')
  await writeSession(root, null)
  const ahead = (await status(root)).ahead
  if (ahead) await git.push({ fs, http, dir, remote: 'origin', ref: s.branch, onAuth })
  return { pushed: ahead }
}

/** Cancels the merge: nothing was changed, so this only forgets the session. */
export const cancelMerge = (root: string) => writeSession(root, null)

// ---------- per-layer changes ----------

/** What changed since the last saved version, per layer for design files. */
export async function layerChanges(root: string): Promise<FileChanges[]> {
  const st = await status(root)
  if (st.repo !== 'own') return []
  const out: FileChanges[] = []
  for (const c of st.changes) {
    if (!isLayerFile(c.path)) {
      out.push({ path: c.path, kind: c.kind, layers: [] })
      continue
    }
    const before = c.kind === 'added' ? null : await readAtHead(root, c.path)
    const after = c.kind === 'deleted' ? null : await fs.promises.readFile(join(root, c.path), 'utf8').catch(() => null)
    const name = /<title>([^<]*)<\/title>/i.exec(after ?? before ?? '')?.[1]?.trim()
    out.push({ path: c.path, kind: c.kind, name, layers: diffLayers(before, after) })
  }
  return out
}

// ---------- compare branches, pull requests ----------

/** A branch's latest version: this computer's, else GitHub's (as of the last sync). */
export async function branchOid(root: string, name: string): Promise<string | null> {
  const dir = dirOf(root)
  return (await headOid(dir, `refs/heads/${name}`)) ?? (await headOid(dir, `refs/remotes/origin/${name}`))
}

/**
 * What differs between two branches, per layer for design files. `sinceSplit`: only what `to`
 * changed since it left `from` (a pull request's changes); otherwise how the two look now.
 */
export async function compareBranches(root: string, from: string, to: string, sinceSplit = false): Promise<CompareResult> {
  const dir = dirOf(root)
  const a = await branchOid(root, from)
  const b = await branchOid(root, to)
  if (!a || !b) throw new Error(`There is no branch named ${!a ? from : to}`)
  const [split] = sinceSplit ? await git.findMergeBase({ fs, dir, oids: [a, b] }).catch(() => [a]) : [a]
  const start = (split as string | undefined) ?? a
  const [A, B] = await Promise.all([flatTree(dir, start), flatTree(dir, b)])
  const files: FileChanges[] = []
  const text = async (oid?: string) => (oid ? Buffer.from((await git.readBlob({ fs, dir, oid })).blob).toString('utf8') : null)
  for (const path of [...new Set([...A.keys(), ...B.keys()])].sort()) {
    const x = A.get(path)
    const y = B.get(path)
    if (x?.oid === y?.oid) continue
    const kind = !x ? 'added' : !y ? 'deleted' : 'modified'
    if (!isLayerFile(path)) {
      files.push({ path, kind, layers: [] })
      continue
    }
    const before = await text(x?.oid)
    const after = await text(y?.oid)
    const name = /<title>([^<]*)<\/title>/i.exec(after ?? before ?? '')?.[1]?.trim()
    files.push({ path, kind, name, layers: diffLayers(before, after) })
  }
  // Frames first, then components, then everything else.
  const rank = (p: string) => (p.startsWith('design/') ? 0 : p.startsWith('components/') ? 1 : 2)
  files.sort((p, q) => rank(p.path) - rank(q.path) || p.path.localeCompare(q.path))
  return { from: { name: from, oid: start }, to: { name: to, oid: b }, files }
}

/** Sends the current branch to GitHub (before opening a pull request for it). */
export async function pushBranch(root: string): Promise<string> {
  const dir = dirOf(root)
  const st = await status(root)
  if (st.repo !== 'own' || !st.branch || !st.remoteUrl) throw new Error('This project isn’t linked to GitHub')
  if (st.changes.length) throw new Error('Save a version first, then open a pull request')
  await git.push({ fs, http, dir, remote: 'origin', ref: st.branch, onAuth })
  return st.branch
}

// ---------- branches ----------

/** Local branches, then GitHub's branches that aren't here yet (as of the last sync). */
export async function branches(root: string): Promise<{ name: string; remoteOnly: boolean }[]> {
  const dir = dirOf(root)
  const local = await git.listBranches({ fs, dir }).catch(() => [] as string[])
  const remote = await git.listBranches({ fs, dir, remote: 'origin' }).catch(() => [] as string[])
  const out = local.map((name) => ({ name, remoteOnly: false }))
  // gh-pages holds a published preview (Publish preview), not designs to switch to.
  for (const name of remote) if (name !== 'HEAD' && name !== 'gh-pages' && !local.includes(name)) out.push({ name, remoteOnly: true })
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

async function requireClean(root: string, what: string) {
  const st = await status(root)
  if (st.repo !== 'own') throw new Error('This project isn’t a git repository')
  if (st.changes.length) throw new Error(`Save a version first, then ${what}`)
  if (await readSession(root)) throw new Error(`Finish or cancel the merge first, then ${what}`)
}

/** Switch branch (a branch that's only on GitHub gets a local copy). Needs no unsaved changes. */
export async function switchBranch(root: string, name: string) {
  await requireClean(root, 'switch branches')
  await git.checkout({ fs, dir: dirOf(root), ref: name })
}

/** New branch from the current version, switched to. Sync puts it on GitHub. */
export async function createBranch(root: string, name: string) {
  const clean = name.trim().replace(/\s+/g, '-')
  if (!clean) throw new Error('Enter a branch name')
  if (/[~^:?*[\\]|\.\.|@\{|^[-/.]|[/.]$|\.lock$/.test(clean)) throw new Error('That isn’t a valid branch name')
  await git.branch({ fs, dir: dirOf(root), ref: clean, checkout: true })
  return clean
}

/** Throw away the unsaved changes to one file: back to the last saved version (a new file is deleted). */
export async function discard(root: string, path: string) {
  const dir = dirOf(root)
  if ((await readAtHead(root, path)) === null) {
    const abs = join(root, path)
    if (relative(root, abs).startsWith('..')) throw new Error('Not in this project')
    await fs.promises.rm(abs, { force: true })
    return
  }
  await git.checkout({ fs, dir, ref: (await git.currentBranch({ fs, dir })) ?? 'HEAD', filepaths: [path], force: true })
}

/** Publish a local project: make it a repo if needed, first commit, add GitHub as origin, push. */
export async function publish(root: string, cloneUrl: string, user: GitHubUser): Promise<void> {
  const dir = dirOf(root)
  const top = await repoRootOf(root)
  if (top && relative(top, root) !== '') throw new Error('This project is inside another git repository')
  if (!top) await git.init({ fs, dir, defaultBranch: 'main' })
  await ensureGitignore(root)
  const st = await status(root)
  if (st.changes.length) await commitAll(root, st.hasCommits ? 'Update design' : 'Start the design', user, { ids: true })
  const remotes = await git.listRemotes({ fs, dir })
  if (remotes.some((r) => r.remote === 'origin')) await git.deleteRemote({ fs, dir, remote: 'origin' })
  await git.addRemote({ fs, dir, remote: 'origin', url: cloneUrl })
  const branch = (await git.currentBranch({ fs, dir })) || 'main'
  await git.push({ fs, http, dir, remote: 'origin', ref: branch, onAuth })
}

/** Clone a GitHub repo into `dir` (which must not exist or be empty). */
export async function clone(dir: string, cloneUrl: string, defaultBranch = 'main'): Promise<void> {
  await git.clone({ fs, http, dir, url: cloneUrl, singleBranch: true, onAuth })
  // An empty repository has no branch yet; the first version should go to the repo's default
  // branch, not git's built-in "master".
  if (!(await headOid(dir))) await git.writeRef({ fs, dir, ref: 'HEAD', value: `refs/heads/${defaultBranch}`, symbolic: true, force: true })
}
