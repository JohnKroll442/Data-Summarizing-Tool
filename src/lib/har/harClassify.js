/**
 * Classification of SAC INA/MDS calls from the request-body JSON root, ported
 * from the DevTools extension's parser.js (see ARCHITECTURE.md "Domain").
 *
 * In a .har file response bodies are inline, so everything here is synchronous.
 */

/** Tolerant JSON parse — returns null on failure or non-string input. */
export function safeJsonParse(text) {
  if (text == null) return null
  if (typeof text === 'object') return text
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Some SAC layers double-encode nested objects as JSON strings. Normalize. */
export function asObject(v) {
  if (typeof v === 'string') return safeJsonParse(v)
  return v && typeof v === 'object' ? v : null
}

const INA_RE = /\/sap\/bc\/ina\/service\/v2\/GetResponse/

export function isInaEntry(entry) {
  return INA_RE.test(entry?.request?.url || '')
}

/**
 * SAC emits both a `fetch` and an `xhr` HAR entry per INA call; only the XHR
 * carries the response body, so keep the XHR and drop the paired Fetch. Entries
 * lacking `_resourceType` fall back to URL+body dedupe (keep the larger body).
 */
export function selectXhrEntries(entries) {
  const ina = entries.filter(isInaEntry)
  const typed = ina.filter((e) => e._resourceType === 'xhr' || e._resourceType === 'fetch')
  const untyped = ina.filter((e) => e._resourceType !== 'xhr' && e._resourceType !== 'fetch')

  // Typed: keep every xhr, drop every fetch.
  const kept = typed.filter((e) => e._resourceType === 'xhr')

  // Untyped: dedupe by url + request body, keeping the entry with the larger response.
  const seen = new Map()
  for (const e of untyped) {
    const key = (e.request?.url || '') + '|' + (e.request?.postData?.text || '')
    const prev = seen.get(key)
    const size = e.response?.content?.size || 0
    if (!prev || size > (prev.response?.content?.size || 0)) seen.set(key, e)
  }
  return [...kept, ...seen.values()]
}

/** The batch-id carried by a heartbeat (GetNextAsyncResponse) request, else null. */
export function heartbeatBatchId(reqBody) {
  const actions = reqBody?.Analytics?.Actions
  if (!Array.isArray(actions)) return null
  const hit = actions.find((a) => a && a.BatchId)
  return hit ? hit.BatchId : null
}

/**
 * A Data Input submission is a synchronous Batch write: a Batch[] item whose
 * Analytics.Definition.NewValues is set (no AsyncResponseRequest). Returns that
 * item, or null.
 */
export function dataInputItem(reqBody) {
  if (!reqBody || reqBody.AsyncResponseRequest || !Array.isArray(reqBody.Batch)) return null
  for (const item of reqBody.Batch) {
    const a = item?.Analytics
    if (a?.Definition?.NewValues != null) return item
  }
  return null
}

/**
 * Normalize an Analytics payload that may appear at the root, as a batch item
 * (`Batch[0].Analytics`), or already be the Analytics object. Returns the
 * `Analytics` object or null.
 */
export function unwrapAnalytics(node) {
  if (!node || typeof node !== 'object') return null
  if (node.Analytics) return node.Analytics
  if (Array.isArray(node.Batch) && node.Batch[0]?.Analytics) return node.Batch[0].Analytics
  if (node.DataSource || node.Definition) return node // already an Analytics obj
  return null
}

/** perf-log widget ids are bare 32-hex; MDS bodies use dashed UUIDs. Strip dashes. */
export function normalizeWidgetId(id) {
  return typeof id === 'string' ? id.replace(/-/g, '').toLowerCase() : ''
}

/** WidgetId array from a call/batch-item ClientInfo.Context. */
export function extractWidgetId(node) {
  const ctx = node?.ClientInfo?.Context
  const w = ctx?.WidgetId
  if (Array.isArray(w)) return w
  if (w) return [w]
  return []
}

/** Object identity of an Analytics/Metadata call (see ARCHITECTURE "Object ID"). */
export function extractObjectId(node, { type } = {}) {
  if (type === 'Metadata') return node?.Metadata?.DataSource?.ObjectName || ''
  const a = unwrapAnalytics(node)
  if (!a) return ''
  const dims = a.Definition?.Dimensions
  // Master Data (single dim) is identified by the dimension name.
  if (Array.isArray(dims) && dims.length === 1) return dims[0]?.Name || a.DataSource?.ObjectName || ''
  return a.DataSource?.ObjectName || ''
}

/** Instance id of a call: Analytics/Metadata DataSource.InstanceId. */
export function extractInstanceId(node, { type } = {}) {
  if (type === 'Metadata') return node?.Metadata?.DataSource?.InstanceId || ''
  const a = unwrapAnalytics(node)
  return a?.DataSource?.InstanceId || ''
}

/** Analytics sub-type from dimension count: 1 -> Master Data, >1 -> Fact Data. */
export function analyticsSubType(node) {
  const a = unwrapAnalytics(node)
  const dims = a?.Definition?.Dimensions
  if (!Array.isArray(dims)) return null
  if (dims.length === 1) return 'Master Data'
  if (dims.length > 1) return 'Fact Data'
  return null
}

/**
 * Classify a request body into a call type. Returns:
 *   { type, subType, batchId, isBatchParent, isDataInput }
 * type ∈ Metadata | Analytics | Batch | 'Batch Heartbeat' | Unknown
 */
export function classify(reqBody) {
  if (!reqBody || typeof reqBody !== 'object') {
    return { type: 'Unknown', subType: null, batchId: null, isBatchParent: false, isDataInput: false }
  }
  if (reqBody.Metadata) {
    return { type: 'Metadata', subType: null, batchId: null, isBatchParent: false, isDataInput: false }
  }
  if (reqBody.AsyncResponseRequest) {
    // {AsyncResponseRequest, Batch} = batch parent; AsyncResponseRequest alone = heartbeat.
    if (Array.isArray(reqBody.Batch)) {
      return { type: 'Batch', subType: null, batchId: reqBody.AsyncResponseRequest.BatchId || null, isBatchParent: true, isDataInput: false }
    }
    return { type: 'Batch Heartbeat', subType: null, batchId: reqBody.AsyncResponseRequest.BatchId || null, isBatchParent: false, isDataInput: false }
  }
  const di = dataInputItem(reqBody)
  if (di) {
    return { type: 'Batch', subType: analyticsSubType(di), batchId: null, isBatchParent: false, isDataInput: true }
  }
  if (reqBody.Analytics) {
    const hbId = heartbeatBatchId(reqBody)
    if (hbId) return { type: 'Batch Heartbeat', subType: null, batchId: hbId, isBatchParent: false, isDataInput: false }
    return { type: 'Analytics', subType: analyticsSubType(reqBody), batchId: null, isBatchParent: false, isDataInput: false }
  }
  if (Array.isArray(reqBody.Batch)) {
    return { type: 'Batch', subType: null, batchId: null, isBatchParent: false, isDataInput: false }
  }
  return { type: 'Unknown', subType: null, batchId: null, isBatchParent: false, isDataInput: false }
}
