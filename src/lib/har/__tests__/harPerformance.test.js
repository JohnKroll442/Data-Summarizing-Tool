import { describe, it, expect } from 'vitest'
import { extractGridCells, extractCellSizes } from '../harPerformance'

/**
 * Real INA GetResponse grid shape (abridged from a live HAR):
 *   - Axes[] carries each dimension plus one Tuple PER DIMENSION; a tuple's
 *     MemberIndexes.Values (length = TupleCount) indexes into that dimension's
 *     Attributes[].Values to yield the per-row / per-column member label.
 *   - CellArraySizes is a [rowCount, colCount] NUMBER tuple (often [0,0])
 *   - Cells is an OBJECT of parallel arrays; values under Cells.*.Values.Values,
 *     flat and row-major.
 */
function axis(type, tupleCount) {
  return { Name: type === 'Rows' ? 'ROWS' : 'COLUMNS', Type: type, TupleCount: tupleCount }
}

function grid({ rowTuples = 0, colTuples = 0, cellSizes, formatted, raw, messages = [] } = {}) {
  const g = {
    Axes: [axis('Rows', rowTuples), axis('Columns', colTuples)],
    CellArraySizes: cellSizes ?? [0, 0],
    Messages: messages,
  }
  if (formatted !== undefined || raw !== undefined) {
    g.Cells = {
      Values: { Encoding: 'None', Values: raw ?? [] },
      ValuesFormatted: { Encoding: 'None', Values: formatted ?? [] },
    }
  }
  return g
}

/** A dimension with a single Text attribute whose Values are member labels. */
function dim(name, labels, presentation = 'Text') {
  return {
    Name: name,
    Description: name,
    Attributes: [{ Name: `[${name}].label`, PresentationType: presentation, Values: labels }],
  }
}

/** One tuple per dimension: MemberIndexes index into that dim's attribute Values. */
function tuple(memberIndexes) {
  return { MemberIndexes: { Encoding: 'None', Values: memberIndexes } }
}

describe('extractGridCells', () => {
  it('returns [] when the response has no Grids', () => {
    expect(extractGridCells({})).toEqual([])
    expect(extractGridCells(null)).toEqual([])
    expect(extractGridCells({ Grids: 'nope' })).toEqual([])
  })

  it('reads rows/cols from Axes TupleCount when CellArraySizes is a [0,0] number tuple', () => {
    // Real empty-result shape: one row tuple, zero column tuples, no inline values.
    const node = { Grids: [grid({ rowTuples: 1, colTuples: 0 })] }
    expect(extractGridCells(node)).toMatchObject([{ rows: 1, columns: 0, cells: null }])
  })

  it('uses the CellArraySizes number tuple when axes are absent', () => {
    const node = { Grids: [{ CellArraySizes: [48, 5], Messages: [] }] }
    expect(extractGridCells(node)).toMatchObject([{ rows: 48, columns: 5, cells: null }])
  })

  it('falls back to ResultSet counts when neither axes nor CellArraySizes give a size', () => {
    const node = {
      Grids: [{ Messages: [] }],
      PerformanceAnalysis: { ResultSet: { NumberOfRows: 12, NumberOfColumns: 3 } },
    }
    expect(extractGridCells(node)).toMatchObject([{ rows: 12, columns: 3, cells: null }])
  })

  it('returns one entry per grid for a multi-grid response', () => {
    const node = {
      Grids: [
        grid({ rowTuples: 10, colTuples: 2, cellSizes: [10, 2] }),
        grid({ rowTuples: 3, colTuples: 4, cellSizes: [3, 4] }),
      ],
    }
    const result = extractGridCells(node)
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ rows: 10, columns: 2, cells: null })
    expect(result[1]).toMatchObject({ rows: 3, columns: 4, cells: null })
  })

  it('chunks Cells.ValuesFormatted.Values row-major into columns-wide rows', () => {
    const node = {
      Grids: [
        grid({
          rowTuples: 2,
          colTuples: 2,
          cellSizes: [2, 2],
          formatted: ['Revenue', '1,200', 'Cost', '800'],
        }),
      ],
    }
    expect(extractGridCells(node)).toMatchObject([
      { rows: 2, columns: 2, cells: [['Revenue', '1,200'], ['Cost', '800']] },
    ])
  })

  it('returns cells:null when there are values but no known column count to chunk by', () => {
    const node = { Grids: [grid({ rowTuples: 0, colTuples: 0, formatted: ['A', 'B', 'C'] })] }
    expect(extractGridCells(node)).toMatchObject([{ rows: 0, columns: 0, cells: null }])
  })

  it('leaves rowHeaders/colHeaders null when axes carry no dimensions/tuples', () => {
    const node = { Grids: [grid({ rowTuples: 2, colTuples: 2, cellSizes: [2, 2], formatted: ['a', 'b', 'c', 'd'] })] }
    const [g] = extractGridCells(node)
    expect(g.rowHeaders).toBeNull()
    expect(g.colHeaders).toBeNull()
  })
})

