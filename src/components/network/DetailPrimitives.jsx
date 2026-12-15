/**
 * DetailPrimitives — the small presentational building blocks shared across the
 * Network details pane: a titled Section and a label/value Row. Extracted from
 * NetworkDetailsPane so the Response sub-tabs (ResponsePanel) render with the
 * same look. Styling lives in NetworkDetailsPane.css (nw-section / nw-kv …),
 * which both consumers import.
 */

export function Section({ title, children }) {
  return (
    <div className="nw-section">
      <div className="nw-section-title">{title}</div>
      <div className="nw-section-body">{children}</div>
    </div>
  )
}

export function Row({ label, value }) {
  return (
    <div className="nw-kv">
      <span className="nw-kv-label">{label}</span>
      <span className="nw-kv-value">{value}</span>
    </div>
  )
}
