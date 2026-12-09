/**
 * SAC emits timestamps as "YYYY-MM-DD HH:mm:ss.SSSSSSS" in LOCAL time (no zone
 * suffix), with up to 7 fractional digits. The browser's Date can't parse that
 * form directly, so we split it and build a local Date.
 */

/** Parse a SAC perf-log timestamp to epoch ms (local time). Returns NaN if unparseable. */
export function parseSapTstamp(value) {
  if (typeof value !== 'string') return NaN
  // "2026-12-01 14:41:55.4240000" or with a 'T' and/or 'Z'
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?Z?$/)
  if (!m) {
    const d = Date.parse(value)
    return Number.isNaN(d) ? NaN : d
  }
  const [, y, mo, d, h, mi, s, frac] = m
  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0
  const isUtc = /Z$/.test(value.trim())
  if (isUtc) return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, ms)
  return new Date(+y, +mo - 1, +d, +h, +mi, +s, ms).getTime()
}

/** Display form of a SAC timestamp: drop the date, keep HH:mm:ss.SSS. */
export function perfClockTime(value) {
  if (typeof value !== 'string') return '—'
  const m = value.trim().match(/(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/)
  if (!m) return value
  const [, h, mi, s, frac] = m
  const ms = frac ? frac.slice(0, 3).padEnd(3, '0') : '000'
  return `${h}:${mi}:${s}.${ms}`
}
