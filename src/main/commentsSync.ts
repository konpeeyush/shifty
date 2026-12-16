import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Comment, CommentReply, CommentsSyncState } from '../shared/types'
import * as gh from './github'
import { githubRepoOf } from './git'
import { readComments, transformComments } from './comments'
import { previewInfo } from './pages'

/**
 * Comments as GitHub Issues, for projects that are GitHub repos. `.canvas/comments.json` stays
 * each person's local copy (the canvas reads it); this keeps it and the repo's issues in step:
 * a new comment becomes an issue labelled `shifty-comment`, the pin travels in a hidden HTML
 * comment in the body, replies are issue comments, Resolve closes the issue, Delete closes it as
 * "not planned". Issues are fetched when the project opens, on Sync and when the panel opens.
 */

export const LABEL = 'shifty-comment'
const META = /<!--\s*shifty-comment\s+(\{[\s\S]*?\})\s*-->/
/** Between the comment text and Shifty's footer in an issue body. */
const SEP = '\n\n---\n'

interface PinMeta {
  v: 1
  file: string
  selector: string | null
  path?: string
  snippet?: string
  fx: number
  fy: number
  branch?: string
  commit?: string
}

/** Sync state per project, so a slow sync of one project never reports into another. */
const states = new Map<string, CommentsSyncState>()
const stateOf = (root: string): CommentsSyncState => states.get(root) ?? { repo: null, unshared: 0, syncing: false }
let notify: (root: string, list: Comment[] | null, st: CommentsSyncState) => void = () => undefined
/** Called with the new list (or null when only the state changed) so the window can update. */
export function onCommentsSynced(fn: typeof notify) {
  notify = fn
}

const setState = (root: string, patch: Partial<CommentsSyncState>, list: Comment[] | null = null) => {
  const st = { ...stateOf(root), ...patch }
  states.set(root, st)
  notify(root, list, st)
}

const countUnshared = (list: Comment[]) => list.filter((c) => !c.issue && !c.local).length

/** The repo to post to, when the project is on GitHub and someone is signed in. */
async function target(root: string) {
  const repo = await githubRepoOf(root)
  if (!repo) return null
  const user = await gh.currentUser()
  return user ? { ...repo, user } : null
}
type Target = NonNullable<Awaited<ReturnType<typeof target>>>

export async function syncState(root: string): Promise<CommentsSyncState> {
  const t = await target(root)
  const st = { ...stateOf(root), repo: t?.fullName ?? null, unshared: t ? countUnshared(await readComments(root)) : 0 }
  states.set(root, st)
  return st
}

// ---------- issues to close: deleted here, but closing them on GitHub hasn't worked yet ----------

const closingPath = (root: string) => join(root, '.canvas', 'comments-closing.json')

async function readClosing(root: string): Promise<number[]> {
  try {
    const data = JSON.parse(await fs.readFile(closingPath(root), 'utf8'))
    return Array.isArray(data?.issues) ? data.issues.filter((n: unknown) => Number.isInteger(n)) : []
  } catch {
    return []
  }
}

let closingQueue: Promise<unknown> = Promise.resolve()
/** Adds or removes issue numbers, one write at a time. */
const editClosing = (root: string, fn: (list: number[]) => number[]) => {
  const run = closingQueue.then(async () => {
    const list = fn(await readClosing(root))
    await fs.mkdir(join(root, '.canvas'), { recursive: true })
    await fs.writeFile(closingPath(root), JSON.stringify({ issues: list }) + '\n')
  })
  closingQueue = run.catch(() => undefined)
  return run
}

/** Closes a deleted comment's issue as "not planned"; if that fails it's tried again on the next sync. */
async function closeIssue(root: string, fullName: string, number: number) {
  try {
    await gh.updateIssue(fullName, number, { state: 'closed', state_reason: 'not_planned' })
    await editClosing(root, (l) => l.filter((n) => n !== number))
  } catch (e) {
    await editClosing(root, (l) => (l.includes(number) ? l : [...l, number]))
    setState(root, { error: (e as Error).message })
  }
}

// ---------- issue text ----------

