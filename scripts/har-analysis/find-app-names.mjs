import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const e = har.log.entries.find((x) => /contentlib/i.test(x.request?.url || '') && x._resourceType === 'xhr' && /getContent/.test(x.request?.postData?.text || ''))
const res = JSON.parse(e.response.content.text)
const cdata = typeof res.cdata === 'string' ? JSON.parse(res.cdata) : res.cdata
const content = typeof cdata.content === 'string' ? JSON.parse(cdata.content) : cdata.content
const entities = content.entities

const appEnt = entities.find((x) => x && x.app)
console.log('app entity id:', appEnt?.id)
const app = appEnt?.app
console.log('app type:', typeof app)
if (app && typeof app === 'object') {
  console.log('app keys:', Object.keys(app).slice(0, 40))
  if (app.names) {
    const names = typeof app.names === 'string' ? JSON.parse(app.names) : app.names
    const entries = Object.entries(names)
    console.log('\napp.names entries:', entries.length)
    entries.slice(0, 15).forEach(([k, v]) => console.log('   KEY:', k, '=> ', v))
  } else {
    console.log('app has NO names key')
  }
}

// Brute search: where does the known widget UUID 10604042 appear, and what "name" is near it?
const target = '10604042-6519-4512-9531-223956467292'
const raw = e.response.content.text
let idx = raw.indexOf(target)
console.log(`\noccurrences of ${target}:`, raw.split(target).length - 1, 'first at', idx)
if (idx >= 0) {
  console.log('context around first occurrence:')
  console.log(raw.slice(Math.max(0, idx - 120), idx + 120).replace(/\\n/g, ' '))
}
// Also search for a plausible widget name token near widget ids: look for "BenchmarkStrip" etc.
for (const token of ['Benchmark', 'Month_Table', 'ScenarioStrip', 'TrendStrip', 'Quarter']) {
  const at = raw.indexOf(token)
  console.log(`token "${token}" at`, at, at >= 0 ? raw.slice(Math.max(0, at - 80), at + 40).replace(/\\n/g, ' ') : '')
}
