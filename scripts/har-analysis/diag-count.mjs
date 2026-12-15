// Check for count inflation specific to a saved .har: distinct InstanceIds in
// REQUESTS vs RESPONSES, children per batch parent, and whether the same
// InstanceId is requested by multiple batch parents (genuine re-query) vs
// merely re-delivered across heartbeat responses (must NOT inflate counts).
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

const ina = entries.filter((e) => /\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(e.request?.url || ''))
const xhr = ina.filter((e) => e._resourceType === 'xhr')
const fetch = ina.filter((e) => e._resourceType === 'fetch')
console.log(`INA entries total=${ina.length} xhr=${xhr.length} fetch=${fetch.length} (fetch dropped)`)

let parents = 0, heartbeats = 0, plain = 0, metadata = 0
const reqInstances = []      // every InstanceId requested (from batch parent request bodies + plain)
const respInstanceSet = new Set()
const reqInstanceCountByParent = {}

for (const e of xhr) {
  let req = null; try { req = JSON.parse(e.request.postData.text) } catch {}
  let res = null; try { res = JSON.parse(e.response.content.text) } catch {}
  if (!req) continue

  if (req.AsyncResponseRequest && Array.isArray(req.Batch)) {
    parents++
    const bid = req.AsyncResponseRequest.BatchId
    for (const item of req.Batch) {
      const inst = item?.Analytics?.DataSource?.InstanceId
      if (inst) { reqInstances.push(inst); reqInstanceCountByParent[inst] = (reqInstanceCountByParent[inst] || 0) + 1 }
    }
  } else if (req.AsyncResponseRequest) {
    heartbeats++
  } else if (req.Metadata) {
    metadata++
    const inst = req.Metadata?.DataSource?.InstanceId
    if (inst) reqInstances.push(inst)
  } else if (req.Analytics) {
    plain++
    const inst = req.Analytics?.DataSource?.InstanceId
    if (inst) reqInstances.push(inst)
  }

  // responses: collect every InstanceId delivered (across all responses)
  if (Array.isArray(res?.Batch)) for (const b of res.Batch) { if (b?.DataSource?.InstanceId) respInstanceSet.add(b.DataSource.InstanceId) }
}

console.log(`\nbatch parents=${parents} heartbeats=${heartbeats} plain Analytics=${plain} metadata=${metadata}`)
console.log(`requested InstanceIds: total=${reqInstances.length} distinct=${new Set(reqInstances).size}`)
console.log(`responded InstanceIds (distinct): ${respInstanceSet.size}`)

const dupReq = Object.entries(reqInstanceCountByParent).filter(([, n]) => n > 1)
console.log(`\nInstanceIds requested by >1 batch parent (genuine re-query): ${dupReq.length}`)
dupReq.slice(0, 20).forEach(([id, n]) => console.log(`   ${id.slice(0, 16)} x${n}`))

// Children per parent
console.log('\nchildren per batch parent:')
for (const e of xhr) {
  let req = null; try { req = JSON.parse(e.request.postData.text) } catch {}
  if (req?.AsyncResponseRequest && Array.isArray(req.Batch)) {
    const insts = req.Batch.map((i) => i?.Analytics?.DataSource?.InstanceId).filter(Boolean)
    console.log(`   BatchId=${req.AsyncResponseRequest.BatchId} children=${req.Batch.length} distinctInst=${new Set(insts).size}`)
  }
}