/** Frame name from the file's <title>, for the readable line in the issue. */
async function frameTitle(root: string, file: string) {
  const html = await fs.readFile(join(root, file), 'utf8').catch(() => '')
  return html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() || file.split('/').pop()!.replace(/\.html?$/i, '')
}

const layerName = (c: Comment) => (c.path ? c.path.split(' / ').slice(-2).join(' / ') : 'the frame')

function issueTitle(body: string) {
  const line = body.trim().split('\n')[0]
  return line.length > 80 ? `${line.slice(0, 77)}…` : line || 'Design comment'
}

/** The published preview's address per project (Publish preview), so issues can link to the frame. */
const previews = new Map<string, string | null>()
export function setPreviewUrl(root: string, url: string | null) {
  previews.set(root, url)
}
async function previewUrl(root: string, fullName: string) {
  if (!previews.has(root)) previews.set(root, (await previewInfo(fullName).catch(() => null))?.url ?? null)
  return previews.get(root) ?? null
}

async function issueBody(root: string, c: Comment, t: Target) {
  const { branch, head: commit } = t
  const meta: PinMeta = { v: 1, file: c.file, selector: c.selector, path: c.path, snippet: c.snippet, fx: c.fx, fy: c.fy, branch, commit }
  const where = `On **${layerName(c)}** in **${await frameTitle(root, c.file)}** · \`${c.file}\`${branch ? ` · branch \`${branch}\`` : ''}`
  const site = /^(design|components)\/[^?#]+\.html?$/i.test(c.file) ? await previewUrl(root, t.fullName) : null
  const view = site ? ` · [View in the preview](${site}#${encodeURI(c.file)})` : ''
  return `${c.body.trim()}${SEP}${where}${view}\n\n<!-- shifty-comment ${JSON.stringify(meta)} -->`
}

/** The comment text and pin from an issue body (null = not a Shifty comment). */
function parseIssue(body: string | null): { text: string; meta: PinMeta } | null {
  if (!body) return null
  const m = META.exec(body)
  if (!m) return null
  try {
    const meta = JSON.parse(m[1]) as PinMeta
    if (typeof meta.file !== 'string') return null
    // The last one: the comment's own text may contain a Markdown rule.
    const i = body.lastIndexOf(SEP)
    return { text: (i === -1 ? body.slice(0, m.index) : body.slice(0, i)).trim(), meta }
  } catch {
    return null
  }
}

// ---------- local changes → GitHub ----------

const patchOne = (root: string, id: string, patch: Partial<Comment>) =>
  transformComments(root, (list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)))

/** Comments being posted right now (root + id), so two syncs never make two issues for one. */
const posting = new Set<string>()

/** Posts one comment as an issue. On failure it's marked pending and tried again on the next sync. */
async function post(root: string, c: Comment, t: Target) {
  const key = `${root}\n${c.id}`
  if (posting.has(key)) return readComments(root)
  posting.add(key)
  try {
    await gh.ensureLabel(t.fullName, LABEL, 'fcd21f', 'Design comment from Shifty')
    // The latest text and state: it may have been edited or resolved since it was queued.
    const cur = (await readComments(root)).find((x) => x.id === c.id) ?? c
    const issue = await gh.createIssue(t.fullName, issueTitle(cur.body), await issueBody(root, cur, t), [LABEL])
    if (cur.resolved) await gh.updateIssue(t.fullName, issue.number, { state: 'closed', state_reason: 'completed' })
    const list = await patchOne(root, c.id, {
      issue: { number: issue.number, url: issue.html_url, updatedAt: Date.parse(issue.updated_at) },
      author: c.author ?? { login: t.user.login, avatarUrl: t.user.avatarUrl },
      pending: undefined
    })
    // Deleted while it was being posted: close the new issue too.
    if (!list.some((x) => x.id === c.id)) await closeIssue(root, t.fullName, issue.number)
    return list
  } catch (e) {
    setState(root, { error: (e as Error).message })
    return patchOne(root, c.id, { pending: true })
  } finally {
    posting.delete(key)
  }
}

