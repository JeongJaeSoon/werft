import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CheckpointTranscripts,
  parseTranscriptArchiveList,
  type TranscriptArchiveList,
  type TranscriptEntry,
  transcriptArchiveListNumber,
  transcriptParts,
} from "@werft-ai/runtime-core";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { ClaudeSessionStore } from "./session-store.ts";
import { parseEntries } from "./transcript-entries.ts";

const projectKey = "-workspace";
const sessionId = "session-1";
const root = { projectKey, sessionId };
const ARCHIVE = "sessions/s1/transcript-archive/";
const PREFIX = "sessions/s1/transcripts";

let engineDirectory = "";
let objects: MemoryCheckpointObjectStore;

beforeEach(async () => {
  engineDirectory = await mkdtemp(join(tmpdir(), "shortening-"));
  await mkdir(join(engineDirectory, projectKey));
  objects = createMemoryCheckpointObjectStore();
});
afterEach(() => rm(engineDirectory, { force: true, recursive: true }));

function open(
  generation = 1,
  transcripts?: CheckpointTranscripts,
  // Half of it is what the lines below come to, once there are ten.
  totalBytes = 8_000,
) {
  return new ClaudeSessionStore({
    archivePrefix: ARCHIVE,
    engineDirectory,
    generation,
    objects,
    prefix: PREFIX,
    transcriptLimits: { partBytes: 4_000_000, totalBytes },
    ...(transcripts && { inherit: { sessionId, transcripts } }),
  });
}

const said = (uuid: string): TranscriptEntry => ({
  type: "assistant",
  uuid,
  message: { content: [{ type: "text", text: `${uuid} ${"x".repeat(400)}` }] },
});
const range = (from: string, count: number) =>
  Array.from({ length: count }, (_, index) => said(`${from}${index}`));
const summary = (uuid: string): TranscriptEntry => ({
  type: "system",
  subtype: "compact_boundary",
  uuid,
});
const engineOnly: TranscriptEntry = { type: "api-request", body: "long" };

/** The engine's own file, as it stands after it dropped what it summarized. */
const engineHas = (entries: readonly TranscriptEntry[]) =>
  writeFile(
    join(engineDirectory, projectKey, `${sessionId}.jsonl`),
    entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
  );

async function replayed(store: ClaudeSessionStore) {
  const transcripts = await store.captureTranscripts(sessionId);
  if (transcripts === null) throw new Error("nothing was captured");
  const ids = (await store.loadRevision(transcripts.root)).map(
    ({ uuid }) => uuid,
  );
  return { ids, subagents: Object.keys(transcripts.subagents), transcripts };
}

async function lists(): Promise<TranscriptArchiveList[]> {
  const keys = (await objects.list(ARCHIVE)).filter(
    (key) => transcriptArchiveListNumber(key) !== undefined,
  );
  return Promise.all(
    keys
      .sort()
      .map(async (key) =>
        parseTranscriptArchiveList((await objects.get(key)) as Uint8Array),
      ),
  );
}

async function archivedIds(lane = "") {
  const ids: unknown[] = [];
  for (const list of await lists()) {
    for (const { key } of list.transcripts[lane] ?? []) {
      const body = (await objects.get(key)) as Uint8Array;
      ids.push(...parseEntries(body).map(({ uuid }) => uuid));
    }
  }
  return ids;
}

const ids = (entries: readonly TranscriptEntry[]) =>
  entries.map(({ uuid }) => uuid);

const early = range("early", 10);
const late = [summary("sum"), ...range("late", 2)];

