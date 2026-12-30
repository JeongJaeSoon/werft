// For a stacked Table whose rows, where its columns do not fit, keep every
// cell, each on a line of its own: the row takes PHONE_ROW, every cell
// PHONE_LINE, and every cell but the first `keepOnPhone`.
export const PHONE_ROW =
  "as-rows:flex-wrap as-rows:gap-y-1 as-rows:px-[var(--werft-space-4)]";
// No column heading there, so a cell with `data-label` names itself.
export const PHONE_LINE =
  "as-rows:basis-full as-rows:first:basis-full as-rows:first:pl-0 as-rows:last:pr-0 as-rows:whitespace-normal as-rows:data-[label]:before:mr-1.5 as-rows:data-[label]:before:text-muted-foreground as-rows:data-[label]:before:content-[attr(data-label)]";
// A cell whose text may take more than one line.
export const WRAPPED_CELL = `${PHONE_LINE} whitespace-normal wrap-anywhere py-2`;
