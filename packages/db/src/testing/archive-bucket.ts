// Test fixtures only: the bucket archived rows are moved to.
import type { ArchiveObjectStore } from "../sessions/archive-objects.ts";

type StoredObject = {
  body: Uint8Array;
  version: string;
  held: boolean;
};

/** A versioned, create-only bucket; `fail` makes the named step throw. */
export function memoryBucket() {
  const objects = new Map<string, StoredObject[]>();
  const bucket = {
    objects,
    fail: undefined as
      | undefined
      | "put"
      | "duplicate"
      | "unversioned"
      | "hold"
      | "get",
    tamper: false,
    async putImmutable(key: string, body: Uint8Array) {
      if (bucket.fail === "put") throw new Error("put refused");
      if (bucket.fail === "duplicate") return { outcome: "duplicate" as const };
      if (objects.has(key)) return { outcome: "conflict" as const };
      const version = crypto.randomUUID();
      objects.set(key, [{ body: body.slice(), version, held: false }]);
      if (bucket.fail === "unversioned") return { outcome: "created" as const };
      return { outcome: "created" as const, version };
    },
    async hold(key: string, version: string) {
      if (bucket.fail === "hold") throw new Error("hold refused");
      const found = objects.get(key)?.find((o) => o.version === version);
      if (!found) throw new Error("no such version");
      found.held = true;
    },
    async get(key: string, version?: string) {
      if (bucket.fail === "get") throw new Error("get refused");
      const found = objects
        .get(key)
        ?.find((o) => version === undefined || o.version === version);
      if (!found) return undefined;
      if (bucket.tamper) {
        // Not slice: a Buffer's shares its memory, and the next read would
        // change it back.
        const changed = Uint8Array.from(found.body);
        changed.set([(changed.at(-1) ?? 0) ^ 1], changed.length - 1);
        return changed;
      }
      return found.body;
    },
  };
  return bucket satisfies ArchiveObjectStore;
}
