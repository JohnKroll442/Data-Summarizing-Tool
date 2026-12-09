// Smoke-test the real parser pipeline against the actual 150 MB HAR.
// Imports the app's pure lib directly (no React) and runs buildModel/buildRows.
import { readFileSync } from 'node:fs'
import { buildModel, buildRows } from '../../src/lib/har/parseHar.js'
import { extractWidgetNames } from '../../src/lib/har/harWidgetNames.js'
import { parsePerfLog, mergePerfLogEvents } from '../../src/lib/har/harPerfLog.js'

const har = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const model = buildModel(har, { fileName: 'sample.har', fileSize: 0 })
const names = model.contentLib.reduce((a, e) => Object.assign(a, extractWidgetNames(e.res)), {})
const rows = buildRows(model, names)
const events = mergePerfLogEvents(model.perfLog.map((e) => parsePerfLog(e.res)))

console.log('model.mds:', model.mds.length, 'perfLog:', model.perfLog.length, 'contentLib:', model.contentLib.length)
console.log('widget names resolved:', Object.keys(names).length)
console.log('top-level rows:', rows.length)

const byType = {}
let cacheHit = 0, cacheMiss = 0, cacheNull = 0, totalChildren = 0
for (const r of rows) {
  byType[r.type] = (byType[r.type] || 0) + 1
  if (r.cacheHit === true) cacheHit++
  else if (r.cacheHit === false) cacheMiss++
  else cacheNull++
  if (r.children) {
    totalChildren += r.children.length
    for (const c of r.children) {
      if (c.cacheHit === true) cacheHit++
      else if (c.cacheHit === false) cacheMiss++
      else cacheNull++
    }
  }
}
console.log('rows by type:', byType)
console.log('batch children total:', totalChildren)
console.log('cache (rows+children): Hit', cacheHit, 'Miss', cacheMiss, 'unknown', cacheNull)
console.log('perfLog events:', events.length, '| widgets in first event:', events[0]?.widgets.length)

console.log('\nsample batch parent + 3 children:')
const parent = rows.find((r) => r.isBatchParent && r.children.length)
if (parent) {
  console.log(`  PARENT ${parent.instanceId} e2e=${Math.round(parent.e2eMs)}ms children=${parent.children.length}`)
  parent.children.slice(0, 3).forEach((c) =>
    console.log(`   child inst=${c.instanceId.slice(0, 12)} widget="${c.widget}" obj="${String(c.objectId).slice(0, 30)}" cache=${c.cacheHit} e2e=${c.e2eMs == null ? '—' : Math.round(c.e2eMs)}ms backend=${c.backendMs == null ? '—' : Math.round(c.backendMs)}ms`),
  )
}
console.log('\nsample plain rows:')
rows.filter((r) => r.type === 'Analytics' && !r.isBatchParent).slice(0, 3).forEach((r) =>
  console.log(`  ${r.subType} widget="${r.widget}" cache=${r.cacheHit} e2e=${Math.round(r.e2eMs)}ms backend=${r.backendMs == null ? '—' : Math.round(r.backendMs)}ms mem=${r.memoryBytes ?? '—'} msgs=${r.messages.length}`),
)
console.log('\nsample action events:')
events.slice(0, 5).forEach((ev) => console.log(`  "${ev.userAction} · ${ev.userActionDetails}" dur=${Math.round(ev.durationMs)}ms widgets=${ev.widgets.length}`))
