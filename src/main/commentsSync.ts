import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { Comment, CommentReply, CommentsSyncState } from '../shared/types'
import * as gh from './github'
import { githubRepoOf } from './git'
import { readComments, transformComments } from './comments'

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

let state: CommentsSyncState = { repo: null, unshared: 0, syncing: false }
let notify: (root: string, list: Comment[] | null, st: CommentsSyncState) => void = () => undefined
/** The project the last operation was for: notifications name it so a stale one is ignored. */
let lastRoot = ''
/** Called with the new list (or null when only the state changed) so the window can update. */
export function onCommentsSynced(fn: typeof notify) {
  notify = fn
}

const setState = (patch: Partial<CommentsSyncState>, list: Comment[] | null = null) => {
  state = { ...state, ...patch }
  notify(lastRoot, list, state)
}

const countUnshared = (list: Comment[]) => list.filter((c) => !c.issue && !c.local).length

/** The repo to post to, when the project is on GitHub and someone is signed in. */
async function target(root: string) {
  lastRoot = root
  const repo = await githubRepoOf(root)
  if (!repo) return null
  const user = await gh.currentUser()
  return user ? { ...repo, user } : null
}

export async function syncState(root: string): Promise<CommentsSyncState> {
  const t = await target(root)
  return (state = { ...state, repo: t?.fullName ?? null, unshared: t ? countUnshared(await readComments(root)) : 0 })
}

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

async function issueBody(root: string, c: Comment, branch?: string, commit?: string) {
  const meta: PinMeta = { v: 1, file: c.file, selector: c.selector, path: c.path, snippet: c.snippet, fx: c.fx, fy: c.fy, branch, commit }
  const where = `On **${layerName(c)}** in **${await frameTitle(root, c.file)}** · \`${c.file}\`${branch ? ` · branch \`${branch}\`` : ''}`
  return `${c.body.trim()}${SEP}${where}\n\n<!-- shifty-comment ${JSON.stringify(meta)} -->`
}

/** The comment text and pin from an issue body (null = not a Shifty comment). */
function parseIssue(body: string | null): { text: string; meta: PinMeta } | null {
  if (!body) return null
  const m = META.exec(body)
  if (!m) return null
  try {
    const meta = JSON.parse(m[1]) as PinMeta
    if (typeof meta.file !== 'string') return null
    const i = body.indexOf(SEP)
    return { text: (i === -1 ? body.slice(0, m.index) : body.slice(0, i)).trim(), meta }
  } catch {
    return null
  }
}

const patchOne = (root: string, id: string, patch: Partial<Comment>) =>
  transformComments(root, (list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)))

/** Posts one comment as an issue. On failure it's marked pending and tried again on the next sync. */
async function post(root: string, c: Comment, t: NonNullable<Awaited<ReturnType<typeof target>>>) {
  try {
    await gh.ensureLabel(t.fullName, LABEL, 'fcd21f', 'Design comment from Shifty')
    const issue = await gh.createIssue(t.fullName, issueTitle(c.body), await issueBody(root, c, t.branch, t.head), [LABEL])
    if (c.resolved) await gh.updateIssue(t.fullName, issue.number, { state: 'closed', state_reason: 'completed' })
    return await patchOne(root, c.id, {
      issue: { number: issue.number, url: issue.html_url, updatedAt: Date.parse(issue.updated_at) },
      author: c.author ?? { login: t.user.login, avatarUrl: t.user.avatarUrl },
      pending: undefined
    })
  } catch (e) {
    setState({ error: (e as Error).message })
    return patchOne(root, c.id, { pending: true })
  }
}

/** A comment was just added: post it (in the background) when the project is on GitHub. */
export async function commentAdded(root: string, c: Comment) {
  const t = await target(root)
  if (!t) return
  const list = await patchOne(root, c.id, { author: { login: t.user.login, avatarUrl: t.user.avatarUrl } })
  notify(root, list, state)
  const after = await post(root, { ...c, author: { login: t.user.login, avatarUrl: t.user.avatarUrl } }, t)
  setState({ unshared: countUnshared(after) }, after)
}

/** Text or resolved changed: update the issue to match. */
export async function commentsPatched(root: string, before: Comment[], after: Comment[]) {
  const t = await target(root)
  if (!t) return
  for (const c of after) {
    const old = before.find((b) => b.id === c.id)
    if (!old || !c.issue) continue
    try {
      if (old.resolved !== c.resolved) await gh.updateIssue(t.fullName, c.issue.number, c.resolved ? { state: 'closed', state_reason: 'completed' } : { state: 'open', state_reason: 'reopened' })
      if (old.body !== c.body) await gh.updateIssue(t.fullName, c.issue.number, { title: issueTitle(c.body), body: await issueBody(root, c, t.branch, t.head) })
    } catch (e) {
      setState({ error: (e as Error).message })
    }
  }
}

/** Deleted here: close the issue as "not planned" (only repo admins can delete issues). */
export async function commentRemoved(root: string, c: Comment) {
  if (!c.issue) return
  const t = await target(root)
  if (!t) return
  await gh.updateIssue(t.fullName, c.issue.number, { state: 'closed', state_reason: 'not_planned' }).catch((e) => setState({ error: (e as Error).message }))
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
  setState({ unshared: countUnshared(list) }, list)
  return list
}

export async function keepLocal(root: string) {
  const list = await transformComments(root, (l) => l.map((c) => (c.issue || c.local ? c : { ...c, local: true, pending: undefined })))
  setState({ unshared: 0 }, list)
  return list
}

let running: Promise<Comment[] | null> | null = null

/**
 * Fetch the repo's comment issues and merge them in: new ones from collaborators are added,
 * text, state and replies follow GitHub, issues closed as "not planned" (or gone) are removed.
 * Pending posts are retried first.
 */
export function pull(root: string): Promise<Comment[] | null> {
  return (running ??= (async () => {
    const t = await target(root)
    setState({ repo: t?.fullName ?? null })
    if (!t) return null
    setState({ syncing: true, error: undefined })
    try {
      for (const c of await readComments(root)) if (c.pending && !c.issue && !c.local) await post(root, c, t)
      const issues = await gh.listIssues(t.fullName, LABEL)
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
          // Deleted on GitHub, or closed as "not planned" (Shifty's delete): gone here too.
          if (!i || i.state_reason === 'not_planned') continue
          const parsed = parseIssue(i.body)
          out.push({
            ...c,
            body: parsed?.text || c.body,
            resolved: i.state === 'closed',
            author: i.user ? { login: i.user.login, avatarUrl: i.user.avatar_url } : c.author,
            replies: replies.get(i.number) ?? c.replies,
            issue: { number: i.number, url: i.html_url, updatedAt: Date.parse(i.updated_at) }
          })
        }
        const have = new Set(out.filter((c) => c.issue).map((c) => c.issue!.number))
        for (const i of issues) {
          if (have.has(i.number) || i.state_reason === 'not_planned') continue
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
      setState({ syncing: false, lastSync: Date.now(), unshared: countUnshared(list) }, list)
      return list
    } catch (e) {
      setState({ syncing: false, error: (e as Error).message })
      return null
    } finally {
      running = null
    }
  })())
}
