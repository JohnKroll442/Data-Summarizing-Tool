// Bounded request-root + response-root inspector for a list of entries.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries
const picks = process.argv.slice(3).map(Number)

const MAXSTR = 55, MAXARR = 3
function trunc(v, d = 0, maxd = 4) {
  if (d > maxd) return '…'
  if (typeof v === 'string') return v.length > MAXSTR ? v.slice(0, MAXSTR) + `…(${v.length})` : v
  if (Array.isArray(v)) { const h = v.slice(0, MAXARR).map((x) => trunc(x, d + 1, maxd)); if (v.length > MAXARR) h.push(`…(+${v.length - MAXARR}, ${v.length})`); return h }
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = trunc(v[k], d + 1, maxd); return o }
  return v
}

for (const i of picks) {
  const e = entries[i]
  console.log(`\n============ #${i}  ${e.request.method} ${e._resourceType} time=${Math.round(e.time)}ms size=${e.response?.content?.size} ============`)
  console.log('URL:', (e.request.url || '').slice(0, 90))
  let req = null, res = null
  try { req = JSON.parse(e.request.postData.text) } catch {}
  try { res = JSON.parse(e.response.content.text) } catch {}
  console.log('--- REQUEST root ---'); console.log(JSON.stringify(trunc(req, 0, 4), null, 1))
  console.log('--- RESPONSE root ---'); console.log(JSON.stringify(trunc(res, 0, 3), null, 1))
}
