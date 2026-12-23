/** A drizzle-kit snapshot, read only as the tree of values it is. */
export type Snapshot = Record<string, unknown>;

/** What a branch's migrations did to the snapshot of the main they stand on. */
export interface SnapshotChange {
  from: Snapshot;
  to: Snapshot;
}

// The chain between snapshots, and the renames drizzle-kit was told of when
// it generated one: neither says what the schema is.
const NOT_SCHEMA = new Set(["id", "prevId", "_meta"]);

/** Each value `to` holds otherwise than `from`, by its path; null when gone. */
function changedValues({ from, to }: SnapshotChange): Map<string, string> {
  const values = (tree: Snapshot) => {
    const found = new Map<string, string>();
    // Into lists too: drizzle-kit does not write the keys of an index's
    // columns in the same order each time.
    const walk = (value: unknown, path: string) => {
      if (value === null || typeof value !== "object") {
        found.set(path, JSON.stringify(value));
        return;
      }
      found.set(path, "{}");
      for (const [name, inner] of Object.entries(value)) {
        walk(inner, `${path}/${name}`);
      }
    };
    for (const [name, value] of Object.entries(tree)) {
      if (!NOT_SCHEMA.has(name)) walk(value, name);
    }
    return found;
  };
  const [before, after] = [values(from), values(to)];
  return new Map(
    [...new Set([...before.keys(), ...after.keys()])]
      .filter((path) => before.get(path) !== after.get(path))
      .map((path) => [path, after.get(path) ?? "null"]),
  );
}

/**
 * Where a branch changes the schema otherwise on a new main than it did on the
 * old one, a line each. Its SQL was written for the old change: main may have
 * made the same one, or rewritten what this one replaces (a CHECK's list), and
 * a schema changed with no migration shows here too.
 */
export function movedSnapshotChange(
  old: SnapshotChange,
  now: SnapshotChange,
): string[] {
  const [before, after] = [changedValues(old), changedValues(now)];
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .map(
      (path) =>
        `${path}: was ${before.get(path) ?? "unchanged"}, now ${after.get(path) ?? "unchanged"}`,
    );
}
