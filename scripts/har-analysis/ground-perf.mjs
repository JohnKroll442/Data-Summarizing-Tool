// Ground extractPerformance + widget names + perfLog against real data.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

// 1) Unique PerformanceData.Measurements descriptions across all InA responses,
//    and whether "Plan execution" ever appears (cache miss marker).
const descs = new Set()
let sawPlanExec = 0, sawOverall = 0, sawCpu = 0, sawMem = 0, sawExecSteps = 0
function scanPerf(pd) {
  if (!pd?.Measurements) return
  for (const m of pd.Measurements) {
    descs.add(m.Description)
    if (m.Description === 'Plan execution') sawPlanExec++
    if (m.Description === 'Overall runtime') sawOverall++
    if (m.Description === 'CPU Time') sawCpu++
    if (m.Description === 'Peak memory usage estimate') sawMem++
  }
}
for (const e of entries) {
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || '')) continue
  let res = null; try { res = JSON.parse(e.response.content.text) } catch {}
  if (!res) continue
  scanPerf(res.PerformanceData)
  if (Array.isArray(res.Batch)) for (const b of res.Batch) scanPerf(b.PerformanceData)
  if (res.PerformanceData?.ExecutionSteps || res.PerformanceAnalysis?.ExecutionSteps) sawExecSteps++
}
console.log('UNIQUE Measurement Descriptions:')
;[...descs].sort().forEach((d) => console.log('   -', d))
console.log(`markers: Plan execution=${sawPlanExec} Overall runtime=${sawOverall} CPU Time=${sawCpu} Peak memory=${sawMem} ExecutionSteps responses=${sawExecSteps}`)

// 2) contentlib STORY response shape (case-insensitive)
console.log('\n=== contentlib entries ===')
for (let i = 0; i < entries.length; i++) {
  const url = entries[i].request?.url || ''
  if (!/contentlib/i.test(url)) continue
  let body = null, res = null
  try { body = JSON.parse(entries[i].request.postData.text) } catch {}
  try { res = JSON.parse(entries[i].response.content.text) } catch {}
  const action = body?.action
  const rtype = body?.data?.resourceType
  console.log(`  #${i} rt=${entries[i]._resourceType} action=${action} resourceType=${rtype} respKeys=${res ? Object.keys(res).join(',') : 'n/a'}`)
  if (res?.resource) {
    const ents = res.resource?.cdata?.content?.entities
    console.log('     resource.cdata.content.entities length:', Array.isArray(ents) ? ents.length : typeof ents)
    if (Array.isArray(ents) && ents[0]) console.log('     entity[0] keys:', Object.keys(ents[0]))
  }
}

// 3) perfLog response shape
console.log('\n=== perfLog response (first one) ===')
for (let i = 0; i < entries.length; i++) {
  if (!/userFriendlyPerfLog/.test(entries[i].request?.url || '')) continue
  let res = null; try { res = JSON.parse(entries[i].response.content.text) } catch {}
  console.log(`  #${i} respKeys=${res ? Object.keys(res).join(',') : 'n/a'}`)
  if (res?.fact?.[0]) console.log('     fact[0] keys:', Object.keys(res.fact[0]))
  if (res?.fact) { const xhr = res.fact.find((f) => f.type === 'xhr'); if (xhr) console.log('     backend fact keys:', Object.keys(xhr)) }
  break
}
