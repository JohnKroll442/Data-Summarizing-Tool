/**
 * Async-batch correlation, ported from parser.js. In a batch, the initial
 * request carries several queries ({AsyncResponseRequest, Batch[]}); results
 * dribble back on the init response and/or heartbeat-poll responses, each
 * `response.Batch[]` item named by its `DataSource.InstanceId`. We correlate
 * children to results by InstanceId, earliest response wins.
 *
 * Bodies are inline in a .har, so this is all synchronous.
 */
import { extractPerformance, extractMessages } from './harPerformance'
import { extractWidgetId, extractObjectId, analyticsSubType, heartbeatBatchId } from './harClassify'

const startMs = (entry) => Date.parse(entry?.startedDateTime || '') || 0
const endMs = (entry) => startMs(entry) + (entry?.time || 0)

/** Is this a heartbeat poll (GetNextAsyncResponse) for the given batchId? */
export function isBatchPoll(reqBody, batchId) {
  const id = heartbeatBatchId(reqBody)
  return id != null && (batchId == null || id === batchId)
}

/**
 * Children of a batch parent, from its request Batch[]. Each ->
 * { instanceId, widgetId, subType, objectId, requestSlice }.
 */
export function batchChildren(initReqBody) {
  const batch = initReqBody?.Batch
  if (!Array.isArray(batch)) return []
  return batch
    .map((item) => {
      const a = item?.Analytics
      if (!a) return null
      return {
        instanceId: a.DataSource?.InstanceId || '',
        widgetId: extractWidgetId(item),
        subType: analyticsSubType(item),
        objectId: extractObjectId(item),
        requestSlice: item,
      }
    })
    .filter(Boolean)
}

/**
 * The response Batch[] slice for an InstanceId across the init + heartbeat
 * responses (earliest response wins). `responses` is an ordered array of
 * { entry, body } where body is the parsed response.
 */
export function findBatchResponseSlice(instanceId, responses) {
  for (const { body } of responses) {
    if (!Array.isArray(body?.Batch)) continue
    const hit = body.Batch.find((b) => b?.DataSource?.InstanceId === instanceId)
    if (hit) return hit
  }
  return null
}

/**
 * Compute per-child durations/perf/messages and the parent duration.
 * `init` = { entry, body } for the batch parent; `responses` = ordered
 * [{ entry, body }] of the init response + every heartbeat response for this
 * batchId (including the init response itself).
 *
 * Returns { parentDurationMs, childDurations, childPerf, childMessages } where
 * the maps are keyed by InstanceId.
 */
export function collectBatchTiming(init, responses) {
  const initStart = startMs(init.entry)
  const childDurations = {}
  const childPerf = {}
  const childMessages = {}
  let lastEnd = endMs(init.entry)

  for (const r of responses) {
    const batch = r.body?.Batch
    if (!Array.isArray(batch)) continue
    const respEnd = endMs(r.entry)
    for (const slice of batch) {
      const id = slice?.DataSource?.InstanceId
      if (!id) continue
      lastEnd = Math.max(lastEnd, respEnd)
      if (childDurations[id] == null) {
        // earliest response carrying this child wins
        childDurations[id] = Math.max(0, respEnd - initStart)
        childPerf[id] = extractPerformance(slice)
        childMessages[id] = extractMessages(slice)
      }
    }
  }
  return {
    parentDurationMs: Math.max(0, lastEnd - initStart),
    childDurations,
    childPerf,
    childMessages,
  }
}
