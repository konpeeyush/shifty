import * as fs from 'node:fs'
import { posix } from 'node:path'
import git from 'isomorphic-git'
import http from 'isomorphic-git/http/node'
import { getToken } from './github'
import * as gh from './github'
import { frameSize } from './export'
import { flatTree, writeTree } from './merge'
import { MARKER, viewerHtml, type Site, type SiteFrame } from './previewSite'
import type { GitHubUser, PreviewInfo } from '../shared/types'

/**
 * Publish preview: a view-only site of the latest saved version on GitHub Pages, for people
 * without Shifty. It's built from git objects: the design files (and what they load, nothing else
 * of the repository: the address is public) keep their blobs, the viewer page
 * and a marker file are added, and the tree is committed on gh-pages (a ref Shifty keeps out of
 * the branch list) and pushed. Nothing in the working tree changes.
 */

export const PAGES_BRANCH = 'gh-pages'
/** Local ref for the preview commits (refs/heads would show it as a branch) */
const LOCAL_REF = 'refs/shifty/preview'

const onAuth = async () => {
  const auth = await getToken()
  if (!auth) throw new Error('Sign in to GitHub first')
  return { username: auth.token, password: 'x-oauth-basic' }
}

const hidden = (path: string) => path.split('/').some((p) => p.startsWith('.'))

/**
 * Files that are always part of the site: the design folders and tokens.css, without dotfiles and
 * notes. The site is public, so anything else goes in only when a frame loads it (`refsIn`).
 */
