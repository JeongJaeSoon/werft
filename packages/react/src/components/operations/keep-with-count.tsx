import type { ReactNode } from "react";

/**
 * A line of calls of unknown price whose count does not part from what follows
 * it ("2件", "2 at unknown price"), a leading "+" included. An inline block
 * rather than nowrap: it moves down whole, and folds inside only where no line
 * could hold it, instead of being cut off or squeezing the names beside it.
 */
export function keepWithCount(line: string, count: string): ReactNode {
  const found = line.indexOf(count);
  if (found < 0) return line;
  const at = line.slice(0, found).trim() === "+" ? 0 : found;
  return (
    <>
      {line.slice(0, at)}
      <span className="inline-block">{line.slice(at)}</span>
    </>
  );
}
