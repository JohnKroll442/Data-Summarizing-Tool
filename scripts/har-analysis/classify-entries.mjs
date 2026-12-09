// Classify each InA GetResponse entry by request-body root keys so we can pick
// representative samples (metadata / plain analytics / batch parent / heartbeat).
import { readFileSync } from 'node:fs'
const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const entries = har.log.entries

function rootKind(reqBody) {
  if (!reqBody) return 'no-body'
  if (reqBody.Metadata) return 'Metadata'
  if (reqBody.AsyncResponseRequest && reqBody.Batch) return 'BATCH-PARENT'
  if (reqBody.AsyncResponseRequest) return 'AsyncResponseRequest-only'
  if (reqBody.Batch) return 'Batch(no-async)'
  if (reqBody.Analytics) {
    const acts = reqBody.Analytics.Actions
    const bid = Array.isArray(acts) ? acts.find((a) => a?.BatchId)?.BatchId : null
    if (bid) return 'HEARTBEAT(Analytics+Actions.BatchId)'
    return 'Analytics(plain)'
  }
  return 'Unknown(' + Object.keys(reqBody).join(',') + ')'
}

const counts = {}
const samples = {}
for (let i = 0; i < entries.length; i++) {
  const e = entries[i]
  const url = e.request?.url || ''
  if (!/\/sap\/bc\/ina\/service\/v2\/GetResponse/.test(url)) continue
  let req = null
  try { req = JSON.parse(e.request.postData.text) } catch {}
  const kind = rootKind(req)
  counts[kind] = (counts[kind] || 0) + 1
  const bid = req?.AsyncResponseRequest?.BatchId || (Array.isArray(req?.Analytics?.Actions) ? req.Analytics.Actions.find((a) => a?.BatchId)?.BatchId : null)
  const sizeKB = Math.round((e.response?.content?.size || 0) / 1024)
  ;(samples[kind] ||= []).push({ i, sizeKB, rt: e._resourceType, bid: bid ? bid.slice(0, 12) : '' })
}

console.log('REQUEST-ROOT KIND counts:', counts)
for (const k of Object.keys(samples)) {
  console.log(`\n${k}:`)
  samples[k].slice(0, 8).forEach((s) => console.log(`   #${String(s.i).padStart(4)} ${String(s.sizeKB).padStart(5)}KB rt=${s.rt} bid=${s.bid}`))
}

// Also locate contentLib STORY + userFriendlyPerfLog entries
console.log('\n=== contentLib + perfLog entries ===')
for (let i = 0; i < entries.length; i++) {
  const url = entries[i].request?.url || ''
  if (/\/contentLib/.test(url)) {
    let body = null
    try { body = JSON.parse(entries[i].request.postData.text) } catch {}
    const action = body?.action
    const rtype = body?.data?.resourceType
    console.log(`  contentLib #${i} action=${action} resourceType=${rtype} sizeKB=${Math.round((entries[i].response?.content?.size||0)/1024)} rt=${entries[i]._resourceType}`)
  }
  if (/userFriendlyPerfLog/.test(url)) {
    console.log(`  perfLog   #${i} ${entries[i].request.method} sizeKB=${Math.round((entries[i].response?.content?.size||0)/1024)} rt=${entries[i]._resourceType}`)
  }
}
