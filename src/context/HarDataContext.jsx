import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readHarFile, buildModel, buildRows } from '../lib/har/parseHar'
import { extractWidgetNames } from '../lib/har/harWidgetNames'
import { parsePerfLog, mergePerfLogEvents } from '../lib/har/harPerfLog'
import { loadHarCache, saveHarCache } from '../lib/harCache'

/**
 * HarDataContext — holds the parsed SAC HAR for the Network tab.
 *
 * Separate from CsvDataContext on purpose: the HAR is large and session-scoped,
 * and the Network tab is usable independently of the CSV views. The RAW HAR
 * (~1 GB object graph) is discarded right after we build the slim model, so only
 * the ~MB-scale derived rows/model survive in memory.
 *
 * Those derived artifacts ARE persisted to IndexedDB (see harCache.js) as a
 * small recent-ring, so a previously-loaded HAR can be reopened from the home
 * page without re-parsing. Persistence is best-effort: if a bundle is too large
 * or IndexedDB is unavailable, the save silently no-ops and the live session is
 * unaffected.
 */
export const HarDataContext = createContext(null)

const RING_LIMIT = 5

function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `h-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/** Leaf-call count = flat rows + batch children (matches NetworkView's meta). */
function countCalls(rows) {
  return (rows || []).reduce((n, r) => n + (r.isBatchParent ? (r.children?.length || 0) : 1), 0)
}
function countBatches(rows) {
  return (rows || []).filter((r) => r.isBatchParent).length
}

export function HarDataProvider({ children }) {
  const [status, setStatus] = useState('idle') // idle | parsing | ready | error
  const [error, setError] = useState('')
  const [fileName, setFileName] = useState('')
  const [fileSize, setFileSize] = useState(0)
  const [model, setModel] = useState(null)
  const [rows, setRows] = useState([])
  const [widgetNames, setWidgetNames] = useState({})
  const [perfLogEvents, setPerfLogEvents] = useState([])
  // Recent-ring metadata (the home-page list); bundles themselves live in the
  // cache ref + IndexedDB, not in React state (they are large).
  const [recentHars, setRecentHars] = useState([])
  const cacheRef = useRef({ recentHars: [], bundlesById: {} })
  // Guards against a stale parse (user picks a second file mid-parse) landing late.
  const parseToken = useRef(0)

  // Hydrate the recent ring from IndexedDB once on mount.
  useEffect(() => {
    let cancelled = false
    loadHarCache().then((cached) => {
      if (cancelled || !cached) return
      cacheRef.current = {
        recentHars: cached.recentHars || [],
        bundlesById: cached.bundlesById || {},
      }
      setRecentHars(cacheRef.current.recentHars)
    })
    return () => { cancelled = true }
  }, [])

  // Persist a freshly-derived bundle into the recent ring (deduped by
  // name+size, capped to RING_LIMIT, orphaned bundles pruned).
  const persistBundle = useCallback((bundle) => {
    const cache = cacheRef.current
    const existing = cache.recentHars.find(
      (m) => m.fileName === bundle.fileName && m.fileSize === bundle.fileSize,
    )
    const id = existing?.id || newId()
    const meta = {
      id,
      fileName: bundle.fileName,
      fileSize: bundle.fileSize,
      uploadedAt: Date.now(),
      callCount: countCalls(bundle.rows),
      batchCount: countBatches(bundle.rows),
    }
    const nextRecent = [meta, ...cache.recentHars.filter((m) => m.id !== id)].slice(0, RING_LIMIT)
    const nextBundles = { ...cache.bundlesById, [id]: bundle }
    const liveIds = new Set(nextRecent.map((m) => m.id))
    for (const key of Object.keys(nextBundles)) {
      if (!liveIds.has(key)) delete nextBundles[key]
    }
    cacheRef.current = { recentHars: nextRecent, bundlesById: nextBundles }
    setRecentHars(nextRecent)
    saveHarCache(cacheRef.current)
    return id
  }, [])

  const setHarData = useCallback(async (file) => {
    const token = ++parseToken.current
    setStatus('parsing')
    setError('')
    setFileName(file.name)
    setFileSize(file.size)
    try {
      // file.text() is async (yields so the busy indicator paints); JSON.parse
      // is the brief main-thread freeze for a large HAR.
      const har = await readHarFile(file)
      if (token !== parseToken.current) return
      const built = buildModel(har, { fileName: file.name, fileSize: file.size })
      const names = built.contentLib.reduce((acc, e) => Object.assign(acc, extractWidgetNames(e.res)), {})
      const builtRows = buildRows(built, names)
      const events = mergePerfLogEvents(built.perfLog.map((e) => parsePerfLog(e.res)))
      if (token !== parseToken.current) return
      setModel(built)
      setWidgetNames(names)
      setRows(builtRows)
      setPerfLogEvents(events)
      setStatus('ready')
      // Persist a SLIM model: downstream only reads model.fileName (see
      // buildHarPayload), so we drop the heavy mds/contentLib/perfLog arrays —
      // the rendered data lives in `rows` / `perfLogEvents`, persisted below.
      persistBundle({
        model: { fileName: built.fileName, fileSize: built.fileSize, pageStart: built.pageStart },
        rows: builtRows,
        widgetNames: names,
        perfLogEvents: events,
        fileName: file.name,
        fileSize: file.size,
      })
    } catch (err) {
      if (token !== parseToken.current) return
      setError(err?.message || 'Failed to parse HAR file.')
      setStatus('error')
    }
  }, [persistBundle])

  // Reopen a cached HAR into the live view without re-parsing.
  const selectRecentHar = useCallback((id) => {
    const bundle = cacheRef.current.bundlesById[id]
    if (!bundle) return false
    parseToken.current++ // invalidate any in-flight parse
    setFileName(bundle.fileName)
    setFileSize(bundle.fileSize)
    setModel(bundle.model)
    setWidgetNames(bundle.widgetNames)
    setRows(bundle.rows)
    setPerfLogEvents(bundle.perfLogEvents)
    setError('')
    setStatus('ready')
    return true
  }, [])

  const removeRecentHar = useCallback((id) => {
    const cache = cacheRef.current
    const nextBundles = { ...cache.bundlesById }
    delete nextBundles[id]
    const nextRecent = cache.recentHars.filter((m) => m.id !== id)
    cacheRef.current = { recentHars: nextRecent, bundlesById: nextBundles }
    setRecentHars(nextRecent)
    saveHarCache(cacheRef.current)
  }, [])

  const clearHar = useCallback(() => {
    parseToken.current++
    setStatus('idle')
    setError('')
    setFileName('')
    setFileSize(0)
    setModel(null)
    setRows([])
    setWidgetNames({})
    setPerfLogEvents([])
  }, [])

  const value = useMemo(
    () => ({
      status,
      error,
      isParsing: status === 'parsing',
      hasHar: status === 'ready',
      fileName,
      fileSize,
      model,
      rows,
      widgetNames,
      perfLogEvents,
      recentHars,
      setHarData,
      selectRecentHar,
      removeRecentHar,
      clearHar,
    }),
    [status, error, fileName, fileSize, model, rows, widgetNames, perfLogEvents, recentHars, setHarData, selectRecentHar, removeRecentHar, clearHar],
  )

  return <HarDataContext.Provider value={value}>{children}</HarDataContext.Provider>
}
