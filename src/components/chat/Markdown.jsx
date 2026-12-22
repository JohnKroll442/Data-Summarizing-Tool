/**
 * Markdown — the shared markdown/table renderer for AI chat answers.
 *
 * Extracted from AgentChatPanel so the CSV assistant and the HAR/Network
 * assistant render identical markdown, tables, lists, and inline formatting.
 *
 * Chart directives (```chart fences) are decoupled: pass an optional
 * `renderChart(raw) => ReactNode` to handle them (the CSV panel wires this to
 * ChartBlock). When omitted, a chart fence degrades to a plain code block, so
 * consumers without a chart data context (e.g. the HAR panel) need no extra
 * setup.
 */

export function MarkdownResponse({ text, renderChart }) {
  if (!text) return null
  const lines = text.split('\n'); const blocks = []; let tableLines = []; let inCode = false; let codeLines = []; let fenceTag = ''
  const flushTable = () => { if (tableLines.length) { blocks.push({ type: 'table', lines: [...tableLines] }); tableLines = [] } }
  const flushCode = () => {
    if (fenceTag === 'chart') blocks.push({ type: 'chart', raw: codeLines.join('\n') })
    else if (codeLines.length) blocks.push({ type: 'code', lines: [...codeLines] })
    codeLines = []; inCode = false; fenceTag = ''
  }
  for (const line of lines) {
    if (line.startsWith('```')) { if (inCode) { flushCode(); continue } flushTable(); inCode = true; fenceTag = line.slice(3).trim().toLowerCase(); continue }
    if (inCode) { codeLines.push(line); continue }
    if (line.trim().startsWith('|')) { tableLines.push(line); continue }
    flushTable()
    if      (line.startsWith('### ')) blocks.push({ type: 'h3', text: line.slice(4) })
    else if (line.startsWith('## '))  blocks.push({ type: 'h2', text: line.slice(3) })
    else if (line.startsWith('# '))   blocks.push({ type: 'h1', text: line.slice(2) })
    else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) blocks.push({ type: 'hr' })
    else if (line.startsWith('> '))   blocks.push({ type: 'quote', text: line.slice(2) })
    else if (/^\s*\d+\.\s+/.test(line)) blocks.push({ type: 'oli', text: line.replace(/^\s*\d+\.\s+/, '') })
    else if (line.startsWith('- ') || line.startsWith('* ')) blocks.push({ type: 'uli', text: line.slice(2) })
    else if (line.trim() === '')      blocks.push({ type: 'br' })
    else                              blocks.push({ type: 'p',  text: line })
  }
  flushTable(); if (inCode) flushCode()

  // Group consecutive list / quote lines into their wrapping element: a bare
  // <li> outside a <ul>/<ol> is invalid HTML, and ordered lists, blockquotes
  // and horizontal rules render correctly.
  const out = []
  for (let i = 0; i < blocks.length; ) {
    const b = blocks[i]
    if (b.type === 'uli' || b.type === 'oli' || b.type === 'quote') {
      const kind = b.type
      const items = []
      while (i < blocks.length && blocks[i].type === kind) { items.push(blocks[i]); i++ }
      out.push({ type: kind === 'uli' ? 'ul' : kind === 'oli' ? 'ol' : 'quote', items })
    } else {
      out.push(b); i++
    }
  }

  return (
    <div className="ai-chat-markdown">
      {out.map((b, i) => {
        if (b.type === 'h1')    return <h1 key={i}>{ri(b.text)}</h1>
        if (b.type === 'h2')    return <h2 key={i}>{ri(b.text)}</h2>
        if (b.type === 'h3')    return <h3 key={i}>{ri(b.text)}</h3>
        if (b.type === 'hr')    return <hr key={i} />
        if (b.type === 'br')    return <br key={i} />
        if (b.type === 'code')  return <pre key={i} className="ai-chat-code"><code>{b.lines.join('\n')}</code></pre>
        if (b.type === 'chart') return renderChart ? <div key={i}>{renderChart(b.raw)}</div> : <pre key={i} className="ai-chat-code"><code>{b.raw}</code></pre>
        if (b.type === 'table') return <MdTable key={i} lines={b.lines} />
        if (b.type === 'ul')    return <ul key={i} className="ai-chat-md-list">{b.items.map((it, j) => <li key={j}>{ri(it.text)}</li>)}</ul>
        if (b.type === 'ol')    return <ol key={i} className="ai-chat-md-list">{b.items.map((it, j) => <li key={j}>{ri(it.text)}</li>)}</ol>
        if (b.type === 'quote') return <blockquote key={i} className="ai-chat-md-quote">{b.items.map((it, j) => <p key={j}>{ri(it.text)}</p>)}</blockquote>
        return <p key={i}>{ri(b.text)}</p>
      })}
    </div>
  )
}

/** Render inline **bold** and `code` spans within a line of text. */
export function ri(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((p, i) => {
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>
    if (p.startsWith('`')  && p.endsWith('`'))  return <code   key={i}>{p.slice(1, -1)}</code>
    return p
  })
}

export function MdTable({ lines }) {
  const rows = lines.filter((l) => !l.match(/^\s*\|[-:| ]+\|\s*$/)).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()))
  if (!rows.length) return null
  const [head, ...body] = rows
  const cols = head.length
  // Normalise ragged rows to the header column count — pad short rows, drop
  // overflow — so an uneven agent-emitted row can't collapse or spill the grid.
  const fit = (row) => {
    const r = row.slice(0, cols)
    while (r.length < cols) r.push('')
    return r
  }
  return (
    <div className="ai-chat-table-wrap">
      <table className="ai-chat-md-table">
        <thead><tr>{head.map((c, i) => <th key={i}>{ri(c)}</th>)}</tr></thead>
        <tbody>{body.map((row, ri_) => <tr key={ri_}>{fit(row).map((c, ci) => <td key={ci}>{ri(c)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}
