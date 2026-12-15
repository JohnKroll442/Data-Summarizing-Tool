// Dump the FULL measurement set for the first few UUID-instance batch slices,
// plus any numeric-instance (envelope/metadata) records, to see every signal.
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

const UUID = /^[0-9a-f]{8}-/i
let dumpedUuid = 0
let dumpedNum = 0

function dump(label, pd) {
  console.log(`\n=== ${label} ===`)
  console.log(`SessionId=${pd.SessionId} StepId=${pd.StepId} Runtime=${pd.Runtime}`)
  for (const m of pd.Measurements) {
    const v = m.Time != null ? `Time=${m.Time}s` : m.Value != null ? `Value=${m.Value}` : ''
    console.log(`   ${String(m.Description).padEnd(42)} ${String(v).padEnd(18)} Calls=${m.Calls ?? '-'}`)
  }
}

for (const e of entries) {
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || '')) continue
  if (e._resourceType && e._resourceType !== 'xhr') continue
  let res = null; try { res = JSON.parse(e.response.content.text) } catch {}
  if (!res) continue
  if (res.PerformanceData?.Measurements && dumpedNum < 2) {
    dump(`ROOT inst=${res.DataSource?.InstanceId || '(none)'}`, res.PerformanceData); dumpedNum++
  }
  if (Array.isArray(res.Batch)) {
    for (const b of res.Batch) {
      if (!b?.PerformanceData?.Measurements) continue
      const inst = b.DataSource?.InstanceId || ''
      if (UUID.test(inst) && dumpedUuid < 2) { dump(`BATCH SLICE inst=${inst}`, b.PerformanceData); dumpedUuid++ }
    }
  }
  if (dumpedUuid >= 2 && dumpedNum >= 2) break
}

// Also: does any slice have "Plan execution" with Calls=0 or Time=0 (plan reused from cache)?
console.log('\n\n=== Plan execution Time/Calls distribution across ALL slices ===')
const dist = []
for (const e of entries) {
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || '')) continue
  if (e._resourceType && e._resourceType !== 'xhr') continue
  let res = null; try { res = JSON.parse(e.response.content.text) } catch {}
  if (!res) continue
  const scan = (pd, inst) => {
    const pe = pd?.Measurements?.find((m) => m.Description === 'Plan execution')
    const db = pd?.Measurements?.find((m) => m.Description === 'Database SQL')
    if (pe) dist.push({ inst: String(inst).slice(0, 12), peTime: pe.Time, peCalls: pe.Calls, dbCalls: db?.Calls ?? 0 })
  }
  scan(res.PerformanceData, res.DataSource?.InstanceId || 'root')
  if (Array.isArray(res.Batch)) for (const b of res.Batch) scan(b.PerformanceData, b.DataSource?.InstanceId || 'slice')
}
console.log(`slices with Plan execution: ${dist.length}`)
console.log(`  with peCalls===0: ${dist.filter((d) => d.peCalls === 0).length}`)
console.log(`  with dbCalls===0: ${dist.filter((d) => d.dbCalls === 0).length}`)
console.log(`  with dbCalls>0:  ${dist.filter((d) => d.dbCalls > 0).length}`)
