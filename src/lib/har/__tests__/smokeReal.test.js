import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { buildModel, buildRows } from '../parseHar'
import { extractWidgetNames } from '../harWidgetNames'
import { parsePerfLog, mergePerfLogEvents } from '../harPerfLog'

/**
 * Optional smoke test against a REAL SAC capture. Skipped unless HAR_FILE points
 * at a .har on disk (never committed). Run with:
 *   HAR_FILE="/c/Users/you/Downloads/sample_har_file.har" npx vitest run smokeReal
 */
const harPath = process.env.HAR_FILE
const hasFile = harPath && existsSync(harPath)

describe.skipIf(!hasFile)('real HAR smoke', () => {
  it('parses without throwing and produces sane rows', () => {
    const har = JSON.parse(readFileSync(harPath, 'utf8'))
    const model = buildModel(har, { fileName: 'real.har', fileSize: 0 })
    const names = model.contentLib.reduce((a, e) => Object.assign(a, extractWidgetNames(e.res)), {})
    const rows = buildRows(model, names)
    const events = mergePerfLogEvents(model.perfLog.map((e) => parsePerfLog(e.res)))

    expect(model.mds.length).toBeGreaterThan(0)
    expect(rows.length).toBeGreaterThan(0)

    const byType = {}
    let hit = 0
    let miss = 0
    let children = 0
    for (const r of rows) {
      byType[r.type] = (byType[r.type] || 0) + 1
      const all = [r, ...(r.children || [])]
      for (const x of all) {
        if (x.cacheHit === true) hit++
        else if (x.cacheHit === false) miss++
      }
      children += r.children?.length || 0
    }

    // eslint-disable-next-line no-console
    console.log('[smoke] rows', rows.length, 'byType', byType, 'children', children, 'cacheHit', hit, 'cacheMiss', miss, 'actions', events.length, 'names', Object.keys(names).length)

    // Every batch parent should have resolved child rows.
    for (const p of rows.filter((r) => r.isBatchParent)) {
      expect(Array.isArray(p.children)).toBe(true)
    }
  })
})
