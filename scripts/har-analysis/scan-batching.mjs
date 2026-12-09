// Scan all GetResponse (InA) entries: how many widgets per request,
// request/response shape, async-batch usage. Aggregate output only.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

const widgetCountHist = {}
const respTopKeys = {}
let withBatchArray = 0
let batchPopulated = 0
let asyncReq = 0
const rows = []

for (let i = 0; i < entries.length; i++) {
  const e = entries[i]
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || '')) continue
  let widgets = []
  let dsType = ''
  try {
    const req = JSON.parse(e.request.postData.text)
    widgets = req?.ClientInfo?.Context?.WidgetId || []
    dsType = req?.Metadata?.DataSource?.Type || ''
  } catch {}
  const n = Array.isArray(widgets) ? widgets.length : 0
  widgetCountHist[n] = (widgetCountHist[n] || 0) + 1

  let topKeys = []
  try {
    const res = JSON.parse(e.response.content.text)
    topKeys = Object.keys(res)
    for (const k of topKeys) respTopKeys[k] = (respTopKeys[k] || 0) + 1
    if ('Batch' in res) { withBatchArray++; if (Array.isArray(res.Batch) && res.Batch.length) batchPopulated++ }
    if ('AsyncResponseRequest' in res) asyncReq++
  } catch {}

  rows.push({ i, n, dsType, time: Math.round(e.time || 0), sizeKB: Math.round((e.response?.content?.size || 0) / 1024), keys: topKeys.join('+') })
}

console.log('GetResponse (InA) CALLS:', rows.length)
console.log('\nWIDGETS-PER-REQUEST histogram {count: numRequests}:', widgetCountHist)
console.log('\nRESPONSE TOP-KEY frequency:', respTopKeys)
console.log('responses containing "Batch":', withBatchArray, ' | Batch populated (len>0):', batchPopulated, ' | with AsyncResponseRequest:', asyncReq)

console.log('\nMULTI-WIDGET (batched) REQUESTS (n>1):')
rows.filter((r) => r.n > 1).slice(0, 30).forEach((r) =>
  console.log(`  #${String(r.i).padStart(4)} widgets=${r.n} ${r.dsType} ${String(r.time).padStart(5)}ms ${String(r.sizeKB).padStart(5)}KB  [${r.keys}]`)
)
const multi = rows.filter((r) => r.n > 1)
console.log(`\n(${multi.length} of ${rows.length} requests carry >1 widget)`)
