import { chmodSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { merge, validate, type Choice } from './merge'

const home = process.env.HOME!
const action = process.argv[2] ?? 'status'
const hash = (text: string) => Bun.SHA256.hash(text, 'hex')
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const read = (path: string) => decode(readFileSync(path))
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' }

// Commands may print credentials, template contents or diffs. Never relay their
// output to the launchd log or include it in a notification.
function run(cmd: string[], input?: string) {
  const p = Bun.spawnSync(cmd, { env, stdin: input === undefined ? 'ignore' : Buffer.from(input) })
  if (p.exitCode !== 0) throw new Error(`${cmd[0]} ${cmd[1]} failed`)
  return decode(p.stdout)
}
const git = (...args: string[]) => run(['git', ...args]).trimEnd()
const cm = (...args: string[]) => run(['chezmoi', ...args, '--no-tty'])
const decrypt = (text: string) => run(['chezmoi', 'decrypt', '--no-tty'], text)

type FileInfo = { absolute: string; sourceAbsolute: string }
type Baseline = { revision: string; source: string; digest: string; encrypted: boolean }
type State = { last?: string; error?: string; files: Record<string, Baseline>; issues: Record<string, string> }
type Plan = { name: string; source: string; path: string; local?: string; result: string; upload?: string; encrypted: boolean }

function notify(message: string) {
  console.error(message)
  if (process.platform === 'darwin') Bun.spawnSync(['osascript', '-e',
    'on run argv\n display notification (item 1 of argv) with title "Homebase"\nend run', message])
}

function status(state: State) {
  console.log(`${hostname()} (${cm('execute-template', '{{ .role }}')})\nLast sync: ${state.last ?? 'none'}`)
  if (state.error) console.log(state.error)
  let plain = 0, encrypted = 0
  for (const [name, file] of Object.entries(state.files)) {
    if (Object.hasOwn(state.issues, name)) continue
    try {
      if (hash(read(join(home, name))) !== file.digest) console.log(`Local change: ${name}`)
      else if (file.encrypted) encrypted++
      else plain++
    } catch { console.log(`Unavailable: ${name}`) }
  }
  console.log(`Last synced versions on disk: ${plain} ordinary, ${encrypted} encrypted`)
  for (const [name, issue] of Object.entries(state.issues)) console.log(`${name}: ${issue}`)
  if (Object.values(state.issues).some(issue => issue.startsWith('Conflict:'))) console.log('Run homebase resolve to review.')
}

function choose(name: string, encrypted: boolean, dir: string): Choice {
  return (key, base, local, remote) => {
    console.log(encrypted ? `\n${name}` : `\n${name}: ${key}`)
    if (!encrypted) console.log(`Last sync: ${base}\nThis Mac: ${local}\nOther Mac: ${remote}`)
    else console.log('Encrypted file. Values are hidden.')
    const answer = prompt(encrypted ? '1 This Mac  2 Other Mac  5 Later:' : '1 This Mac  2 Other Mac  3 Enter value  4 Edit in Zed  5 Later:')
    if (answer === '1') return local
    if (answer === '2') return remote
    if (encrypted) return undefined
    if (answer === '3') return prompt('New value (use the file’s syntax):') ?? undefined
    if (answer === '4') {
      const path = join(dir, `resolution-${basename(name)}`)
      writeFileSync(path, `<<<<<<< This Mac\n${local}\n=======\n${remote}\n>>>>>>> Other Mac\n`)
      run(['zed', '--wait', path])
      const result = read(path)
      if (!/^(<<<<<<<|=======|>>>>>>>)/m.test(result)) return key === 'whole file' ? result : result.trim()
    }
    return undefined
  }
}

function scan(dir: string, name: string, text: string) {
  // Scan the actual merged output, without invoking the user's git autosave
  // settings or teaching chezmoi that the live file has already been applied.
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bgh[pousr]_[a-zA-Z0-9]{36,}/.test(text)) throw Error('Credential')
  const path = join(dir, 'scan', basename(name))
  writeFileSync(path, text)
  run(['chezmoi', '-c', join(dir, 'config', 'empty.toml'), '-S', join(dir, 'source'),
    '-D', join(dir, 'scan'), '--persistent-state', join(dir, 'scan.db'), 'add', '--dry-run', '--secrets=error', path])
}

