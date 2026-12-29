import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../packages/db/src");

// A digest tells whoever holds an address that its person met it. No answer
// of the API, export or list of an agent's work reads one.
const READERS: Record<string, string> = {
  "sessions/web-addresses.ts": "keeps them, and asks of one address at a time",
  "sessions/cleanup-purge.ts": "deletes them with the session",
  "sessions/cleanup-tables.ts": "names the table",
  "sessions/session-state.ts": "names the table",
};

test("[보안] what an assistant's session met on the web is read in these places alone", async () => {
  const found: string[] = [];
  for await (const file of new Glob("**/*.ts").scan(ROOT)) {
    if (/\.test\.ts$|^testing\/|schema-web-reads|^migration/.test(file)) {
      continue;
    }
    const text = await Bun.file(join(ROOT, file)).text();
    if (/(\b|_)web_addresses\b|\b(w|writtenW)ebAddresses\b/.test(text)) {
      found.push(file);
    }
  }
  expect(found.sort()).toEqual(Object.keys(READERS).sort());
});
