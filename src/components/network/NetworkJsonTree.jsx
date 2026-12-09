import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import './NetworkJsonTree.css'

/**
 * NetworkJsonTree — collapsible JSON viewer with a Tree/Raw toggle and in-pane
 * highlight-and-jump search. The app ships no JSON viewer, so this is built
 * from scratch (ported in spirit from the extension's in-house tree).
 *
 * Deviation from the DevTools extension: we do NOT hijack Ctrl/Cmd+F (that is
 * the browser's own find in a web app) — search is the in-pane box only.
 */
function NetworkJsonTree({ data, rootLabel = 'root' }) {
  const [raw, setRaw] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const matchRefs = useRef([])
  const containerRef = useRef(null)

  const q = query.trim().toLowerCase()

  // Count matches across the whole structure (deterministic DFS order), and the
  // set of ancestor paths to force-open so every match is visible.
  const { matchCount, openPaths } = useMemo(() => {
    if (!q) return { matchCount: 0, openPaths: null }
    let count = 0
    const open = new Set()
    const walk = (node, path) => {
      if (node !== null && typeof node === 'object') {
        for (const key of Object.keys(node)) {
          const childPath = `${path}.${key}`
          if (key.toLowerCase().includes(q)) {
            count += 1
            addAncestors(open, path)
          }
          walk(node[key], childPath)
        }
      } else {
        const s = String(node)
        if (s.toLowerCase().includes(q)) {
          count += countOccurrences(s.toLowerCase(), q)
          addAncestors(open, path)
        }
      }
    }
    walk(data, rootLabel)
    return { matchCount: count, openPaths: open }
  }, [data, q, rootLabel])

  // Reset active match when the query or data changes.
  useLayoutEffect(() => {
    matchRefs.current = []
    setActive(0)
  }, [q, data])

  // Scroll the active match into view after render.
  useLayoutEffect(() => {
    const el = matchRefs.current[active]
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' })
  }, [active, q, raw, data])

  const step = (delta) => {
    if (!matchCount) return
    setActive((a) => (a + delta + matchCount) % matchCount)
  }

  // A counter object threaded through the render to assign global match indices.
  const counter = { n: 0 }

  return (
    <div className="nw-json" ref={containerRef}>
      <div className="nw-json-toolbar">
        <div className="nw-json-search">
          <input
            type="text"
            placeholder="Search…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              }
            }}
          />
          {q ? <span className="nw-json-count">{matchCount ? `${active + 1} / ${matchCount}` : '0 / 0'}</span> : null}
          <button type="button" onClick={() => step(-1)} disabled={!matchCount} aria-label="Previous match">▲</button>
          <button type="button" onClick={() => step(1)} disabled={!matchCount} aria-label="Next match">▼</button>
        </div>
        <label className="nw-json-rawtoggle">
          <input type="checkbox" checked={raw} onChange={(e) => setRaw(e.target.checked)} /> Raw
        </label>
      </div>

      {raw ? (
        <pre className="nw-json-raw">
          {highlight(JSON.stringify(data, null, 2), q, counter, active, matchRefs)}
        </pre>
      ) : (
        <div className="nw-json-tree">
          <TreeNode
            value={data}
            nodeKey={rootLabel}
            path={rootLabel}
            depth={0}
            q={q}
            openPaths={openPaths}
            counter={counter}
            active={active}
            matchRefs={matchRefs}
          />
        </div>
      )}
    </div>
  )
}

function TreeNode({ value, nodeKey, path, depth, q, openPaths, counter, active, matchRefs }) {
  const isObject = value !== null && typeof value === 'object'
  const forcedOpen = q && openPaths?.has(path)
  const [userOpen, setUserOpen] = useState(depth < 1)
  const open = forcedOpen || userOpen

  if (!isObject) {
    return (
      <div className="nw-json-row" style={{ paddingLeft: depth * 12 }}>
        <span className="nw-json-key">{highlight(String(nodeKey), q, counter, active, matchRefs)}:</span>{' '}
        <span className={`nw-json-val nw-json-val--${typeof value}`}>
          {highlight(formatLeaf(value), q, counter, active, matchRefs)}
        </span>
      </div>
    )
  }

  const keys = Object.keys(value)
  const isArray = Array.isArray(value)
  const summary = isArray ? `[${keys.length}]` : `{${keys.length}}`

  return (
    <div className="nw-json-node">
      <div className="nw-json-row nw-json-row--toggle" style={{ paddingLeft: depth * 12 }} onClick={() => setUserOpen((o) => !o)}>
        <span className="nw-json-caret">{open ? '▾' : '▸'}</span>
        <span className="nw-json-key">{highlight(String(nodeKey), q, counter, active, matchRefs)}</span>
        <span className="nw-json-summary">{summary}</span>
      </div>
      {open
        ? keys.map((k) => (
            <TreeNode
              key={k}
              value={value[k]}
              nodeKey={isArray ? k : k}
              path={`${path}.${k}`}
              depth={depth + 1}
              q={q}
              openPaths={openPaths}
              counter={counter}
              active={active}
              matchRefs={matchRefs}
            />
          ))
        : null}
    </div>
  )
}

/** Wrap case-insensitive matches of `q` in <mark>, assigning global indices. */
function highlight(text, q, counter, active, matchRefs) {
  if (!q) return text
  const lower = text.toLowerCase()
  const parts = []
  let i = 0
  let from = 0
  while (true) {
    const idx = lower.indexOf(q, from)
    if (idx === -1) break
    if (idx > from) parts.push(text.slice(from, idx))
    const myIndex = counter.n++
    const isActive = myIndex === active
    parts.push(
      <mark
        key={`m${myIndex}`}
        className={isActive ? 'nw-json-match nw-json-match--active' : 'nw-json-match'}
        ref={(el) => {
          if (el) matchRefs.current[myIndex] = el
        }}
      >
        {text.slice(idx, idx + q.length)}
      </mark>,
    )
    from = idx + q.length
    i += 1
    if (i > 10000) break
  }
  if (from < text.length) parts.push(text.slice(from))
  return parts
}

function formatLeaf(v) {
  if (typeof v === 'string') return `"${v}"`
  return String(v)
}

function countOccurrences(hay, needle) {
  if (!needle) return 0
  let n = 0
  let from = 0
  while (true) {
    const idx = hay.indexOf(needle, from)
    if (idx === -1) break
    n += 1
    from = idx + needle.length
  }
  return n
}

function addAncestors(set, path) {
  const parts = path.split('.')
  let acc = ''
  for (const p of parts) {
    acc = acc ? `${acc}.${p}` : p
    set.add(acc)
  }
}

export default NetworkJsonTree
