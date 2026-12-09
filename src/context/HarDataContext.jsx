import { createContext, useCallback, useMemo, useRef, useState } from 'react'
import { readHarFile, buildModel, buildRows } from '../lib/har/parseHar'
import { extractWidgetNames } from '../lib/har/harWidgetNames'
import { parsePerfLog, mergePerfLogEvents } from '../lib/har/harPerfLog'

/**
 * HarDataContext — holds the parsed SAC HAR for the Network tab.
 *
 * Separate from CsvDataContext on purpose: the HAR is large and session-scoped,
 * and the Network tab is usable independently of the CSV views. State is
 * IN-MEMORY only (no IndexedDB persistence) — the raw HAR (~1 GB object graph)
 * is discarded right after we build the slim model, so only the ~MB-scale
 * derived rows/model survive.
 */
export const HarDataContext = createContext(null)

export function HarDataProvider({ children }) {
  const [status, setStatus] = useState('idle') // idle | parsing | ready | error
  const [error, setError] = useState('')
  const [fileName, setFileName] = useState('')
  const [fileSize, setFileSize] = useState(0)
  const [model, setModel] = useState(null)
  const [rows, setRows] = useState([])
  const [widgetNames, setWidgetNames] = useState({})
  const [perfLogEvents, setPerfLogEvents] = useState([])
  // Guards against a stale parse (user picks a second file mid-parse) landing late.
  const parseToken = useRef(0)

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
    } catch (err) {
      if (token !== parseToken.current) return
      setError(err?.message || 'Failed to parse HAR file.')
      setStatus('error')
    }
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
      setHarData,
      clearHar,
    }),
    [status, error, fileName, fileSize, model, rows, widgetNames, perfLogEvents, setHarData, clearHar],
  )

  return <HarDataContext.Provider value={value}>{children}</HarDataContext.Provider>
}
