// Deep but BOUNDED sampler. Truncates strings and caps arrays so output
// stays small. Prints the shape of a few chosen elements of the export array.
import { readFileSync } from 'node:fs'

const path = process.argv[2]
const picks = process.argv.slice(3).map(Number)
const data = JSON.parse(readFileSync(path, 'utf8'))

const MAXSTR = 80
const MAXARR = 3

function trunc(v, depth = 0) {
  if (depth > 6) return '…(deep)'
  if (typeof v === 'string') return v.length > MAXSTR ? v.slice(0, MAXSTR) + `…(${v.length}ch)` : v
  if (Array.isArray(v)) {
    const head = v.slice(0, MAXARR).map((x) => trunc(x, depth + 1))
    if (v.length > MAXARR) head.push(`…(+${v.length - MAXARR} more, ${v.length} total)`)
    return head
  }
  if (v && typeof v === 'object') {
    const out = {}
    for (const k of Object.keys(v)) out[k] = trunc(v[k], depth + 1)
    return out
  }
  return v
}

for (const i of picks) {
  console.log(`\n================ element[${i}] ================`)
  console.log(JSON.stringify(trunc(data[i]), null, 2))
}
