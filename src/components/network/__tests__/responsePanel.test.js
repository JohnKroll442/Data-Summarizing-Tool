import { describe, it, expect } from 'vitest'
import { messageSeverity, gridRenderMode } from '../responseHelpers'

describe('messageSeverity', () => {
  it('returns none for empty / non-array input', () => {
    expect(messageSeverity([])).toBe('none')
    expect(messageSeverity(null)).toBe('none')
    expect(messageSeverity(undefined)).toBe('none')
  })

  it('returns none when all messages are informational', () => {
    expect(messageSeverity([{ type: 'Info', text: 'ok' }, { type: 'I', text: 'ok' }])).toBe('none')
  })

  it('returns error when any message type reads as an error', () => {
    expect(messageSeverity([{ type: 'Info' }, { type: 'Error', text: 'boom' }])).toBe('error')
    expect(messageSeverity([{ type: 'E' }])).toBe('error')
  })

  it('returns error when any message type reads as a warning', () => {
    expect(messageSeverity([{ type: 'Warning', text: 'careful' }])).toBe('error')
    expect(messageSeverity([{ type: 'W' }])).toBe('error')
  })

  it('is case-insensitive on the type string', () => {
    expect(messageSeverity([{ type: 'ERROR' }])).toBe('error')
    expect(messageSeverity([{ type: 'warn' }])).toBe('error')
  })
})

describe('gridRenderMode', () => {
  it('returns table when the grid has a non-empty cell matrix', () => {
    expect(gridRenderMode({ rows: 1, columns: 1, cells: [['A']] })).toBe('table')
  })

  it('returns summary when cells is null', () => {
    expect(gridRenderMode({ rows: 48, columns: 5, cells: null })).toBe('summary')
  })

  it('returns summary when cells is an empty array', () => {
    expect(gridRenderMode({ rows: 0, columns: 0, cells: [] })).toBe('summary')
  })

  it('returns summary for a missing / undefined grid', () => {
    expect(gridRenderMode(undefined)).toBe('summary')
    expect(gridRenderMode(null)).toBe('summary')
  })
})