describe('extractGridCells — raw value rounding', () => {
  it('rounds the raw fallback to a clean formatted number when ValuesFormatted is empty', () => {
    const node = {
      Grids: [
        grid({ rowTuples: 1, colTuples: 2, cellSizes: [1, 2], formatted: [], raw: [667911245.1075988, 800] }),
      ],
    }
    const [g] = extractGridCells(node)
    // No long decimal tail; thousands separators; small integer stays clean.
    expect(g.cells).toEqual([['667,911,245.11', '800']])
  })
})

describe('extractGridCells — pivot headers (real axis shape)', () => {
  // 4 rows = 2 measures × 2 products; 3 columns = Jan/Feb/Mar.
  function pivotNode() {
    const rows = {
      ...axis('Rows', 4),
      Dimensions: [dim('Measures', ['Scenario', 'Benchmark']), dim('PRODUCT', ['Toxins', 'Fillers'], 'HierarchyText')],
      // dim 0 (Measures): Scenario,Scenario,Benchmark,Benchmark ; dim 1 (Product): Toxins,Fillers,Toxins,Fillers
      Tuples: [tuple([0, 0, 1, 1]), tuple([0, 1, 0, 1])],
    }
    const cols = {
      ...axis('Columns', 3),
      Dimensions: [dim('TIME', ['Jan', 'Feb', 'Mar'])],
      Tuples: [tuple([0, 1, 2])],
    }
    return {
      Grids: [
        {
          Axes: [rows, cols],
          CellArraySizes: [4, 3],
          Cells: {
            Values: { Values: [] },
            ValuesFormatted: { Values: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] },
          },
        },
      ],
    }
  }

  it('builds per-dimension row headers from one-tuple-per-dimension MemberIndexes', () => {
    const [g] = extractGridCells(pivotNode())
    expect(g.rowHeaders).toEqual({
      dims: ['Measures', 'PRODUCT'],
      labels: [
        ['Scenario', 'Toxins'],
        ['Scenario', 'Fillers'],
        ['Benchmark', 'Toxins'],
        ['Benchmark', 'Fillers'],
      ],
    })
  })

  it('builds column headers from the column axis', () => {
    const [g] = extractGridCells(pivotNode())
    expect(g.colHeaders).toEqual({
      dims: ['TIME'],
      labels: [['Jan'], ['Feb'], ['Mar']],
    })
  })

  it('aligns the cell matrix with the reconstructed headers', () => {
    const [g] = extractGridCells(pivotNode())
    expect(g.rows).toBe(4)
    expect(g.columns).toBe(3)
    expect(g.cells).toEqual([
      ['1', '2', '3'],
      ['4', '5', '6'],
      ['7', '8', '9'],
      ['10', '11', '12'],
    ])
  })
})

describe('extractCellSizes', () => {
  it('returns real rows/cols per grid from the real INA shape', () => {
    const node = {
      Grids: [
        grid({ rowTuples: 48, colTuples: 5, cellSizes: [0, 0] }),
        grid({ rowTuples: 1, colTuples: 0, cellSizes: [0, 0] }),
      ],
    }
    expect(extractCellSizes(node)).toEqual([
      { rows: 48, columns: 5 },
      { rows: 1, columns: 0 },
    ])
  })

  it('returns [] when there are no Grids', () => {
    expect(extractCellSizes({})).toEqual([])
    expect(extractCellSizes(null)).toEqual([])
  })
})