function plan(name: string, file: FileInfo, base: Baseline | undefined, dir: string): Plan | string {
  const path = file.absolute
  const source = relative(process.cwd(), file.sourceAbsolute)
  if (!source.startsWith('home/') || !lstatSync(file.sourceAbsolute).isFile() || realpathSync(file.sourceAbsolute) !== file.sourceAbsolute) return 'Unsupported source'
  const encrypted = basename(source).startsWith('encrypted_')
  if (base?.encrypted && !encrypted) return 'Encryption removed. Review manually.'
  const template = /\.tmpl(?:\.age)?$/.test(source) || /^(modify|create)_/.test(basename(source))
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || realpathSync(path) !== path)) return 'Not a regular local file'
  if (!stat && base) return 'Deleted locally. Review manually.'
  const local = stat ? read(path) : undefined
  const remote = cm('cat', path)
  if (local?.includes('\0') || remote.includes('\0')) return 'Binary file. Review manually.'
  const entry = { name, source, path, local, encrypted }
  if (local === remote) return { ...entry, result: remote }
  if (local === undefined || (base && hash(local) === base.digest)) {
    validate(name, remote)
    return { ...entry, result: remote }
  }
  if (template) return 'Local template output changed. Review manually.'
  const ask: Choice | undefined = action === 'resolve' ? (key, previous, left, right) => {
    if (!encrypted) scan(dir, name, [previous, local, remote].join('\n'))
    return choose(name, encrypted, dir)(key, previous, left, right)
  } : undefined
  let result: string | undefined
  if (!base) {
    result = ask?.('whole file', '(no common version)', local, remote)
  } else if (hash(remote) === base.digest) result = local
  else {
    const blob = run(['git', 'show', `${base.revision}:${base.source}`])
    const previous = base.encrypted ? decrypt(blob) : blob
    if (hash(previous) !== base.digest) return 'Cannot reconstruct the previous version'
    let asked = false
    result = merge(dir, name, previous, local, remote, ask && ((...args) => { asked = true; return ask(...args) }))
    if (result === undefined && !asked) result = ask?.('whole file', previous, local, remote)
  }
  if (result === undefined) return 'Conflict: both versions kept'
  validate(name, result)
  if (result === remote) return { ...entry, result }
  let upload = result
  if (encrypted) {
    upload = run(['chezmoi', 'encrypt', '--no-tty'], result)
    if (!upload.startsWith('-----BEGIN AGE ENCRYPTED FILE-----') || decrypt(upload) !== result) return 'Encryption failed'
  } else {
    try { scan(dir, name, result) } catch { return 'Secret check blocked upload. Review manually.' }
  }
  return { ...entry, result, upload }
}

function clean() {
  if (git('status', '--porcelain') || git('branch', '--show-current') !== 'main') {
    throw Error('The dotfiles checkout must be clean and on main.')
  }
}

function publish(dir: string, plans: Plan[], head: string) {
  const uploads = plans.filter(p => p.upload !== undefined)
  if (!uploads.length) return head
  // A failed push must leave the real checkout clean for the next cycle.
  const stage = join(dir, 'publish')
  git('worktree', 'add', '--quiet', '--detach', stage, head)
  try {
    for (const p of uploads) writeFileSync(join(stage, p.source), p.upload!)
    git('-C', stage, 'add', '-u', '--', ...uploads.map(p => p.source))
    git('-C', stage, 'commit', '-qm', 'Sync managed settings')
    const revision = git('-C', stage, 'rev-parse', 'HEAD')
    // Hooks and Git filters must not change the content after the secret check.
    const paths = run(['git', 'diff', '--name-only', '-z', head, revision]).split('\0').slice(0, -1)
    if (git('show', '-s', '--format=%P', revision) !== head || paths.length !== uploads.length ||
        uploads.some(p => !paths.includes(p.source) || run(['git', 'show', `${revision}:${p.source}`]) !== p.upload)) {
      throw Error('Git changed the upload. Review the dotfiles checkout.')
    }
    clean()
    git('push', 'origin', `${revision}:refs/heads/main`)
    git('merge', '--ff-only', revision)
    return revision
  } finally { git('worktree', 'remove', '--force', stage) }
}

