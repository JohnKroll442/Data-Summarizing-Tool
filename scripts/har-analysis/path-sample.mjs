// Path-targeted sampler: prints only a given JSON path of an element,
// with aggressive truncation. Usage: file index path.to.key
import { readFileSync } from 'node:fs'

const path = process.argv[2]
const idx = Number(process.argv[3])
const keyPath = process.argv[4] || ''
const data = JSON.parse(readFileSync(path, 'utf8'))

let node = data[idx]
if (keyPath) {
  for (const seg of keyPath.split('.')) {
    node = node?.[/^\d+$/.test(seg) ? Number(seg) : seg]
  }
}

const MAXSTR = 50
const MAXARR = 4
function trunc(v, depth = 0) {
  if (depth > 5) return '…'
  if (typeof v === 'string') return v.length > MAXSTR ? v.slice(0, MAXSTR) + `…(${v.length})` : v
  if (Array.isArray(v)) {
    const head = v.slice(0, MAXARR).map((x) => trunc(x, depth + 1))
    if (v.length > MAXARR) head.push(`…(+${v.length - MAXARR}, ${v.length} total)`)
    return head
  }
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v)) out[k] = trunc(v[k], depth + 1)
    return out
  }
  return v
}
console.log(`element[${idx}]${keyPath ? '.' + keyPath : ''}:`)
console.log(JSON.stringify(trunc(node), null, 2))
