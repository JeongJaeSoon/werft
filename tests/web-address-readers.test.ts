import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "../packages/db/src");

// A digest tells whoever holds an address that its person met it. No answer
// of the API, export or list of an agent's work reads one.
const READERS: Record<string, string> = {
  "sessions/web-addresses.ts": "keeps them, and asks of one address at a time",
  "sessions/web-address-key.ts": "asks whether there are any",
  "sessions/cleanup-purge.ts": "deletes them with the session",
  "sessions/cleanup-tables.ts": "names the table",
  "sessions/session-state.ts": "names the table",
  "access-control/person-columns.ts": "names the column; reads none",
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

// Each keeps or reads digests for the assistant, and throws there without the
// box that opens their key.
const KEYED =
  /\bcreatePostgres(?:SessionUnitOfWork|PendingRequests|WorkspaceMcpEgressStore|AssistantWebAddresses|WebReadStore|SentFiles|WebTaskDrafts|ConversationReadToolStore|AssistantStore)\(\s*[\w.]+,?\s*\)/g;
const WITHOUT_KEY: Record<string, string> = {
  "slack/channel-introductions.ts": "reads a channel's posts",
  "wiring/channel-reading.ts": "asks what a turn may read, twice",
  "wiring/scheduled-work.ts": "finds the assistant",
  "wiring/sent-files.ts": "posts files already checked",
  "wiring/slack-home.ts": "lists requests, and answers none",
};

test("[보안] whatever keeps an assistant's addresses is given their key, but for these", async () => {
  const root = join(import.meta.dir, "../apps/control-host/src");
  const found = new Set<string>();
  for await (const file of new Glob("**/*.ts").scan(root)) {
    if (/\.test\.ts$|^testing\//.test(file)) continue;
    const text = await Bun.file(join(root, file)).text();
    if (text.match(KEYED) !== null) found.add(file);
  }
  expect([...found].sort()).toEqual(Object.keys(WITHOUT_KEY).sort());
});
