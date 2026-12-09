import './CacheBadge.css'

/**
 * CacheBadge — green "Hit" / red "Miss" pill for a call's result-cache state.
 * `hit` is true (Hit), false (Miss), or null/undefined (unknown → nothing).
 *
 * Styling follows the app's TierBadge recipe (tinted bg + darker text + pill
 * radius) using --sap-success / --sap-danger, per the "keep green/red" ask.
 */
function CacheBadge({ hit }) {
  if (hit == null) return <span className="cache-badge cache-badge--none">—</span>
  return (
    <span className={`cache-badge ${hit ? 'cache-badge--hit' : 'cache-badge--miss'}`}>
      {hit ? 'Hit' : 'Miss'}
    </span>
  )
}

export default CacheBadge
