import { useState } from 'react'
import { formatDurationMs } from '../../lib/format'
import './NetworkPerfTree.css'

/**
 * NetworkPerfTree — hierarchical timing from PerformanceData.ExecutionSteps
 * (the PerformanceDataV2 contract). Two views stacked: a flame graph (icicle
 * layout of absolutely-positioned %-width bars) over a collapsible indented
 * tree. Times are SECONDS; scaled to ms for display.
 *
 * Hidden by the parent unless the response actually carries ExecutionSteps.
 */
function NetworkPerfTree({ steps }) {
  const [zoom, setZoom] = useState(null) // index-path of a zoomed subtree
  if (!steps || steps.length === 0) return <div className="nw-empty">No execution steps in this response.</div>

  const roots = zoom ? [nodeAt(steps, zoom)].filter(Boolean) : steps
  const total = roots.reduce((s, n) => s + (n.time || 0), 0) || 1

  const flameRows = []
  let cursor = 0
  for (const root of roots) {
    layoutFlame(root, 0, cursor, cursor + (root.time || 0), total, flameRows)
    cursor += root.time || 0
  }
  const maxDepth = flameRows.reduce((m, r) => Math.max(m, r.depth), 0)

  return (
    <div className="nw-perftree">
      {zoom ? (
        <button type="button" className="nw-perftree-back" onClick={() => setZoom(null)}>← Full tree</button>
      ) : null}
      <div className="nw-flame" style={{ height: (maxDepth + 1) * 20 }}>
        {flameRows.map((r, i) => (
          <div
            key={i}
            className="nw-flame-bar"
            style={{ left: `${r.startPct * 100}%`, width: `${r.widthPct * 100}%`, top: r.depth * 20 }}
            title={`${r.node.description} · ${formatDurationMs((r.node.time || 0) * 1000)}`}
            onClick={() => setZoom(r.path)}
          >
            <span className="nw-flame-label">{r.node.description}</span>
          </div>
        ))}
      </div>
      <div className="nw-perftree-list">
        {roots.map((n, i) => (
          <PerfRow key={i} node={n} depth={0} parentTime={total} />
        ))}
      </div>
    </div>
  )
}

function PerfRow({ node, depth, parentTime }) {
  const [open, setOpen] = useState(depth < 2)
  const hasKids = node.children && node.children.length > 0
  const pct = parentTime ? (node.time || 0) / parentTime : 0
  const hot = pct >= 0.5
  return (
    <div className="nw-perfrow-wrap">
      <div className={`nw-perfrow${hot ? ' nw-perfrow--hot' : ''}`} style={{ paddingLeft: depth * 14 }} onClick={() => hasKids && setOpen((o) => !o)}>
        <span className="nw-perfrow-caret">{hasKids ? (open ? '▾' : '▸') : ''}</span>
        <span className="nw-perfrow-desc">{node.description || '(step)'}</span>
        <span className="nw-perfrow-bar"><span style={{ width: `${pct * 100}%` }} /></span>
        <span className="nw-perfrow-dur">{formatDurationMs((node.time || 0) * 1000)}</span>
        <span className="nw-perfrow-pct">{Math.round(pct * 100)}%</span>
      </div>
      {open && hasKids
        ? node.children.map((c, i) => <PerfRow key={i} node={c} depth={depth + 1} parentTime={node.time || parentTime} />)
        : null}
    </div>
  )
}

function layoutFlame(node, depth, start, end, total, out, path = []) {
  const startPct = start / total
  const widthPct = (end - start) / total
  out.push({ node, depth, startPct, widthPct, path })
  let childStart = start
  const kids = node.children || []
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i]
    const childEnd = childStart + (c.time || 0)
    layoutFlame(c, depth + 1, childStart, childEnd, total, out, [...path, i])
    childStart = childEnd
  }
}

function nodeAt(steps, path) {
  if (!path || path.length === 0) return null
  let node = steps[path[0]]
  for (let i = 1; i < path.length && node; i++) node = node.children?.[path[i]]
  return node
}

export default NetworkPerfTree
