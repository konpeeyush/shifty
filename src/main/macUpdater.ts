import { app, net } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, constants, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { UpdateInfo } from 'electron-updater'

/*
 * macOS updates without Squirrel.Mac. Squirrel only installs into apps signed with a Developer ID;
 * ours are ad-hoc signed, so we do it ourselves: download the release's .zip for this arch, check
 * its sha512 against latest-mac.yml, unzip it to a temp folder, and after the app quits a small
 * detached script swaps the bundle in place (and relaunches it for "Restart").
 */

const run = promisify(execFile)
const DOWNLOADS = 'https://github.com/konpeeyush/shifty/releases/download'

/** The running Shifty.app, or null when it can't be replaced in place. */
export async function macInstallTarget(): Promise<string | null> {
  if (process.platform !== 'darwin' || !app.isPackaged) return null
  const bundle = resolve(app.getPath('exe'), '../../..')
  if (!bundle.endsWith('.app')) return null
  // Run from a quarantined download (App Translocation) or straight from the mounted DMG.
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/')) return null
  try {
    await access(dirname(bundle), constants.W_OK)
    await access(bundle, constants.W_OK)
    return bundle
  } catch {
    return null
  }
}

/** Downloads, verifies and unpacks the update. Resolves to the unpacked Shifty.app. */
export async function downloadMacUpdate(info: UpdateInfo, onProgress: (percent: number) => void): Promise<string> {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const file = info.files.find((f) => f.url.endsWith(`-mac-${arch}.zip`))
  if (!file?.sha512) throw new Error(`No ${arch} zip in latest-mac.yml`)

  const dir = await mkdtemp(join(tmpdir(), 'shifty-update-'))
  try {
    const zip = join(dir, 'update.zip')
    const res = await net.fetch(`${DOWNLOADS}/v${info.version}/${file.url}`)
    if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`)

    const hash = createHash('sha512')
    const out = createWriteStream(zip)
    const total = file.size || Number(res.headers.get('content-length')) || 0
    let got = 0
    let shown = -1
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      got += value.length
      if (!out.write(value)) await new Promise((r) => out.once('drain', r))
      const percent = total ? Math.floor((got / total) * 100) : 0
      if (percent !== shown) onProgress((shown = percent))
    }
    await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())))
    if (hash.digest('base64') !== file.sha512) throw new Error('Checksum mismatch')

    const unpacked = join(dir, 'unpacked')
    await run('/usr/bin/ditto', ['-x', '-k', zip, unpacked])
    await rm(zip, { force: true })
    const appPath = join(unpacked, 'Shifty.app')
    const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(appPath, 'Contents/Info.plist')])
    if (stdout.trim() !== info.version) throw new Error(`Unpacked version ${stdout.trim()} ≠ ${info.version}`)
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath])
    // net.fetch doesn't quarantine, but make sure Gatekeeper won't stop the relaunch.
    await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', appPath]).catch(() => {})
    return appPath
  } catch (err) {
    await rm(dir, { recursive: true, force: true })
    throw err
  }
}

// Waits for Shifty to exit, copies the new bundle next to the old one, swaps them (rolling back if
// the swap fails), cleans up and optionally reopens the app (keeping a SHIFTY_USER_DATA override).
const SWAP = `
pid="$1"; target="$2"; staged="$3"; relaunch="$4"; userdata="$5"
while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
next="$target.update"; old="$target.old"
rm -rf "$next" "$old"
if /usr/bin/ditto "$staged" "$next"; then
  if mv "$target" "$old"; then
    if mv "$next" "$target"; then rm -rf "$old"; else mv "$old" "$target"; fi
  fi
fi
rm -rf "$next" "$(dirname "$(dirname "$staged")")"
if [ "$relaunch" = 1 ]; then
  if [ -n "$userdata" ]; then /usr/bin/open --env "SHIFTY_USER_DATA=$userdata" "$target"; else /usr/bin/open "$target"; fi
fi
`

/** Starts the swap; it runs once this process has exited. Call right before quitting. */
export function installMacUpdate(target: string, staged: string, relaunch: boolean) {
  spawn('/bin/sh', ['-c', SWAP, 'shifty-update', String(process.pid), target, staged, relaunch ? '1' : '0', process.env.SHIFTY_USER_DATA ?? ''], {
    detached: true,
    stdio: 'ignore'
  }).unref()
}
