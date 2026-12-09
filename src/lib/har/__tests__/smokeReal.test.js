import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { buildModel, buildRows } from '../parseHar'
import { extractWidgetNames } from '../harWidgetNames'
import { parsePerfLog, mergePerfLogEvents } from '../harPerfLog'
import { selectXhrEntries, classify } from '../harClassify'

const harPath = process.env.HAR_FILE
const hasFile = harPath && existsSync(harPath)
const out = (s) => process.stdout.write(s + '\n')

describe.skipIf(!hasFile)('real HAR smoke', () => {
  it('parses without throwing and produces sane rows', () => {
    const har = JSON.parse(readFileSync(harPath, 'utf8'))

    // Raw classification over selected XHR entries, before row-building.
    const xhr = selectXhrEntries(har.log.entries)
    const kinds = {}
    for (const e of xhr) {
      const c = classify(JSON.parse(e.request.postData.text))
      const k = c.isBatchParent ? 'BatchParent' : c.isDataInput ? 'DataInput' : c.type
      kinds[k] = (kinds[k] || 0) + 1
    }
    out(`[smoke] selected XHR InA entries: ${xhr.length}`)
    out(`[smoke] classify kinds: ${JSON.stringify(kinds)}`)

    const model = buildModel(har, { fileName: 'real.har', fileSize: 0 })
    const names = model.contentLib.reduce((a, e) => Object.assign(a, extractWidgetNames(e.res)), {})
    const rows = buildRows(model, names)
    const events = mergePerfLogEvents(model.perfLog.map((e) => parsePerfLog(e.res)))

    let childCount = 0
    for (const r of rows) childCount += r.children?.length || 0
    out(`[smoke] top-level rows: ${rows.length} | batch children: ${childCount} | total visible if expanded: ${rows.length + childCount}`)
    out(`[smoke] widget names: ${Object.keys(names).length} | perfLog events: ${events.length}`)

    out('[smoke] --- top-level rows ---')
    rows.forEach((r, i) => {
      out(`  [${i}] type=${r.type}${r.subType ? '/' + r.subType : ''}${r.isBatchParent ? ' (PARENT)' : ''} inst="${String(r.instanceId).slice(0, 14)}" widget="${r.widget}" obj="${String(r.objectId).slice(0, 24)}" cache=${r.cacheHit} e2e=${r.e2eMs == null ? '-' : Math.round(r.e2eMs)} kids=${r.children?.length ?? 0}`)
      if (r.children) {
        r.children.forEach((c) => out(`      - child inst="${String(c.instanceId).slice(0, 14)}" widget="${c.widget}" obj="${String(c.objectId).slice(0, 24)}" cache=${c.cacheHit} e2e=${c.e2eMs == null ? '-' : Math.round(c.e2eMs)}`))
      }
    })

    expect(rows.length).toBeGreaterThan(0)
  })
})