describe("shortening a long conversation", () => {
  test("pins what the engine kept, archives all of it, and pins what follows behind it", async () => {
    const store = open();
    for (const entry of [...early, ...late]) await store.append(root, [entry]);
    await engineHas([engineOnly, ...late, engineOnly]);

    const done = await store.shortenTranscripts(sessionId);

    expect(done?.bytesAfter).toBeLessThan((done?.bytesBefore ?? 0) / 3);
    expect((await replayed(store)).ids).toEqual(ids(late));
    expect(await archivedIds()).toEqual(ids([...early, ...late]));
    await store.append(root, [said("next")]);
    expect((await replayed(store)).ids).toEqual([...ids(late), "next"]);
  });

  test("a new worker adopts it, and its own shortening archives only what is new", async () => {
    const first = open();
    for (const entry of [...early, ...late]) await first.append(root, [entry]);
    await engineHas(late);
    await first.shortenTranscripts(sessionId);

    const second = open(2, (await replayed(first)).transcripts);
    await second.verifyInherited();
    const more = range("more", 10);
    const last = [summary("sum2"), ...range("last", 2)];
    for (const entry of [...more, ...last]) await second.append(root, [entry]);
    await engineHas(last);
    expect(await second.shortenTranscripts(sessionId)).not.toBeNull();

    expect((await replayed(second)).ids).toEqual(ids(last));
    expect(await archivedIds()).toEqual(
      ids([...early, ...late, ...more, ...last]),
    );
    expect(await lists()).toHaveLength(2);
  });

  const refused: Array<[string, TranscriptEntry[], TranscriptEntry[]]> = [
    ["a conversation of half the limit or less", early.slice(0, 5), late],
    ["an engine that dropped nothing", early, [...early, ...late]],
    ["a file that ends before what was received", early, late.slice(0, -1)],
    [
      "a file missing a line received after the summary",
      early,
      [late[0], late[2]] as TranscriptEntry[],
    ],
    [
      "a file with an identified line that was never received",
      early,
      [said("unknown"), ...late],
    ],
    [
      "a file whose line differs from the one received",
      early,
      [{ ...(early[9] as TranscriptEntry), parentUuid: null }, ...late],
    ],
  ];
  for (const [name, before, file] of refused) {
    test(`leaves as it is: ${name}`, async () => {
      const store = open();
      for (const entry of [...before, ...late]) {
        await store.append(root, [entry]);
      }
      await engineHas(file);

      expect(await store.shortenTranscripts(sessionId)).toBeNull();
      expect((await replayed(store)).ids).toEqual(ids([...before, ...late]));
      expect(await objects.list(ARCHIVE)).toEqual([]);
    });
  }

  test("leaves as it is: a file the engine is still writing", async () => {
    const store = open();
    for (const entry of [...early, ...late]) await store.append(root, [entry]);
    await engineHas(late);
    const path = join(engineDirectory, projectKey, `${sessionId}.jsonl`);
    await writeFile(path, '{"type":"assis', { flag: "a" });

    expect(await store.shortenTranscripts(sessionId)).toBeNull();
  });

  test("leaves as it is: no summary among what was received", async () => {
    const store = open();
    const all = [...early, ...range("late", 2)];
    for (const entry of all) await store.append(root, [entry]);
    await engineHas(range("late", 2));

    expect(await store.shortenTranscripts(sessionId)).toBeNull();
    expect((await replayed(store)).ids).toEqual(ids(all));
  });

  test("a store without an archive pins everything", async () => {
    const store = new ClaudeSessionStore({
      engineDirectory,
      generation: 1,
      objects,
      prefix: PREFIX,
      transcriptLimits: { partBytes: 4_000, totalBytes: 8_000 },
    });
    for (const entry of [...early, ...late]) await store.append(root, [entry]);
    await engineHas(late);

    expect(await store.shortenTranscripts(sessionId)).toBeNull();
  });

  for (let stop = 0; stop < 4; stop += 1) {
    test(`a write that fails (number ${stop + 1}) changes nothing that is pinned, and the next try archives each line once`, async () => {
      const store = open();
      for (const entry of [...early, ...late]) {
        await store.append(root, [entry]);
      }
      await engineHas(late);
      const put = objects.putImmutable.bind(objects);
      let writes = 0;
      let failed = false;
      objects.putImmutable = async (...args) => {
        if (writes++ === stop) {
          failed = true;
          throw new Error("the store went away");
        }
        return put(...args);
      };
      const attempt = await store.shortenTranscripts(sessionId).then(
        () => "done",
        (error: Error) => error.message,
      );
      objects.putImmutable = put;
      // Fewer writes than this case stops at: nothing left to show.
      expect(attempt).toBe(failed ? "the store went away" : "done");

      if (failed) {
        expect((await replayed(store)).ids).toEqual(ids([...early, ...late]));
        expect(await lists()).toHaveLength(0);
        expect(await store.shortenTranscripts(sessionId)).not.toBeNull();
      }
      expect((await replayed(store)).ids).toEqual(ids(late));
      expect(await archivedIds()).toEqual(ids([...early, ...late]));
    });
  }

  test("the archive names the parts a merge had made one of", async () => {
    const store = open(1, undefined, 30_000);
    // Over the 512 parts a capture pins apart.
    const many = Array.from({ length: 520 }, (_, index) => ({
      type: "assistant",
      uuid: `m${index}`,
    }));
    for (const entry of many) await store.append(root, [entry]);
    const before = await store.captureRevision(root);
    await store.captureTranscripts(sessionId);
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    expect(await store.shortenTranscripts(sessionId)).not.toBeNull();

    const named = new Set(
      (await lists()).flatMap(({ transcripts }) =>
        (transcripts[""] ?? []).flatMap(({ parts }) => parts),
      ),
    );
    const missing = before?.parts.filter(({ sha256 }) => !named.has(sha256));
    expect(missing).toHaveLength(0);
  });
});

