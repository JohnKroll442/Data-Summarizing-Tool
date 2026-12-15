/**
 * Pure decision helpers for the Response panel, split out from ResponsePanel.jsx
 * so the component file only exports components (keeps fast-refresh happy) and
 * these stay unit-testable in isolation.
 */

/** 'error' when any message type reads as an error/warning, else 'none'. */
export function messageSeverity(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 'none'
  for (const m of messages) {
    const t = String(m.type || '').toLowerCase()
    if (t.includes('error') || t.includes('warn') || t === 'e' || t === 'w') return 'error'
  }
  return 'none'
}

/** 'table' when a grid has renderable cells, else 'summary' (size + dimensions). */
export function gridRenderMode(grid) {
  return grid && Array.isArray(grid.cells) && grid.cells.length > 0 ? 'table' : 'summary'
}
