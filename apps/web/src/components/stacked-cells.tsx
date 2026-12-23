// For a stacked Table whose phone row keeps every cell, each on a line of its
// own: the row takes PHONE_ROW, every cell PHONE_LINE, and every cell but the
// first `keepOnPhone`.
export const PHONE_ROW = "max-md:flex-wrap max-md:gap-y-1";
export const PHONE_LINE =
  "max-md:group-data-[stack]/table:basis-full max-md:whitespace-normal";

// A phone has no column heading to name a value by.
export function PhoneLabel({ children }: { readonly children: string }) {
  return <span className="text-muted-foreground md:hidden">{children} </span>;
}
