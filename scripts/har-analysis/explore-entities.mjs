// Explore cdata.content.entities to find widget id -> display-name mapping.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const e = har.log.entries.find((x) => /contentlib/i.test(x.request?.url || '') && x._resourceType === 'xhr' && /getContent/.test(x.request?.postData?.text || ''))
const res = JSON.parse(e.response.content.text)
const cdata = typeof res.cdata === 'string' ? JSON.parse(res.cdata) : res.cdata
const content = typeof cdata.content === 'string' ? JSON.parse(cdata.content) : cdata.content
const entities = content.entities

console.log('entities type:', Array.isArray(entities) ? `array[${entities.length}]` : typeof entities)
const arr = Array.isArray(entities) ? entities : Object.values(entities || {})
console.log('entity count:', arr.length)

// Show the shape of the first few entities: keys + any id/name/title fields.
for (let i = 0; i < Math.min(arr.length, 6); i++) {
  const ent = arr[i]
  if (!ent || typeof ent !== 'object') { console.log(`\n[${i}]`, typeof ent, ent); continue }
  console.log(`\n[${i}] keys:`, Object.keys(ent).slice(0, 25))
  for (const k of ['id', 'name', 'title', 'widgetId', 'type', 'subType', 'kind', 'displayName', 'customTitle']) {
    if (ent[k] != null) console.log(`     ${k}:`, typeof ent[k] === 'object' ? JSON.stringify(ent[k]).slice(0, 80) : ent[k])
  }
}

// How are entities keyed (if object)? show first keys
if (!Array.isArray(entities) && entities) {
  console.log('\nentities object keys (first 10):', Object.keys(entities).slice(0, 10))
  const firstKey = Object.keys(entities)[0]
  console.log('entities[firstKey]:', JSON.stringify(entities[firstKey], null, 1).slice(0, 400))
}
