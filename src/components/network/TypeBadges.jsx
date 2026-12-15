import './TypeBadges.css'

/**
 * TypeBadges — the small pill cluster describing a call's classification
 * (type + optional Data Entry / Master Data / Fact Data sub-type). Shared by
 * the MDS Summary table and the Widgets table.
 */
function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-')
}

function TypeBadges({ row }) {
  const badges = []
  badges.push(row.type)
  if (row.isDataInput) badges.push('Data Entry')
  if (row.subType) badges.push(row.subType)
  return (
    <span className="nw-type">
      {badges.map((b, i) => (
        <span key={i} className={`nw-type-badge nw-type-badge--${slug(b)}`}>
          {b}
        </span>
      ))}
    </span>
  )
}

export default TypeBadges
