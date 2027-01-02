import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type CheckpointTranscripts,
  parseTranscriptArchiveList,
  type TranscriptEntry,
  transcriptArchiveListNumber,
  transcriptBytes,
  transcriptGenerationDirectory,
  transcriptParts,
} from "@werft-ai/runtime-core";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";
import { ClaudeSessionStore } from "./session-store.ts";
import { parseEntries } from "./transcript-entries.ts";

const MODEL = "claude-sonnet-4-5";
const SESSION = "sessions/long/";
const PREFIX = `${SESSION}transcripts`;
const ARCHIVE = `${SESSION}transcript-archive/`;
const MiB = 1024 * 1024;
const LIMITS = { partBytes: 16 * MiB, totalBytes: 8 * MiB };
const LONG = "x1 y2 z3 ".repeat(40_000);

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

/** One engine run over `store`, turn by turn. */
function engine(options: {
  home: string;
  store: ClaudeSessionStore;
  resume?: string;
}) {
  const url = server?.url ?? "";
  const run = new ClaudeSdkRuntime({ endpoints: [url], models: [MODEL] }).start(
    {
      claudeConfigDir: options.home,
      correlationId: "long-conversation",
      cwd: isolated?.workspace ?? "",
      home: options.home,
      maxTurns: 4,
      model: MODEL,
      profile: {
        kind: "anthropic",
        endpoint: url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: [],
      sessionStore: options.store,
      ...(options.resume === undefined
        ? { mode: "new" as const }
        : { mode: "resume" as const, resume: options.resume }),
    },
    { onPermission: async () => ({ behavior: "deny", message: "no tools" }) },
  );
  let sessionId = options.resume ?? "";
  const frames = run[Symbol.asyncIterator]();
  return {
    sessionId: () => sessionId,
    async turn(message: string) {
      run.send({ message, uuid: crypto.randomUUID() });
      for (;;) {
        const { done, value } = await frames.next();
        if (done) throw new Error(`the engine ended in ${message}`);
        const said = value.envelope.message;
        if (typeof said.session_id === "string") sessionId = said.session_id;
        if (said.type === "result") break;
      }
      const ready = await run.prepareCheckpoint();
      if (ready.status !== "ready") throw new Error(JSON.stringify(ready));
    },
    async close() {
      run.finishInput();
      while (!(await frames.next()).done);
    },
  };
}

function storeAt(
  generation: number,
  objects: MemoryCheckpointObjectStore,
  home: string,
  inherit?: { sessionId: string; transcripts: CheckpointTranscripts },
) {
  return new ClaudeSessionStore({
    archivePrefix: ARCHIVE,
    engineDirectory: join(home, "projects"),
    generation,
    objects,
    prefix: PREFIX,
    transcriptLimits: LIMITS,
    ...(inherit === undefined ? {} : { inherit }),
  });
}

async function linesAt(
  objects: MemoryCheckpointObjectStore,
  keys: readonly string[],
): Promise<string[]> {
  const entries: TranscriptEntry[] = [];
  for (const key of keys) {
    const body = await objects.get(key);
    if (body === undefined) throw new Error(`no object at ${key}`);
    entries.push(...parseEntries(body));
  }
  return entries.map((entry) => JSON.stringify(entry));
}

async function archivedLines(objects: MemoryCheckpointObjectStore) {
  const keys: string[] = [];
  let lists = 0;
  for (const key of await objects.list(ARCHIVE)) {
    if (transcriptArchiveListNumber(key) === undefined) continue;
    lists += 1;
    const body = (await objects.get(key)) as Uint8Array;
    const { transcripts } = parseTranscriptArchiveList(body);
    keys.push(...(transcripts[""] ?? []).map((object) => object.key));
  }
  return { lines: await linesAt(objects, keys), lists };
}

/** Every line the engine has handed over so far, whatever a capture pins. */
async function receivedLines(
  objects: MemoryCheckpointObjectStore,
  generation = "",
) {
  const keys = (await objects.list(`${PREFIX}/${generation}`)).filter((key) =>
    /\/part-\d{10}\.jsonl$/.test(key),
  );
  return linesAt(objects, keys);
}

const askedLast = () =>
  JSON.stringify(server?.requests.at(-1)?.body.messages ?? []);

test("a summarized conversation goes on past the limit in one worker after another, asks the model the same, and keeps every line", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "long-" });
  const { home, root } = isolated;
  server = startFakeAnthropicServer(({ body }, index) =>
    JSON.stringify(body.messages?.at(-1)).includes("detailed summary")
      ? textReply("<summary>SUMMARY of what came before.</summary>")
      : textReply(`ANSWER-${index} ${LONG}`),
  );
  const objects = createMemoryCheckpointObjectStore();
  let store = storeAt(1, objects, home);
  let run = engine({ home, store });

  // Past half the limit, but nothing is summarized: pinned whole.
  for (let turn = 1; turn <= 16; turn += 1) await run.turn(`ASK-${turn}`);
  const sessionId = run.sessionId();
  expect(await store.shortenTranscripts(sessionId)).toBeNull();
  const whole = await store.captureTranscripts(sessionId);
  if (whole === null) throw new Error("nothing was captured");
  const before = transcriptBytes(transcriptParts(whole));
  expect(before).toBeGreaterThan(LIMITS.totalBytes / 2);
  expect(await objects.list(ARCHIVE)).toEqual([]);

  await run.turn("/compact");
  await run.turn("AFTER-SUMMARY");
  const shortened = await store.shortenTranscripts(sessionId);
  expect(shortened?.bytesBefore).toBeGreaterThan(before);
  expect(shortened?.bytesAfter).toBeLessThan(before / 4);

  const captured = new Set<string>();
  const capture = async () => {
    const transcripts = await store.captureTranscripts(sessionId);
    if (transcripts === null) throw new Error("nothing was captured");
    return transcripts;
  };
  for (const generation of [2, 3]) {
    const transcripts = await capture();
    const directory = transcriptGenerationDirectory(generation - 1);
    for (const line of await receivedLines(objects, directory)) {
      captured.add(line);
    }
    await run.turn("COMPARE");
    const wanted = askedLast();
    await run.close();

    const next = join(root, `home-${generation}`);
    await mkdir(next);
    store = storeAt(generation, objects, next, { sessionId, transcripts });
    await store.verifyInherited();
    await store.materialize(join(next, "projects"));
    run = engine({ home: next, store, resume: sessionId });
    await run.turn("COMPARE");
    expect(askedLast()).toBe(wanted);

    for (let turn = 1; turn <= 16; turn += 1) {
      await run.turn(`AGAIN-${generation}-${turn}`);
      await store.shortenTranscripts(sessionId);
      await capture();
    }
    await run.turn("/compact");
    await run.turn("AFTER-SUMMARY");
    expect(await store.shortenTranscripts(sessionId)).not.toBeNull();
  }

  const last = await capture();
  const received = await receivedLines(objects);
  await run.close();
  expect(received.join("\n").length).toBeGreaterThan(LIMITS.totalBytes);
  const { lines: archived, lists } = await archivedLines(objects);
  expect(lists).toBe(3);
  const pinned = await linesAt(
    objects,
    last.root.parts.map(({ key }) => key),
  );
  const kept = new Set([...archived, ...pinned]);
  // What a generation received after its last checkpoint is in none, as ever.
  expect([...captured].filter((line) => !kept.has(line))).toHaveLength(0);
  const handedOver = new Set(received);
  expect([...kept].filter((line) => !handedOver.has(line))).toHaveLength(0);
}, 240_000);
