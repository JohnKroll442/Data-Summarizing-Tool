// Dump a single HAR entry's request body + response head, bounded.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const i = Number(process.argv[3])
const e = har.log.entries[i]
console.log('URL:', e.request.url)
console.log('METHOD:', e.request.method, 'STATUS:', e.response.status)
console.log('TIME(ms):', Math.round(e.time), 'timings:', JSON.stringify(e.timings))

const reqText = e.request?.postData?.text
console.log('\n--- REQUEST postData.mimeType:', e.request?.postData?.mimeType)
if (reqText) {
  try {
    const parsed = JSON.parse(reqText)
    // print top-level shape + how many queries batched
    const MAXSTR = 60
    function trunc(v, d = 0) {
      if (d > 4) return '…'
      if (typeof v === 'string') return v.length > MAXSTR ? v.slice(0, MAXSTR) + `…(${v.length})` : v
      if (Array.isArray(v)) { const h = v.slice(0, 3).map((x) => trunc(x, d + 1)); if (v.length > 3) h.push(`…(+${v.length - 3}, ${v.length} total)`); return h }
      if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = trunc(v[k], d + 1); return o }
      return v
    }
    console.log('REQUEST JSON shape:')
    console.log(JSON.stringify(trunc(parsed), null, 2))
  } catch {
    console.log('REQUEST (non-JSON, first 600 chars):\n', reqText.slice(0, 600))
  }
}
const resText = e.response?.content?.text
console.log('\n--- RESPONSE mimeType:', e.response?.content?.mimeType, 'size:', e.response?.content?.size)
if (typeof resText === 'string') {
  console.log('RESPONSE (first 300 chars):', resText.slice(0, 300))
}