/** Sends a comment's text and resolved state to its issue; until that works it stays `unsent`. */
async function sendChange(root: string, c: Comment, t: Target) {
  if (!c.issue) return
  try {
    await gh.updateIssue(t.fullName, c.issue.number, {
      title: issueTitle(c.body),
      body: await issueBody(root, c, t),
      ...(c.resolved ? { state: 'closed', state_reason: 'completed' } : { state: 'open', state_reason: 'reopened' })
    })
    // Clear the mark only if nothing changed again while this was on its way.
    await transformComments(root, (list) =>
      list.map((x) => (x.id === c.id && x.body === c.body && x.resolved === c.resolved ? { ...x, unsent: undefined } : x))
    )
  } catch (e) {
    setState(root, { error: (e as Error).message })
  }
}

/** A comment was just added: post it (in the background) when the project is on GitHub. */
export async function commentAdded(root: string, c: Comment) {
  const t = await target(root)
  if (!t) return
  const list = await patchOne(root, c.id, { author: { login: t.user.login, avatarUrl: t.user.avatarUrl } })
  notify(root, list, stateOf(root))
  const after = await post(root, { ...c, author: { login: t.user.login, avatarUrl: t.user.avatarUrl } }, t)
  setState(root, { unshared: countUnshared(after) }, after)
}

/** Text or resolved changed: update the issue to match. */
export async function commentsPatched(root: string, before: Comment[], after: Comment[]) {
  const changed = after.filter((c) => {
    const old = before.find((b) => b.id === c.id)
    return old && c.issue && (old.resolved !== c.resolved || old.body !== c.body)
  })
  if (!changed.length) return
  // Marked first, so a sync that reads the issues meanwhile keeps this version over GitHub's.
  const ids = new Set(changed.map((c) => c.id))
  await transformComments(root, (list) => list.map((x) => (ids.has(x.id) ? { ...x, unsent: true } : x)))
  const t = await target(root)
  if (!t) return
  for (const c of changed) await sendChange(root, c, t)
}

/** Deleted here: close the issue as "not planned" (only repo admins can delete issues). */
export async function commentRemoved(root: string, c: Comment) {
  // Not posted yet: if a post is under way, post() closes the new issue when it sees the comment gone.
  const number = c.issue?.number
  if (number === undefined) return
  const t = await target(root)
  if (!t) return void (await editClosing(root, (l) => (l.includes(number) ? l : [...l, number])))
  await closeIssue(root, t.fullName, number)
}

/** Reply to a comment: an issue comment. */
export async function reply(root: string, id: string, body: string): Promise<Comment[]> {
  const t = await target(root)
  if (!t) throw new Error('Sign in to GitHub to reply')
  const c = (await readComments(root)).find((x) => x.id === id)
  if (!c?.issue) throw new Error('This comment isn’t on GitHub yet')
  const r = await gh.createIssueComment(t.fullName, c.issue.number, body.trim())
  const item: CommentReply = { id: r.id, author: r.user?.login ?? t.user.login, avatarUrl: r.user?.avatar_url ?? t.user.avatarUrl, body: r.body, createdAt: Date.parse(r.created_at) }
  return transformComments(root, (list) => list.map((x) => (x.id === id ? { ...x, replies: [...(x.replies ?? []), item] } : x)))
}

/** Share every comment that's only on this computer, or keep them all local. */
export async function shareAll(root: string) {
  const t = await target(root)
  if (!t) throw new Error('Sign in to GitHub first')
  for (const c of await readComments(root)) if (!c.issue && !c.local) await post(root, c, t)
  const list = await readComments(root)
  setState(root, { unshared: countUnshared(list) }, list)
  return list
}

export async function keepLocal(root: string) {
  const list = await transformComments(root, (l) => l.map((c) => (c.issue || c.local ? c : { ...c, local: true, pending: undefined })))
  setState(root, { unshared: 0 }, list)
  return list
}

// ---------- GitHub → local ----------

/** The sync under way for each project. */
const running = new Map<string, Promise<Comment[] | null>>()

/**
 * Fetch the repo's comment issues and merge them in: new ones from collaborators are added,
 * text, state and replies follow GitHub, issues closed as "not planned" (or gone) are removed.
 * What didn't get through last time (deletions, new comments, edits) is sent first.
 */
