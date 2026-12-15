/**
 * parseHar — read a .har File, slim it to what the Network tab needs, and build
 * the MDS table rows (with batch parent/child grouping).
 *
 * Unlike the DevTools extension (which lazily fetches bodies via getContent),
 * a .har file carries response bodies inline, so model-building is synchronous.
 */
import { safeJsonParse, selectXhrEntries, classify, extractWidgetId, extractObjectId, extractInstanceId } from './harClassify'
import { extractPerformance, extractMessages } from './harPerformance'
import { batchChildren, collectBatchTiming, findBatchResponseSlice } from './harBatch'
import { isContentLibStory } from './harWidgetNames'
import { isPerfLogEntry } from './harPerfLog'
import { extractStoryName } from './harLayout'

/** StoryId from a request node's ClientInfo.Context, else ''. */
function extractStoryId(node) {
  return node?.ClientInfo?.Context?.StoryId || ''
}

const PERFLOG_RE = /userFriendlyPerfLog/

const startMs = (entry) => Date.parse(entry?.startedDateTime || '') || 0

/** Slim a raw HAR entry to the fields the tool uses (drops nothing we need). */
function slimEntry(entry) {
  return {
    url: entry.request?.url || '',
    method: entry.request?.method || 'GET',
    status: entry.response?.status ?? 0,
    statusText: entry.response?.statusText || '',
    time: entry.time || 0,
    startedDateTime: entry.startedDateTime || '',
    resourceType: entry._resourceType || '',
    requestHeaders: entry.request?.headers || [],
    responseHeaders: entry.response?.headers || [],
    requestText: entry.request?.postData?.text || '',
    responseText: entry.response?.content?.text || '',
    sizeBytes: entry.response?.content?.size || 0,
  }
}

/**
 * Build the slim model from a parsed HAR object. Keeps only INA GetResponse
 * (deduped to XHR), userFriendlyPerfLog, and contentLib STORY entries — each
 * with request/response bodies parsed once and cached on the slim entry.
 */
export function buildModel(har, { fileName = '', fileSize = 0 } = {}) {
  const entries = har?.log?.entries || []

  const inaXhr = selectXhrEntries(entries).map((e) => {
    const slim = slimEntry(e)
    slim.req = safeJsonParse(slim.requestText)
    slim.res = safeJsonParse(slim.responseText)
    return slim
  })

  const perfLog = entries
    .filter((e) => PERFLOG_RE.test(e.request?.url || ''))
    .map((e) => {
      const slim = slimEntry(e)
      slim.res = safeJsonParse(slim.responseText)
      return slim
    })
    .filter((s) => isPerfLogEntry(s))

  const contentLib = entries
    .filter((e) => /contentlib/i.test(e.request?.url || ''))
    .map((e) => {
      const slim = slimEntry(e)
      slim.req = safeJsonParse(slim.requestText)
      slim.res = safeJsonParse(slim.responseText)
      return slim
    })
    .filter((s) => isContentLibStory(s))

  const allStarts = inaXhr.map((e) => startMs(e)).filter(Boolean)
  const pageStart = allStarts.length ? Math.min(...allStarts) : 0

  return { fileName, fileSize, mds: inaXhr, perfLog, contentLib, pageStart }
}

/**
 * Build MDS table rows from the slim model. Batch parents get `children`;
 * heartbeat polls are dropped from the top level (their results fold into the
 * parent). Returns an array of rows.
 */
