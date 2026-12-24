import type { ReactNode } from 'react'

export interface DataTableColumn {
  id: string
  header: ReactNode
}

export interface DataTableRow {
  id: string
  cells: readonly ReactNode[]
}

export interface DataTableProps {
  caption: string
  columns: readonly DataTableColumn[]
  rows: readonly DataTableRow[]
  empty?: ReactNode
}

export function DataTable({ caption, columns, rows, empty }: DataTableProps) {
  return (
    <div className='pair-dashboard-table-scroll'>
      <table className='pair-dashboard-table'>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map(column => (
              <th key={column.id} scope='col'>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.id} tabIndex={0}>
              {columns.map((column, index) => (
                <td key={column.id}>{row.cells[index]}</td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && empty != null && (
            <tr>
              <td className='pair-dashboard-table-empty' colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
