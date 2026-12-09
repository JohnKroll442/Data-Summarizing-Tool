// HAR summarizer — parses the (large) HAR and prints ONLY aggregate summaries.
// Run with extra heap: node --max-old-space-size=8192 summarize-har.mjs <file>
import { readFileSync } from 'node:fs'

const path = process.argv[2]
const har = JSON.parse(readFileSync(path, 'utf8'))
const entries = har.log?.entries ?? []

console.log('TOTAL ENTRIES:', entries.length)
console.log('PAGES:', (har.log?.pages ?? []).length)

// Normalize a URL to host + path (strip query), for grouping.
function norm(u) {
  try {
    const { host, pathname } = new URL(u)
    return host + pathname
  } catch {
    return u.slice(0, 60)
  }
}

const byResourceType = {}
const byStatus = {}
const byMethod = {}
const pathCounts = {}
let jsonBodies = 0
let totalBodyBytes = 0
const batchLike = [] // entries whose response body looks like a widget data/batch call

for (let i = 0; i < entries.length; i++) {
  const e = entries[i]
  const rt = e._resourceType || '?'
  byResourceType[rt] = (byResourceType[rt] || 0) + 1
  const status = e.response?.status ?? '?'
  byStatus[status] = (byStatus[status] || 0) + 1
  const m = e.request?.method ?? '?'
  byMethod[m] = (byMethod[m] || 0) + 1

  const p = norm(e.request?.url || '')
  pathCounts[p] = (pathCounts[p] || 0) + 1

  const text = e.response?.content?.text
  const mime = e.response?.content?.mimeType || ''
  const size = e.response?.content?.size ?? 0
  totalBodyBytes += size
  if (mime.includes('json') && typeof text === 'string') {
    jsonBodies++
    if (text.includes('"Batch"') || text.includes('"Grids"') || text.includes('"AsyncResponseRequest"') || text.includes('"PerformanceData"')) {
      batchLike.push({
        i,
        url: p,
        method: m,
        status,
        time: Math.round(e.time || 0),
        wait: Math.round(e.timings?.wait || 0),
        sizeKB: Math.round(size / 1024),
        started: e.startedDateTime,
      })
    }
  }
}

console.log('\nBY METHOD:', byMethod)
console.log('BY STATUS:', byStatus)
console.log('BY RESOURCE TYPE:', byResourceType)
console.log('JSON RESPONSE BODIES:', jsonBodies)
console.log('TOTAL RESPONSE BODY BYTES:', (totalBodyBytes / 1024 / 1024).toFixed(1), 'MB')

console.log('\nTOP 20 URL PATHS BY COUNT:')
Object.entries(pathCounts)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 20)
  .forEach(([p, c]) => console.log(`  ${String(c).padStart(4)}  ${p}`))

console.log(`\nWIDGET/BATCH-LIKE JSON RESPONSES: ${batchLike.length}`)
console.log('(first 25)')
batchLike.slice(0, 25).forEach((b) =>
  console.log(`  #${String(b.i).padStart(4)} ${b.method} ${b.status} time=${String(b.time).padStart(5)}ms wait=${String(b.wait).padStart(5)}ms ${String(b.sizeKB).padStart(5)}KB  ${b.url}`)
)

// Timing stats on batch-like calls
if (batchLike.length) {
  const times = batchLike.map((b) => b.time).sort((a, b) => a - b)
  const sum = times.reduce((a, b) => a + b, 0)
  console.log('\nBATCH-LIKE TIMING (ms): min', times[0], 'median', times[Math.floor(times.length / 2)], 'max', times[times.length - 1], 'avg', Math.round(sum / times.length))
}
