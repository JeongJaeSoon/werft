import type { ReactNode } from "react";

/**
 * A line of calls of unknown price whose count never parts from what follows
 * it ("2件", "2 at unknown price"), a leading "+" included.
 */
export function keepWithCount(line: string, count: string): ReactNode {
  const found = line.indexOf(count);
  if (found < 0) return line;
  const at = line.slice(0, found).trim() === "+" ? 0 : found;
  return (
    <>
      {line.slice(0, at)}
      <span className="whitespace-nowrap">{line.slice(at)}</span>
    </>
  );
}