export const inSite = (path: string) => !hidden(path) && !/\.md$/i.test(path) && (path === 'tokens.css' || /^(design|components|assets)\//.test(path))

/** Project files that an HTML, SVG, CSS or JS file loads (not the pages it links to). */
export function refsIn(text: string, from: string): string[] {
  const found: string[] = []
  for (const [tag] of text.matchAll(/<[a-z][^>]*>/gi)) {
    for (const m of tag.matchAll(/\s(?:src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) found.push(m[1] ?? m[2])
    for (const m of tag.matchAll(/\ssrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) for (const part of (m[1] ?? m[2]).split(/,\s+/)) found.push(part.trim().split(/\s+/)[0])
    if (/^<(link|image|use|feimage)\b/i.test(tag)) for (const m of tag.matchAll(/\s(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) found.push(m[1] ?? m[2])
    if (/^<object\b/i.test(tag)) for (const m of tag.matchAll(/\sdata\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) found.push(m[1] ?? m[2])
  }
  for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|&quot;(.*?)&quot;|([^'")\s]+))\s*\)/gi)) found.push(m[1] ?? m[2] ?? m[3] ?? m[4])
  for (const m of text.matchAll(/@import\s+["']([^"']+)["']/gi)) found.push(m[1])
  for (const m of text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{0,2}\/[^"']+)["']/g)) found.push(m[1])
  const out = new Set<string>()
  for (const ref of found) {
    const clean = ref.trim().replace(/&amp;/g, '&').replace(/[?#].*$/, '')
    if (!clean || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(clean)) continue
    let path = clean
    try {
      path = decodeURIComponent(clean)
    } catch {
      // Not URL-encoded: take it as written.
    }
    path = path.startsWith('/') ? posix.normalize(path.slice(1)) : posix.join(posix.dirname(from), path)
    if (!path.startsWith('../')) out.add(path)
  }
  return [...out]
}

const titleIn = (html: string, path: string) => /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || path.replace(/^.*\//, '').replace(/\.html?$/i, '')

async function readText(dir: string, oid: string) {
  return Buffer.from((await git.readBlob({ fs, dir, oid })).blob).toString('utf8')
}

/** The site's tree for a saved version: its files, and what the viewer needs to know about the frames. */
export async function buildSite(dir: string, version: string, info: { name: string; repo: string; branch: string; message: string; publishedAt: number }) {
  const tree = await flatTree(dir, version)
  const files = new Map<string, { oid: string; mode: string; type: 'blob' | 'tree' | 'commit' }>()
  for (const [path, e] of tree) if (e.type === 'blob' && inSite(path)) files.set(path, e)
  // Files elsewhere in the project that the frames load (and what those load in turn).
  const queue = [...files.keys()]
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (!/\.(html?|css|svg|m?js)$/i.test(path)) continue
    for (const ref of refsIn(await readText(dir, files.get(path)!.oid), path)) {
      const e = tree.get(ref)
      if (files.has(ref) || e?.type !== 'blob' || hidden(ref)) continue
      files.set(ref, e)
      queue.push(ref)
    }
  }

  // Frames in the order they sit on the canvas (rows, then left to right), else by name.
  let layout: Record<string, { x: number; y: number }> = {}
  const lay = tree.get('.canvas/layout.json')
  if (lay) layout = JSON.parse(await readText(dir, lay.oid).catch(() => '{}'))
  const frames: SiteFrame[] = []
  const sizes: Site['sizes'] = {}
  for (const [path, e] of files) {
    if (!/\.html?$/i.test(path) || !/^(design|components)\//.test(path)) continue
    const html = await readText(dir, e.oid)
    if (path.startsWith('design/')) frames.push({ path, name: titleIn(html, path), ...frameSize(html) })
    else sizes[path] = frameSize(html)
  }
  const pos = (f: SiteFrame) => layout[f.path]
  frames.sort((a, b) => {
    const p = pos(a)
    const q = pos(b)
    if (p && q) return Math.abs(p.y - q.y) > 200 ? p.y - q.y : p.x - q.x
    return p ? -1 : q ? 1 : a.path.localeCompare(b.path)
  })

  const site: Site = { ...info, version: version.slice(0, 7), frames, sizes }
  const blob = async (text: string) => ({ oid: await git.writeBlob({ fs, dir, blob: Buffer.from(text, 'utf8') }), mode: '100644', type: 'blob' as const })
  files.set('index.html', await blob(viewerHtml(site)))
  files.set('.nojekyll', await blob(''))
  files.set(MARKER, await blob(JSON.stringify({ generator: 'Shifty', repo: info.repo, branch: info.branch, version, publishedAt: info.publishedAt }, null, 2) + '\n'))
  return { files, site }
}

const previewOf = (site: gh.PagesSite, head: { time: number; message: string } | null): PreviewInfo => {
  const m = head && /^Preview of (\S+) at ([0-9a-f]{7,40})/.exec(head.message)
  return { url: site.url, status: site.status, publishedAt: head?.time, branch: m?.[1], commit: m?.[2] }
}

/** The repository's preview, when it has one published by Shifty (null otherwise). */
export async function previewInfo(fullName: string): Promise<PreviewInfo | null> {
  const site = await gh.pagesSite(fullName)
  if (!site || site.workflow || site.source?.branch !== PAGES_BRANCH) return null
  const head = await gh.branchHead(fullName, PAGES_BRANCH)
  if (!head || !/^Preview of /.test(head.message)) return null
  return previewOf(site, head)
}

/**
 * Publishes the latest saved version of the current branch. Refuses to replace a Pages site that
 * isn't Shifty's (another branch or folder, a workflow, or a gh-pages branch without the marker).
 */
export async function publishPreview(root: string, user: GitHubUser, repo: { fullName: string; branch?: string }, projectName: string): Promise<PreviewInfo> {
  const dir = root
  const version = await git.resolveRef({ fs, dir, ref: 'HEAD' }).catch(() => null)
  if (!version) throw new Error('Save a version first: the preview shows the latest saved version')
  const branch = repo.branch ?? 'main'

  const existing = await gh.pagesSite(repo.fullName)
  if (existing && (existing.workflow || existing.source?.branch !== PAGES_BRANCH || (existing.source.path ?? '/') !== '/'))
    throw new Error(
      `This repository already publishes a GitHub Pages site${existing.workflow ? ' with a workflow' : ` from ${existing.source?.branch}${existing.source?.path && existing.source.path !== '/' ? existing.source.path : ''}`}. Shifty won’t replace it.`
    )

  // Build on top of GitHub's gh-pages, if there is one, so the push is a fast-forward.
  const url = (await git.getConfig({ fs, dir, path: 'remote.origin.url' })) as string
  const refs = await git.listServerRefs({ http, url, prefix: `refs/heads/${PAGES_BRANCH}`, onAuth })
  const remote = refs.find((r) => r.ref === `refs/heads/${PAGES_BRANCH}`)?.oid
  let parent: string | null = null
  if (remote) {
    const have = await git.readCommit({ fs, dir, oid: remote }).then(
      () => true,
      () => false
    )
    if (!have) await git.fetch({ fs, http, dir, remote: 'origin', ref: PAGES_BRANCH, singleBranch: true, tags: false, onAuth })
    const theirs = await flatTree(dir, remote)
    if (!theirs.has(MARKER)) throw new Error(`The ${PAGES_BRANCH} branch on GitHub holds another site. Shifty won’t replace it.`)
    parent = remote
  }

  const message = (await git.readCommit({ fs, dir, oid: version })).commit.message.split('\n')[0]
  const info = { name: projectName, repo: repo.fullName, branch, message }
  const treeOf = async (publishedAt: number) => writeTree(dir, (await buildSite(dir, version, { ...info, publishedAt })).files)
  // Nothing new (same version, same viewer): built with the last publish time, the tree is the same.
  let same = false
  if (parent) {
    const marker = (await flatTree(dir, parent)).get(MARKER)!
    const last = Number(JSON.parse(Buffer.from((await git.readBlob({ fs, dir, oid: marker.oid })).blob).toString('utf8')).publishedAt)
    same = !!last && (await treeOf(last)) === (await git.readCommit({ fs, dir, oid: parent })).commit.tree
  }
  const publishedAt = Date.now()
  if (!same) {
    const tree = await treeOf(publishedAt)
    const short = version.slice(0, 7)
    await git.commit({
      fs,
      dir,
      ref: LOCAL_REF,
      tree,
      parent: parent ? [parent] : [],
      message: `Preview of ${branch} at ${short}\n\n${message}`,
      author: { name: user.name || user.login, email: user.email }
    })
    await git.push({ fs, http, dir, remote: 'origin', ref: LOCAL_REF, remoteRef: `refs/heads/${PAGES_BRANCH}`, onAuth })
  }
  const site = existing ?? (await gh.enablePages(repo.fullName, PAGES_BRANCH))
  // Nothing to push, but GitHub's last build failed: ask for another one.
  const retry = same && existing?.status === 'errored'
  if (retry) await gh.requestPagesBuild(repo.fullName)
  if (same) return previewOf(retry ? { ...site, status: 'building' } : site, await gh.branchHead(repo.fullName, PAGES_BRANCH))
  return previewOf({ ...site, status: 'building' }, { time: publishedAt, message: `Preview of ${branch} at ${version.slice(0, 7)}` })
}
