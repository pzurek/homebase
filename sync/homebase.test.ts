import { afterAll, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { merge } from './merge'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'homebase-test-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const read = (path: string) => readFileSync(path, 'utf8')
const write = (path: string, text: string) => writeFileSync(path, text, { mode: 0o600 })
const cli = join(import.meta.dir, 'homebase.ts')
const settings = '{\n // Preserve this\n "editor": { "size": 14, "theme": "Ocean", },\n}\n'

test('nested JSONC, independent insertions, TOML and text', () => {
  expect(merge(dir, 'zed.json', settings, settings.replace('14','16'), settings.replace('Ocean','Paper')))
    .toBe(settings.replace('14','16').replace('Ocean','Paper'))
  expect(JSON.parse(merge(dir, 'x.json', '{}', '{"a":1}', '{"b":2}')!)).toEqual({a:1,b:2})
  expect(JSON.parse(merge(dir, 'x.json', '{}', '{"a":1}', '{"b":{}}')!)).toEqual({a:1,b:{}})
  const toml = '[font]\nsize = 12 # px\nweight = 300\n'
  expect(merge(dir, 'x.toml', toml, toml.replace('12','14'), toml.replace('300','400')))
    .toBe('[font]\nsize = 14 # px\nweight = 400\n')
  expect(merge(dir, 'x.toml', toml, toml.replace('12','14'), toml.replace('12','15'))).toBeUndefined()
  expect(merge(dir, '.zshrc', 'a\nb\nc\n', 'A\nb\nc\n', 'a\nb\nC\n')).toBe('A\nb\nC\n')
  expect(merge(dir, '.zshrc', 'a\n', 'b\n', 'c\n')).toBeUndefined()
  expect(merge(dir, 'x.json', '{"a":1}', '{}', '{"a":2}')).toBeUndefined()
})

function run(home: string, cmd: string[], input = '', expected = 0) {
  const p = Bun.spawnSync(cmd, { cwd: home, stdin: Buffer.from(input), env: {
    PATH: `${dir}:${process.env.PATH}`, HOME: home, TMPDIR: dir,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test User', GIT_AUTHOR_EMAIL: 'user@example.invalid',
    GIT_COMMITTER_NAME: 'Test User', GIT_COMMITTER_EMAIL: 'user@example.invalid',
  } })
  if (p.exitCode !== expected) throw Error(`${cmd[0]} ${cmd[1]}: ${p.exitCode}\n${p.stdout}\n${p.stderr}`)
  return p.stdout.toString()
}

function pair() {
  const root = mkdtempSync(join(dir, 'pair-'))
  const origin = join(root, 'origin.git')
  const seed = join(root, 'seed')
  const git = (...args: string[]) => run(root, ['git', ...args])
  write(join(dir, 'osascript'), '#!/bin/sh\necho "$*" >> "$HOME/notices"\n')
  chmodSync(join(dir, 'osascript'), 0o700)
  git('init', '-q', '--bare', '-b', 'main', origin)
  git('clone', '-q', origin, seed)
  mkdirSync(join(seed, 'home/.chezmoiscripts'), { recursive: true })
  write(join(seed, '.chezmoiroot'), 'home\n')
  write(join(seed, 'home/dot_editor.json'), settings)
  write(join(seed, 'home/dot_options'), 'original\n')
  write(join(seed, 'home/dot_work'), 'work only\n')
  write(join(seed, 'home/.chezmoiignore'), '{{ if ne .role "work" }}.work{{ end }}\n')
  write(join(seed, 'home/dot_rendered.tmpl'), '{{ .role }}\n')
  write(join(seed, 'home/.chezmoiscripts/run_onchange_after_app.sh'), '#!/bin/sh\necho once >> "$HOME/runs"\n')
  // Ephemeral test identity, never the user's key. No network or global Git config.
  const key = run(root, ['age-keygen'])
  const recipient = key.match(/public key: (age1\S+)/)![1]
  const secret = 'DEMO_ONE=first\n# separator\nDEMO_TWO=second\n'
  write(join(seed, 'home/encrypted_private_dot_vault.age'), run(root, ['age','-a','-r',recipient], secret))
  git('-C',seed,'add','.')
  git('-C',seed,'commit','-qm','Initial test settings')
  git('-C',seed,'push','-q','origin','main')
  function machine(role: string) {
    const home = join(root, role)
    const repo = join(home,'.local/share/chezmoi')
    mkdirSync(join(home,'.config/chezmoi'), { recursive: true })
    write(join(home,'.config/chezmoi/test-key'), key)
    write(join(home,'.config/chezmoi/chezmoi.toml'), `encryption="age"\n[age]\nidentity="${home}/.config/chezmoi/test-key"\nrecipient="${recipient}"\n[git]\nautoCommit=true\nautoPush=true\n[data]\nrole="${role}"\n`)
    git('clone','-q',origin,repo)
    run(home,['chezmoi','apply','--no-tty'])
    const commandLine = process.env.TEST_HOMEBASE_BINARY ? [process.env.TEST_HOMEBASE_BINARY] : [process.execPath,cli]
    const call = (command='sync', input='', code=0) => run(home,[...commandLine,command],input,code)
    call()
    return {home,repo,call, get:(name:string)=>read(join(home,name)), set:(name:string,value:string)=>write(join(home,name),value)}
  }
  return {a:machine('work'), b:machine('personal'), origin, secret, remote:(...args:string[])=>git('--git-dir',origin,...args)}
}

test('two machines converge, including encrypted files, without uploading new files', () => {
  const {a,b,remote,secret} = pair()
  a.set('.editor.json',settings.replace('14','16'))
  b.set('.editor.json',settings.replace('Ocean','Paper'))
  a.set('.vault',secret.replace('first','one'))
  b.set('.vault',secret.replace('second','two'))
  a.set('.work','private role\n')
  b.set('.new','not managed')
  a.call(); b.call(); a.call()
  const before = remote('rev-parse','main')
  for (const mac of [a,b]) {
    mac.call()
    expect(mac.get('.editor.json')).toBe(settings.replace('14','16').replace('Ocean','Paper'))
    expect(mac.get('.vault')).toBe('DEMO_ONE=one\n# separator\nDEMO_TWO=two\n')
    expect(mac.get('runs')).toBe('once\n')
    expect(mac.call('status')).toContain('1 encrypted')
    expect(read(join(mac.repo,'.git/homebase.json'))).not.toContain('DEMO_ONE')
    run(mac.home,['chezmoi','verify'])
  }
  expect(remote('rev-parse','main')).toBe(before)
  expect(remote('log','-p','main')).not.toContain('DEMO_ONE')
  expect(remote('ls-tree','-r','main')).not.toContain('dot_new')
  expect(existsSync(join(b.home,'.work'))).toBe(false)
}, 60000)

test('conflicts persist, unrelated edits sync, and the user can choose a new value', () => {
  const {a,b} = pair()
  a.set('.editor.json',settings.replace('14','16'))
  b.set('.editor.json',settings.replace('14','18'))
  b.set('.options','unrelated\n')
  a.call(); b.call('sync','',1); a.call()
  expect(a.get('.options')).toBe('unrelated\n')
  expect(b.call('status')).toContain('Conflict')
  if (process.platform === 'darwin') expect(b.get('notices')).toContain('attention')
  b.call('resolve','5\n',1)
  expect(b.get('.editor.json')).toBe(settings.replace('14','18'))
  b.call('resolve','3\n17\n'); a.call()
  expect(a.get('.editor.json')).toBe(settings.replace('14','17'))
  expect(b.get('.editor.json')).toBe(a.get('.editor.json'))
}, 60000)

test('offline, secrets, local deletions, template edits and dirty source never get overwritten', () => {
  const {a,origin,remote} = pair()
  const before = remote('rev-parse','main')
  a.set('.options','password = "MyFakeSecretExample123456"\n')
  a.set('.rendered','local template edit')
  rmSync(join(a.home,'.work'))
  renameSync(origin,origin+'.offline')
  a.call('sync','',1)
  expect(a.call('status')).toContain('fetch failed')
  renameSync(origin+'.offline',origin)
  a.call('sync','',1)
  const status = a.call('status')
  expect(status).toContain('Secret check')
  expect(status).not.toContain('MyFakeSecret')
  expect(status).toContain('Deleted locally')
  expect(a.get('.rendered')).toBe('local template edit')
  expect(existsSync(join(a.home,'.work'))).toBe(false)
  expect(a.get('.options')).toContain('MyFakeSecret')
  write(join(a.repo,'unmanaged'),'new file')
  a.call('sync','',1)
  expect(a.call('status')).toContain('clean')
  expect(remote('rev-parse','main')).toBe(before)
}, 60000)

test('a rejected push leaves both sides intact and the next sync retries', () => {
  const {a,b,origin,remote} = pair()
  const before = remote('rev-parse','main')
  const reject = join(origin,'hooks/pre-receive')
  write(reject,'#!/bin/sh\nexit 1\n')
  chmodSync(reject,0o700)
  a.set('.options','offline edit\n')
  a.call('sync','',1)
  expect(a.call('status')).toContain('push failed')
  expect(a.get('.options')).toBe('offline edit\n')
  expect(remote('rev-parse','main')).toBe(before)
  rmSync(reject)
  a.call(); b.call()
  expect(b.get('.options')).toBe('offline edit\n')
}, 60000)

test('a save during a merge survives and can be resolved on the next cycle', () => {
  const {a,b} = pair()
  a.set('.editor.json',settings.replace('14','16'))
  a.call()
  b.set('.editor.json',settings.replace('Ocean','Paper'))
  const hook = join(b.repo,'.git/hooks/pre-push')
  write(hook, `#!/bin/sh\ncat > "$HOME/.editor.json" <<'END'\n${settings.replace('14','22')}END\n`)
  chmodSync(hook,0o700)
  b.call('sync','',1)
  rmSync(hook)
  expect(b.get('.editor.json')).toBe(settings.replace('14','22'))
  b.call('resolve','1\n'); a.call()
  expect(a.get('.editor.json')).toBe(settings.replace('14','22').replace('Ocean','Paper'))
}, 60000)

test('encrypted conflicts do not print values and allow the remote choice', () => {
  const {a,b,secret} = pair()
  a.set('.vault',secret.replace('first','LEFT'))
  b.set('.vault',secret.replace('first','RIGHT'))
  a.call(); b.call('sync','',1)
  const output = b.call('resolve','2\n')
  expect(output).not.toContain('DEMO_ONE')
  expect(b.get('.vault')).toBe(a.get('.vault'))
}, 60000)

test('first sync preserves differing files until the user resolves them in Zed', () => {
  const {a,b,remote} = pair()
  const before = remote('rev-parse','main')
  rmSync(join(a.repo,'.git/homebase.json'))
  a.set('.options','new Mac\n')
  a.call('sync','',1)
  expect(a.get('.options')).toBe('new Mac\n')
  expect(remote('rev-parse','main')).toBe(before)
  write(join(dir,'zed'), '#!/bin/sh\ntest "$1" = --wait && grep -q "new Mac" "$2" && grep -q original "$2" && echo reviewed > "$2"\n')
  chmodSync(join(dir,'zed'),0o700)
  a.call('resolve','4\n'); b.call()
  expect(b.get('.options')).toBe('reviewed\n')
}, 60000)

test('a live lock blocks sync, a stale lock recovers, and a hook cannot add unchecked data', () => {
  const {a,remote} = pair()
  const before = remote('rev-parse','main')
  const lock = join(a.repo,'.git/homebase.json.lock')
  const hook = join(a.repo,'.git/hooks/pre-commit')
  a.set('.options','approved\n')
  const command = process.env.TEST_HOMEBASE_BINARY ? [process.env.TEST_HOMEBASE_BINARY] : [process.execPath,cli]
  run(a.home,['/usr/bin/lockf','-k',lock,...command,'sync'],'',1)
  expect(existsSync(lock)).toBe(true)
  expect(remote('rev-parse','main')).toBe(before)
  write(hook,'#!/bin/sh\necho unchecked > home/dot_options\ngit add home/dot_options\n')
  chmodSync(hook,0o700)
  a.call('sync','',1)
  expect(a.call('status')).toContain('Git changed the upload')
  expect(remote('rev-parse','main')).toBe(before)
  rmSync(hook)
  a.call()
  expect(remote('show','main:home/dot_options')).toBe('approved\n')
}, 60000)
