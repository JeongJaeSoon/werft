import { Skeleton, TableCell, TableRow } from "@werft-ai/ui";
import type { ReactNode } from "react";

const LOADING_ROWS = ["a", "b", "c"] as const;

/** A table's rows: placeholders while they are read, or its words with none. */
export function Rows<T>({
  items,
  columns,
  empty,
  children,
}: {
  readonly items: readonly T[] | undefined;
  readonly columns: number;
  readonly empty: string;
  readonly children: (item: T) => ReactNode;
}): ReactNode {
  if (items === undefined)
    return LOADING_ROWS.map((row) => (
      <TableRow key={row}>
        <TableCell colSpan={columns}>
          <Skeleton decorative width="60%" height="1lh" />
        </TableCell>
      </TableRow>
    ));
  if (items.length === 0)
    return (
      <TableRow>
        <TableCell colSpan={columns} className="text-muted-foreground">
          {empty}
        </TableCell>
      </TableRow>
    );
  return items.map(children);
}

export function Value({
  loading,
  width = "3rem",
  children,
}: {
  readonly loading: boolean;
  readonly width?: string;
  readonly children: ReactNode;
}): ReactNode {
  return loading ? (
    <Skeleton
      inline
      decorative
      width={width}
      height="1lh"
      className="justify-center"
    />
  ) : (
    children
  );
}

export function Box({
  height,
  chart = false,
}: {
  readonly height: string;
  readonly chart?: boolean;
}): ReactNode {
  return (
    <Skeleton
      decorative
      shape={chart ? "block" : "text"}
      height={height}
      className="justify-center"
    />
  );
}