export function buildRows(model, widgetNames = {}) {
  const mds = model.mds || []

  // Index responses by batchId for child-timing correlation.
  const responsesByBatch = new Map()
  for (const e of mds) {
    const cls = classify(e.req)
    const bid = cls.batchId
    if (bid) {
      if (!responsesByBatch.has(bid)) responsesByBatch.set(bid, [])
      responsesByBatch.get(bid).push({ entry: e, body: e.res })
    }
  }
  // Keep each batch's responses in chronological order (earliest wins in timing).
  for (const list of responsesByBatch.values()) {
    list.sort((a, b) => startMs(a.entry) - startMs(b.entry))
  }

  const resolveWidget = (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return ''
    return ids.map((id) => widgetNames[id] || widgetNames[id?.replace?.(/-/g, '')] || id).join(', ')
  }

  const rows = []
  for (const e of mds) {
    const cls = classify(e.req)

    // Drop heartbeat polls from the top level — they only carry async results.
    if (cls.type === 'Batch Heartbeat') continue

    if (cls.isBatchParent) {
      const children = batchChildren(e.req)
      const responses = responsesByBatch.get(cls.batchId) || [{ entry: e, body: e.res }]
      const timing = collectBatchTiming({ entry: e, body: e.res }, responses)

      const childRows = children.map((c) => ({
        id: `${cls.batchId}:${c.instanceId}`,
        parentId: cls.batchId,
        instanceId: c.instanceId,
        type: 'Analytics',
        subType: c.subType,
        isBatchParent: false,
        isBatchChild: true,
        isDataInput: false,
        batchId: cls.batchId,
        widgetIds: c.widgetId,
        widget: resolveWidget(c.widgetId),
        objectId: c.objectId,
        storyId: extractStoryId(c.requestSlice),
        storyName: extractStoryName(c.requestSlice),
        cacheHit: timing.childPerf[c.instanceId]?.cacheHit ?? null,
        e2eMs: timing.childDurations[c.instanceId] ?? null,
        backendMs: secToMs(timing.childPerf[c.instanceId]?.backend),
        cpuMs: secToMs(timing.childPerf[c.instanceId]?.cpu),
        memoryBytes: timing.childPerf[c.instanceId]?.memoryBytes ?? null,
        messages: timing.childMessages[c.instanceId] || [],
        requestSlice: c.requestSlice,
        responseSlice: findBatchResponseSlice(c.instanceId, responses),
        entry: e,
      }))

      rows.push({
        id: cls.batchId,
        instanceId: cls.batchId,
        type: 'Batch',
        subType: null,
        isBatchParent: true,
        isDataInput: false,
        batchId: cls.batchId,
        widgetIds: [],
        widget: '',
        objectId: '',
        storyId: '',
        storyName: '',
        cacheHit: null,
        e2eMs: timing.parentDurationMs,
        backendMs: null,
        cpuMs: null,
        memoryBytes: null,
        messages: [],
        children: childRows,
        subRows: childRows, // UI5 AnalyticalTable tree-mode key
        entry: e,
      })
      continue
    }

    // Plain Analytics / Metadata / Data Input / Unknown — flat rows.
    const perf = extractPerformance(e.res)
    const storyNode = cls.isDataInput ? dataInputAnalytics(e.req) : e.req
    const widgetIds = cls.isDataInput ? extractWidgetId(dataInputAnalytics(e.req)) : extractWidgetId(e.req)
    rows.push({
      id: sigOf(e),
      instanceId: cls.isDataInput ? extractInstanceId(dataInputAnalytics(e.req)) : extractInstanceId(e.req, cls),
      type: cls.type,
      subType: cls.subType,
      isBatchParent: false,
      isDataInput: cls.isDataInput,
      batchId: null,
      widgetIds,
      widget: resolveWidget(widgetIds),
      objectId: cls.isDataInput ? extractObjectId(dataInputAnalytics(e.req)) : extractObjectId(e.req, cls),
      storyId: extractStoryId(storyNode),
      storyName: extractStoryName(storyNode),
      cacheHit: perf.cacheHit,
      e2eMs: e.time,
      backendMs: secToMs(perf.backend),
      cpuMs: secToMs(perf.cpu),
      memoryBytes: perf.memoryBytes,
      messages: extractMessages(e.res),
      entry: e,
    })
  }
  return rows
}

function dataInputAnalytics(reqBody) {
  if (!Array.isArray(reqBody?.Batch)) return null
  const item = reqBody.Batch.find((b) => b?.Analytics?.Definition?.NewValues != null)
  return item || null
}

function secToMs(sec) {
  return typeof sec === 'number' ? sec * 1000 : null
}

function sigOf(entry) {
  return `${entry.url}|${entry.startedDateTime}|${entry.time}`
}

/** Read + JSON.parse a .har File (async read, sync parse). Returns the HAR object. */
export async function readHarFile(file) {
  const text = await file.text()
  const har = JSON.parse(text)
  if (!har?.log?.entries) throw new Error('Not a valid HAR file (missing log.entries).')
  return har
}