// Chezmoi correctly rejects a three-way result that differs from both its
// previous output and the current file. Install only the version we merged.
// A concurrent save must win: link never replaces an existing destination.
function install(p: Plan) {
  if (p.local === p.result && p.upload === undefined) return
  if (cm('cat', p.path) !== p.result) throw Error('Source changed')
  let parent = dirname(p.path)
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
  if (realpathSync(parent) !== parent) throw Error('Linked directory. Review manually.')
  if (p.local !== undefined && p.local !== p.result) {
    const tmp = mkdtempSync(join(dirname(p.path), '.homebase-'))
    const old = join(tmp, 'previous')
    const next = join(tmp, 'next')
    try {
      writeFileSync(next, p.result)
      chmodSync(next, p.encrypted ? 0o600 : lstatSync(p.path).mode & 0o777)
      renameSync(p.path, old)
      try {
        if (!lstatSync(old).isFile() || read(old) !== p.local) throw Error('Concurrent edit')
        linkSync(next, p.path)
      } catch (err) {
        linkSync(old, p.path)
        throw err
      }
      rmSync(old)
    } finally {
      if (!existsSync(old)) rmSync(tmp, { recursive: true })
    }
  }
  if (p.local === undefined ? existsSync(p.path) : read(p.path) !== p.result) throw Error('Concurrent edit')
  cm('apply', '--error-on-conflict', p.path)
}

function sync(state: State, dir: string) {
  clean()
  git('fetch', '--quiet', 'origin', 'refs/heads/main')
  const head = git('rev-parse', 'FETCH_HEAD')
  if (git('merge-base', head, 'HEAD') !== git('rev-parse', 'HEAD')) throw Error('Review unpublished dotfiles commits first.')
  git('merge', '--ff-only', head)
  const files: Record<string, FileInfo> = JSON.parse(cm('managed', '--include=files', '--path-style=all'))
  const tracked = new Set(run(['git', 'ls-files', '-z', '--', 'home']).split('\0'))
  const plans: Plan[] = []
  const issues: Record<string, string> = Object.create(null)
  for (const name of Object.keys(state.files)) {
    if (!Object.hasOwn(files, name)) delete state.files[name]
  }
  for (const [name, file] of Object.entries(files)) {
    if (!tracked.has(relative(process.cwd(), file.sourceAbsolute))) continue
    try {
      const item = plan(name, file, Object.hasOwn(state.files, name) ? state.files[name] : undefined, dir)
      if (typeof item === 'string') issues[name] = item
      else plans.push(item)
    } catch { issues[name] = 'Could not safely read, parse or merge. Review manually.' }
  }
  clean()
  if (git('rev-parse', 'HEAD') !== head) throw Error('The dotfiles checkout changed. Retry the sync.')
  const revision = publish(dir, plans, head)
  for (const p of plans) {
    try {
      install(p)
      if (read(p.path) !== p.result) throw Error('File changed')
      state.files[p.name] = { revision, source: p.source, encrypted: p.encrypted, digest: hash(p.result) }
    } catch (e) { issues[p.name] = e instanceof Error ? e.message : 'Could not install changes.' }
  }
  state.issues = issues
  cm('apply', '--include=scripts', '--error-on-conflict')
  state.last = new Date().toISOString()
  delete state.error
}

function main() {
  if (!['status', 'sync', 'resolve'].includes(action)) throw Error('Usage: homebase status | sync | resolve')
  process.chdir(dirname(cm('source-path').trimEnd()))
  const db = join(git('rev-parse', '--absolute-git-dir'), 'homebase.json')
  const load = (): State => existsSync(db) ? JSON.parse(read(db)) : { files: Object.create(null), issues: {} }
  if (action === 'status') return status(load())
  // The kernel releases this lock when the last copy of the descriptor closes.
  const lock = openSync(`${db}.lock`, 'a+', 0o600)
  try {
    const result = Bun.spawnSync(['/usr/bin/lockf', '-t', '0', '0'], { stdin: lock })
    if (result.exitCode !== 0) throw Error('Could not lock sync')
    const state = load()
    const dir = mkdtempSync(join(tmpdir(), 'homebase-'))
    try {
      for (const sub of ['config', 'scan', 'source']) mkdirSync(join(dir, sub))
      writeFileSync(join(dir, 'config', 'empty.toml'), '')
      sync(state, dir)
    } catch (err) {
      state.error = err instanceof Error ? err.message : 'Sync failed'
    } finally { rmSync(dir, { recursive: true, force: true }) }
    writeFileSync(`${db}.new`, JSON.stringify(state), { mode: 0o600 })
    renameSync(`${db}.new`, db)
    const count = Object.keys(state.issues).length
    if (state.error || count) {
      for (const [name, reason] of Object.entries(state.issues)) console.error(name, reason)
      notify(state.error ?? `${count} file(s) need attention. Run homebase status.`)
      process.exitCode = 1
    }
    if (action === 'resolve') status(state)
  } finally { closeSync(lock) }
}

try { main() } catch { notify('Homebase could not start. Check the configuration and sync lock.'); process.exitCode = 1 }
