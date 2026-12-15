// Diagnose cache hit/miss: for each INA response (root + batch slices), dump
// the InstanceId and key measurements, so we can see whether "Plan execution"
// is really the right discriminator vs. actual DB activity.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

function measMap(pd) {
  const out = {}
  if (!pd?.Measurements) return out
  for (const m of pd.Measurements) {
    out[m.Description] = { time: m.Time, value: m.Value, calls: m.Calls }
  }
  return out
}

function classifyPerf(mm) {
  const has = (d) => Object.prototype.hasOwnProperty.call(mm, d)
  return {
    planExec: has('Plan execution'),
    prepPlan: has('Preparation plan execution'),
    ceQoGen: has('CE QO plan generation'),
    dbSql: mm['Database SQL']?.calls ?? null,
    overall: mm['Overall runtime']?.time ?? null,
    metaCache: has('Metadata Cache'),
  }
}

const records = []
let idx = 0
for (const e of entries) {
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || '')) continue
  if (e._resourceType && e._resourceType !== 'xhr') continue
  let res = null; try { res = JSON.parse(e.response.content.text) } catch {}
  if (!res) continue
  idx++
  // root-level perf (plain calls)
  if (res.PerformanceData?.Measurements) {
    const mm = measMap(res.PerformanceData)
    records.push({ src: `root#${idx}`, inst: res.DataSource?.InstanceId || res.PerformanceData?.SessionId || '(root)', ...classifyPerf(mm) })
  }
  // batch slices
  if (Array.isArray(res.Batch)) {
    for (const b of res.Batch) {
      if (!b?.PerformanceData?.Measurements) continue
      const mm = measMap(b.PerformanceData)
      records.push({ src: `batch#${idx}`, inst: b.DataSource?.InstanceId || '(slice)', ...classifyPerf(mm) })
    }
  }
}

console.log(`total perf-bearing records: ${records.length}`)
let planYesDbYes = 0, planYesDbZero = 0, planNo = 0
console.log('\ninst            planExec prepPlan ceQoGen  Database_SQL_calls  overall(s)')
for (const r of records) {
  if (!r.planExec) planNo++
  else if (r.dbSql && r.dbSql > 0) planYesDbYes++
  else planYesDbZero++
  console.log(
    `${String(r.inst).slice(0, 14).padEnd(15)} ${String(r.planExec).padEnd(8)} ${String(r.prepPlan).padEnd(8)} ${String(r.ceQoGen).padEnd(8)} ${String(r.dbSql).padEnd(19)} ${r.overall ?? '-'}`,
  )
}
console.log(`\nSUMMARY: planExec absent (HIT by current rule)=${planNo}`)
console.log(`         planExec present + DB SQL calls>0 (real miss)=${planYesDbYes}`)
console.log(`         planExec present + DB SQL calls 0/none (plan built but no DB? )=${planYesDbZero}`)
