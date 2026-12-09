// Find where widget display-names live in the real contentLib STORY response.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

const e = entries.find((x) => /contentlib/i.test(x.request?.url || '') && x._resourceType === 'xhr' && /getContent/.test(x.request?.postData?.text || ''))
if (!e) { console.log('no contentlib getContent xhr found'); process.exit(0) }
const res = JSON.parse(e.response.content.text)

console.log('response root keys:', Object.keys(res))
console.log('typeof res.cdata:', typeof res.cdata)
let cdata = res.cdata
if (typeof cdata === 'string') { console.log('cdata is STRING, length', cdata.length, '→ parsing'); cdata = JSON.parse(cdata) }
console.log('cdata keys:', cdata ? Object.keys(cdata) : 'n/a')

let content = cdata?.content
if (typeof content === 'string') { console.log('content is STRING → parsing'); content = JSON.parse(content) }
console.log('content keys:', content ? Object.keys(content).slice(0, 40) : 'n/a')

// Search anywhere in the response for a key "names" and "uqmStoryFilters" and widget-ish names.
const hits = { names: [], uqmStoryFilters: [], widgets: [] }
function walk(node, path, depth) {
  if (depth > 8 || node == null) return
  if (typeof node === 'string') {
    // try to parse embedded JSON strings that look like objects/arrays
    const t = node.trim()
    if ((t.startsWith('{') || t.startsWith('[')) && t.length < 200000) {
      try { walk(JSON.parse(node), path + '(parsed)', depth + 1) } catch { /* ignore */ }
    }
    return
  }
  if (typeof node !== 'object') return
  if (!Array.isArray(node)) {
    for (const k of Object.keys(node)) {
      if (k === 'names' && hits.names.length < 3) hits.names.push({ path: path + '.' + k, sample: previewNames(node[k]) })
      if (k === 'uqmStoryFilters' && hits.uqmStoryFilters.length < 3) hits.uqmStoryFilters.push({ path: path + '.' + k, len: Array.isArray(node[k]) ? node[k].length : '?' })
      if (k === 'widgets' && hits.widgets.length < 3) hits.widgets.push({ path: path + '.' + k, keys: node[k] && typeof node[k] === 'object' ? Object.keys(node[k]).slice(0, 5) : typeof node[k] })
      walk(node[k], path + '.' + k, depth + 1)
    }
  } else {
    for (let i = 0; i < Math.min(node.length, 20); i++) walk(node[i], path + '[' + i + ']', depth + 1)
  }
}
function previewNames(v) {
  let obj = v
  if (typeof v === 'string') { try { obj = JSON.parse(v) } catch { return 'string' } }
  if (obj && typeof obj === 'object') return Object.entries(obj).slice(0, 3)
  return typeof obj
}
walk(res, 'root', 0)
console.log('\nFOUND "names" at:', JSON.stringify(hits.names, null, 1))
console.log('FOUND "uqmStoryFilters" at:', JSON.stringify(hits.uqmStoryFilters, null, 1))
console.log('FOUND "widgets" at:', JSON.stringify(hits.widgets, null, 1))
