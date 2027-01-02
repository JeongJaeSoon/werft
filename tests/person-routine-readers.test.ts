import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../packages/db/src");

// A person's routines carry their own words. Whatever lists or counts an
// agent's work for somebody else does not read them.
const READERS: Record<string, string> = {
  "routines/person-routine-store.ts": "by the person's own id, or to run them",
  "routines/person-routine-names.ts": "by the person's own id",
  "routines/deleted-agent-routines.ts": "ends them; reads no words",
  "access-control/person-columns.ts": "names the column; reads none",
  "surface/mcp-connection-impact.ts":
    "counts them, so an owner knows what ending a connection stops; reads no words",
};

test("[보안] a person's routines are read in these places alone", async () => {
  const found: string[] = [];
  for await (const file of new Glob("**/*.ts").scan(ROOT)) {
    if (/\.test\.ts$|^testing\/|schema-person-routines|^migration/.test(file)) {
      continue;
    }
    const text = await Bun.file(join(ROOT, file)).text();
    if (/\bperson_routines\b|\bpersonRoutines\b/.test(text)) found.push(file);
  }
  expect(found.sort()).toEqual(Object.keys(READERS).sort());
});
