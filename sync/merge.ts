import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyEdits, modify, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { parseTOML, type AST } from 'toml-eslint-parser'

type Field = { start: number; end: number; raw: string }
type Fields = Map<string, Field>
export type Choice = (key: string, base: string, local: string, remote: string) => string | undefined

// Work on source ranges, not serialized objects. Comments, numeric precision,
// dotted keys and strings containing dots must survive a round trip.
function fields(text: string, toml: boolean): Fields {
  const out: Fields = new Map()
  function add(path: string[], start: number, end: number) {
    const id = JSON.stringify(path)
    if (out.has(id)) throw Error('Duplicate setting')
    out.set(id, { start, end, raw: text.slice(start, end) })
  }
  if (toml) {
    function setting(item: AST.TOMLKeyValue, prefix: string[]) {
      const keys = item.key.keys.map(k => k.type === 'TOMLBare' ? k.name : k.value)
      add([...prefix, ...keys], ...item.value.range)
    }
    for (const item of parseTOML(text).body[0].body) {
      if (item.type === 'TOMLKeyValue') setting(item, [])
      else {
        if (item.resolvedKey.some(k => typeof k === 'number')) throw Error('Array of tables')
        for (const child of item.body) setting(child, item.resolvedKey as string[])
      }
    }
  } else {
    const errors: ParseError[] = []
    const root = parseTree(text, errors, { allowTrailingComma: true })
    if (!root || errors.length) throw Error('Invalid JSONC')
    function visit(node: Node, path: string[]) {
      if (node.type !== 'object' || (path.length && !node.children?.length)) {
        return add(path, node.offset, node.offset + node.length)
      }
      const seen = new Set<string>()
      for (const prop of node.children ?? []) {
        const [key, value] = prop.children!
        if (seen.has(key.value)) throw Error('Duplicate key')
        seen.add(key.value)
        visit(value, [...path, key.value])
      }
    }
    visit(root, [])
  }
  return out
}

export function validate(name: string, text: string) {
  if (/\.(jsonc?|toml)$/i.test(name)) fields(text, /\.toml$/i.test(name))
}

export function merge(dir: string, name: string, base: string, local: string, remote: string, choose?: Choice) {
  const texts = [base, local, remote]
  const structured = /\.(jsonc?|toml)$/i.test(name)
  const toml = /\.toml$/i.test(name)
  const expected = new Map<string, string>()
  if (structured) {
    const maps = texts.map(text => fields(text, toml))
    const keys = new Set(maps.flatMap(m => [...m.keys()]))
    for (const key of keys) {
      const [b, l, r] = maps.map(m => m.get(key)?.raw)
      let value = l === b ? r : l
      if (l !== r && l !== b && r !== b) {
        if (b === undefined || l === undefined || r === undefined) return undefined
        value = choose?.(JSON.parse(key).join('.'), b, l, r)
        if (value === undefined) return undefined
      }
      if (value !== undefined) expected.set(key, value)
    }
    // Give all three documents the agreed values before Git merges comments,
    // layout, additions and deletions. Adjacent edits no longer collide.
    maps.forEach((map, i) => {
      for (const [key, f] of [...map].reverse()) {
        const value = expected.get(key)
        if (value !== undefined) texts[i] = texts[i].slice(0, f.start) + value + texts[i].slice(f.end)
      }
    })
  }
  const paths = texts.map((text, i) => {
    const path = join(dir, `side-${i}`)
    writeFileSync(path, text, { mode: 0o600 })
    return path
  })
  const result = Bun.spawnSync(['git', 'merge-file', '-p', '--diff3', '-L', 'This Mac', '-L', 'Last sync', '-L', 'Other Mac', paths[1], paths[0], paths[2]])
  if (result.exitCode < 0 || result.exitCode > 127) throw Error('Git merge failed')
  let merged = result.stdout.toString()
  if (result.exitCode !== 0) {
    // Two insertions into the same JSON object can share a line. Only use
    // structural edits when neither side has comments that could be dropped.
    if (!structured || toml || texts.some(t => /\/[/\*]/.test(t))) return undefined
    merged = texts[1]
    const existing = fields(merged, false)
    for (const [key, raw] of expected) {
      if (!existing.has(key)) merged = applyEdits(merged, modify(merged, JSON.parse(key), JSON.parse(raw), {}))
    }
  }
  if (structured) {
    const actual = fields(merged, toml)
    if (expected.size !== actual.size || [...expected].some(([key, value]) => actual.get(key)?.raw !== value)) return undefined
  }
  return merged
}