describe("a subagent's transcript in a shortened conversation", () => {
  const asks: TranscriptEntry = {
    type: "assistant",
    uuid: "call",
    message: { content: [{ type: "tool_use", id: "t", name: "Bash" }] },
  };
  const subagent = (subpath: string) => ({ ...root, subpath });

  async function shortened(lanes: Record<string, TranscriptEntry[]>) {
    const store = open();
    for (const [subpath, entries] of Object.entries(lanes)) {
      await store.append(subagent(subpath), entries);
    }
    for (const entry of early) await store.append(root, [entry]);
    await store.captureTranscripts(sessionId);
    return store;
  }

  test("is archived and left out once it has answered", async () => {
    const store = await shortened({ "agents/done": [asks, said("answer")] });
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    await store.shortenTranscripts(sessionId);

    expect((await replayed(store)).subagents).toEqual([]);
    expect(await archivedIds("agents/done")).toEqual(["call", "answer"]);
  });

  test("stays while it grew since the last checkpoint", async () => {
    const store = await shortened({ "agents/busy": [said("first")] });
    await store.append(subagent("agents/busy"), [said("more")]);
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    await store.shortenTranscripts(sessionId);

    expect((await replayed(store)).subagents).toEqual(["agents/busy"]);
  });

  test("stays while its last word is a call", async () => {
    const store = await shortened({ "agents/waits": [asks] });
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    await store.shortenTranscripts(sessionId);

    expect((await replayed(store)).subagents).toEqual(["agents/waits"]);
  });

  test("stays in a conversation the engine never shortened", async () => {
    const store = await shortened({ "agents/done": [said("answer")] });
    await engineHas(early);

    expect(await store.shortenTranscripts(sessionId)).toBeNull();
    expect((await replayed(store)).subagents).toEqual(["agents/done"]);
  });

  test("goes once it has answered even when the conversation itself has nothing more to drop", async () => {
    const store = await shortened({});
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    await store.shortenTranscripts(sessionId);
    const long = range("sub", 10);
    for (const entry of long) {
      await store.append(subagent("agents/later"), [entry]);
    }
    await store.captureTranscripts(sessionId);
    await store.shortenTranscripts(sessionId);

    const { subagents, transcripts } = await replayed(store);
    expect(subagents).toEqual([]);
    expect(await archivedIds("agents/later")).toEqual(ids(long));
    // The conversation is pinned by the very parts it was.
    const replaced = (await lists())[0]?.replacements ?? [];
    expect(transcriptParts(transcripts).map(({ sha256 }) => sha256)).toEqual([
      ...replaced,
    ]);
  });
});
