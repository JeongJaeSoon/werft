/**
 * The design's names for a table's parts (DATA-SLOTS.md), put over
 * GridTable's own so the design's measuring tool finds the same parts on both
 * sides. The header row keeps its name: the design does not count it a row.
 */
export const TABLE_SLOT = {
  table: "table",
  head: "table-head",
  row: "table-row",
  cell: "table-cell",
} as const;
