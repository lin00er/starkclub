import { utils, writeFile } from 'xlsx'

export function exportTables(name, tables) {
  const workbook = utils.book_new()
  for (const [label, rows] of Object.entries(tables)) {
    utils.book_append_sheet(workbook, utils.json_to_sheet(rows), label)
  }
  writeFile(workbook, name + '.xlsx')
}
