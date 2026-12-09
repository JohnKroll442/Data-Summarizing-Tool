// Structure-only inspector for the har_export_*.json file.
// Prints schema + small samples, never the whole thing.
import { readFileSync } from 'node:fs'

const path = process.argv[2]
const raw = readFileSync(path, 'utf8')
const data = JSON.parse(raw)

function typeOf(v) {
  if (Array.isArray(v)) return `array[${v.length}]`
  if (v === null) return 'null'
  return typeof v
}

function schema(obj, depth = 0, maxDepth = 3) {
  if (depth > maxDepth) return '…'
  if (Array.isArray(obj)) {
    return obj.length ? [schema(obj[0], depth + 1, maxDepth)] : []
  }
  if (obj && typeof obj === 'object') {
    const out = {}
    for (const k of Object.keys(obj)) out[k] = schema(obj[k], depth + 1, maxDepth)
    return out
  }
  return typeOf(obj)
}

console.log('TOP-LEVEL:', typeOf(data))
if (Array.isArray(data)) {
  console.log('ARRAY LENGTH:', data.length)
  console.log('\n=== element[0] keys ===')
  console.log(Object.keys(data[0]))
  console.log('\n=== element[0] schema (depth 3) ===')
  console.log(JSON.stringify(schema(data[0], 0, 3), null, 2))
  // If multiple elements, show key sets across all
  if (data.length > 1) {
    console.log('\n=== keys per element ===')
    data.forEach((el, i) => console.log(`  [${i}]`, Object.keys(el)))
  }
}
