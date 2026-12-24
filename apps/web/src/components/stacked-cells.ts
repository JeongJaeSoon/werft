// For a stacked Table whose phone row keeps every cell, each on a line of its
// own: the row takes PHONE_ROW, every cell PHONE_LINE, and every cell but the
// first `keepOnPhone`.
export const PHONE_ROW =
  "max-md:flex-wrap max-md:gap-y-1 max-md:px-[var(--werft-space-4)]";
// A phone has no column heading, so a cell with `data-label` names itself.
export const PHONE_LINE =
  "max-md:group-data-[stack]/table:basis-full max-md:group-data-[stack]/table:first:basis-full max-md:group-data-[stack]/table:first:pl-0 max-md:group-data-[stack]/table:last:pr-0 max-md:whitespace-normal max-md:data-[label]:before:mr-1.5 max-md:data-[label]:before:text-muted-foreground max-md:data-[label]:before:content-[attr(data-label)]";
// A cell whose text may take more than one line.
export const WRAPPED_CELL = `${PHONE_LINE} whitespace-normal wrap-anywhere md:py-2`;