export function pull(root: string): Promise<Comment[] | null> {
  const busy = running.get(root)
  if (busy) return busy
  const run = (async () => {
    const t = await target(root)
    setState(root, { repo: t?.fullName ?? null })
    if (!t) return null
    setState(root, { syncing: true, error: undefined })
    try {
      for (const n of await readClosing(root)) await closeIssue(root, t.fullName, n)
      for (const c of await readComments(root)) if (c.pending && !c.issue && !c.local) await post(root, c, t)
      for (const c of await readComments(root)) if (c.unsent && c.issue) await sendChange(root, c, t)
      // Linked before the issues are read: only these can be judged "gone from GitHub".
      const linkedBefore = new Set((await readComments(root)).filter((c) => c.issue).map((c) => c.issue!.number))
      const { issues, complete } = await gh.listIssues(t.fullName, LABEL)
      const closing = new Set(await readClosing(root))
      // Replies only for issues that changed since we last looked.
      const local = await readComments(root)
      const known = new Map(local.filter((c) => c.issue).map((c) => [c.issue!.number, c]))
      const replies = new Map<number, CommentReply[]>()
      for (const i of issues) {
        const mine = known.get(i.number)
        const changed = !mine || (mine.issue?.updatedAt ?? 0) < Date.parse(i.updated_at)
        if (i.comments > 0 && changed && i.state_reason !== 'not_planned') {
          const list = await gh.listIssueComments(t.fullName, i.number)
          replies.set(
            i.number,
            list.map((r) => ({ id: r.id, author: r.user?.login ?? 'someone', avatarUrl: r.user?.avatar_url, body: r.body, createdAt: Date.parse(r.created_at) }))
          )
        } else if (i.comments === 0) replies.set(i.number, [])
      }
      const list = await transformComments(root, (cur) => {
        const byNumber = new Map(issues.map((i) => [i.number, i]))
        const out: Comment[] = []
        for (const c of cur) {
          if (!c.issue) {
            out.push(c)
            continue
          }
          const i = byNumber.get(c.issue.number)
          if (!i) {
            // Deleted on GitHub: gone here too, but only when that's certain (it was linked before
            // the issues were read, and the list wasn't cut short). Otherwise it stays as it is.
            if (!(complete && linkedBefore.has(c.issue.number))) out.push(c)
            continue
          }
          // Closed as "not planned" (Shifty's delete), or deleted here and still being closed.
          if (i.state_reason === 'not_planned' || closing.has(i.number)) continue
          const parsed = parseIssue(i.body)
          out.push({
            ...c,
            // A change made here that hasn't reached GitHub yet wins over GitHub's copy.
            body: c.unsent ? c.body : parsed?.text || c.body,
            resolved: c.unsent ? c.resolved : i.state === 'closed',
            author: i.user ? { login: i.user.login, avatarUrl: i.user.avatar_url } : c.author,
            replies: replies.get(i.number) ?? c.replies,
            issue: { number: i.number, url: i.html_url, updatedAt: Date.parse(i.updated_at) }
          })
        }
        const have = new Set(out.filter((c) => c.issue).map((c) => c.issue!.number))
        for (const i of issues) {
          if (have.has(i.number) || i.state_reason === 'not_planned' || closing.has(i.number)) continue
          const parsed = parseIssue(i.body)
          if (!parsed) continue
          const m = parsed.meta
          out.push({
            id: `gh-${i.number}`,
            file: m.file,
            selector: m.selector ?? null,
            path: m.path,
            snippet: m.snippet,
            fx: Number(m.fx) || 0,
            fy: Number(m.fy) || 0,
            body: parsed.text,
            createdAt: Date.parse(i.created_at),
            resolved: i.state === 'closed',
            author: i.user ? { login: i.user.login, avatarUrl: i.user.avatar_url } : undefined,
            replies: replies.get(i.number) ?? [],
            issue: { number: i.number, url: i.html_url, updatedAt: Date.parse(i.updated_at) }
          })
        }
        return out
      })
      setState(root, { syncing: false, lastSync: Date.now(), unshared: countUnshared(list) }, list)
      return list
    } catch (e) {
      setState(root, { syncing: false, error: (e as Error).message })
      return null
    } finally {
      running.delete(root)
    }
  })()
  running.set(root, run)
  return run
}
