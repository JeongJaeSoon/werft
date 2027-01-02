import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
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

  test("leaves as it is: a file the engine wrote again after its lines were compared", async () => {
    const store = open();
    for (const entry of [...early, ...late]) await store.append(root, [entry]);
    await engineHas(late);
    const put = objects.putImmutable.bind(objects);
    let rewritten = false;
    objects.putImmutable = async (...args) => {
      if (!rewritten && args[0].startsWith(ARCHIVE)) {
        rewritten = true;
        // As long as before, so only its bytes tell.
        await engineHas([late[0], late[2], late[2]] as TranscriptEntry[]);
      }
      return put(...args);
    };
    expect(await store.shortenTranscripts(sessionId)).toBeNull();
    objects.putImmutable = put;
    expect(rewritten).toBe(true);
    expect((await replayed(store)).ids).toEqual(ids([...early, ...late]));
  });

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

  const DONE = "subagents/agent-a1";
  const metadata: TranscriptEntry = {
    type: "agent_metadata",
    agentType: "general-purpose",
  };
  /** A conversation whose one subagent, which has answered, was left out. */
  async function leftOut(answer: TranscriptEntry[] = [said("answer")]) {
    const store = await shortened({ [DONE]: [metadata, asks, ...answer] });
    for (const entry of late) await store.append(root, [entry]);
    await engineHas(late);
    await store.shortenTranscripts(sessionId);
    const left = await replayed(store);
    expect(left.subagents).toEqual([]);
    return { store, transcripts: left.transcripts };
  }
  const idsOf = async (store: ClaudeSessionStore) => {
    const pinned = (await replayed(store)).transcripts.subagents[DONE];
    return pinned === undefined
      ? undefined
      : ids(await store.loadRevision(pinned)).slice(1);
  };
  const engineFile = (name: string) =>
    readFile(
      join(engineDirectory, projectKey, sessionId, `${DONE}${name}`),
      "utf8",
    );

  test("is whole again where it goes on after it was left out, asked for or not", async () => {
    for (const asked of [true, false]) {
      const { store } = await leftOut();
      if (asked) {
        expect(await store.recallSubagent(subagent(DONE))).toBe("carried");
      }
      // It may wait on a person now: any capture has all of it.
      await store.append(subagent(DONE), [{ ...asks, uuid: "call2" }]);
      expect(await idsOf(store)).toEqual(["call", "answer", "call2"]);
      objects = createMemoryCheckpointObjectStore();
      await rm(join(engineDirectory, projectKey, sessionId), {
        force: true,
        recursive: true,
      });
    }
  });

  test("is whole again in the next worker once it is asked for, for the engine and for what it pins, and goes again without being archived twice", async () => {
    const { transcripts } = await leftOut();
    const next = open(2, transcripts);
    await next.verifyInherited();
    expect(
      await Promise.all([
        next.recallSubagent(subagent(DONE)),
        next.recallSubagent(subagent(DONE)),
      ]),
    ).toEqual(["carried", "carried"]);
    expect(await idsOf(next)).toEqual(["call", "answer"]);
    expect(parseEntries(Buffer.from(await engineFile(".jsonl")))).toEqual([
      asks,
      said("answer"),
    ]);
    expect(JSON.parse(await engineFile(".meta.json"))).toEqual({
      agentType: "general-purpose",
    });

    await next.append(subagent(DONE), [said("more")]);
    for (const entry of range("fill", 8)) await next.append(root, [entry]);
    const last = [summary("sum2"), ...range("last", 2)];
    for (const entry of last) await next.append(root, [entry]);
    await engineHas(last);
    expect(await idsOf(next)).toEqual(["call", "answer", "more"]);
    await next.shortenTranscripts(sessionId);
    const again = await replayed(next);
    expect(again.subagents).toEqual([]);
    expect((await archivedIds(DONE)).slice(1)).toEqual([
      "call",
      "answer",
      "more",
    ]);

    const third = open(3, again.transcripts);
    expect(await third.recallSubagent(subagent(DONE))).toBe("carried");
    expect(await idsOf(third)).toEqual(["call", "answer", "more"]);
  });

  test("is archived once where it said so much since that its parts were merged", async () => {
    const { transcripts } = await leftOut();
    const next = open(2, transcripts, 60_000);
    expect(await next.recallSubagent(subagent(DONE))).toBe("carried");
    // Over the 512 parts a capture pins apart.
    const since = Array.from({ length: 520 }, (_, index) => `s${index}`);
    for (const uuid of since) {
      await next.append(subagent(DONE), [{ type: "assistant", uuid }]);
    }
    const captured = await next.captureTranscripts(sessionId);
    expect(captured?.subagents[DONE]?.parts).toHaveLength(2);
    await next.append(subagent(DONE), [said("last")]);
    expect(await idsOf(next)).toEqual(["call", "answer", ...since, "last"]);

    const final = [summary("sum2"), ...range("final", 2)];
    for (const entry of [...range("fill", 30), ...final]) {
      await next.append(root, [entry]);
    }
    await engineHas(final);
    await next.captureTranscripts(sessionId);
    expect(await next.shortenTranscripts(sessionId)).not.toBeNull();
    expect((await replayed(next)).subagents).toEqual([]);
    expect((await archivedIds(DONE)).slice(1)).toEqual([
      "call",
      "answer",
      ...since,
      "last",
    ]);
  });

  test("says where it went wrong: read, and not written for the engine", async () => {
    const { transcripts } = await leftOut();
    const next = open(2, transcripts);
    // No folder can be made under a file.
    const place = join(engineDirectory, projectKey, sessionId);
    await rm(place, { force: true, recursive: true });
    await writeFile(place, "");
    expect(await next.recallSubagent(subagent(DONE))).toBe("unwritten");
    expect((await replayed(next)).subagents).toEqual([]);

    await rm(place);
    expect(await next.recallSubagent(subagent(DONE))).toBe("carried");
    expect(await idsOf(next)).toEqual(["call", "answer"]);
  });

  test("is not pinned in part where there is no room for it, nor where the store fails", async () => {
    const { transcripts } = await leftOut(range("answer", 3));
    // Room for what is pinned now, and not for that beside it.
    const small = open(2, transcripts, 3_000);
    expect(await small.recallSubagent(subagent(DONE))).toBe("too_long");
    expect((await replayed(small)).subagents).toEqual([]);

    const next = open(3, transcripts);
    const put = objects.putImmutable.bind(objects);
    objects.putImmutable = async () => {
      throw new Error("the store went away");
    };
    await expect(next.recallSubagent(subagent(DONE))).rejects.toThrow(
      "went away",
    );
    objects.putImmutable = put;
    expect((await replayed(next)).subagents).toEqual([]);
    expect(await next.recallSubagent(subagent(DONE))).toBe("carried");
    expect(await next.recallSubagent(subagent("subagents/agent-b"))).toBe(
      "unknown",
    );
  });

  test("keeps what it said since it was woken when the worker after that asks for it again", async () => {
    const { store } = await leftOut();
    expect(await store.recallSubagent(subagent(DONE))).toBe("carried");
    await store.append(subagent(DONE), [said("since")]);
    const { transcripts } = await replayed(store);
    await rm(join(engineDirectory, projectKey, sessionId), {
      force: true,
      recursive: true,
    });

    const next = open(2, transcripts);
    await next.verifyInherited();
    await next.materialize(engineDirectory);
    expect(await next.recallSubagent(subagent(DONE))).toBe("carried");
    expect(await idsOf(next)).toEqual(["call", "answer", "since"]);
  });

  const damaged: Array<[string, (body: Uint8Array) => Uint8Array | undefined]> =
    [
      [
        "differs in one letter",
        (body) => {
          // Still an entry, and as long as before.
          const copy = new Uint8Array(body);
          copy[copy.lastIndexOf("x".charCodeAt(0))] = "y".charCodeAt(0);
          return copy;
        },
      ],
      ["ends early", (body) => body.slice(0, -20)],
      ["is gone", () => undefined],
    ];
  for (const [name, damage] of damaged) {
    test(`is not gone on from, and leaves nothing behind, where its archived copy ${name}`, async () => {
      const { transcripts } = await leftOut();
      const next = open(2, transcripts);
      await next.verifyInherited();
      const get = objects.get.bind(objects);
      objects.get = async (key, version) => {
        const body = await get(key, version);
        return body !== undefined && key.startsWith(`${ARCHIVE}part-`)
          ? damage(body)
          : body;
      };
      await expect(next.recallSubagent(subagent(DONE))).rejects.toThrow();
      objects.get = get;

      expect((await replayed(next)).subagents).toEqual([]);
      expect(await readdir(join(engineDirectory, projectKey))).toEqual([
        `${sessionId}.jsonl`,
      ]);
      expect(await lists()).toHaveLength(1);
      expect(await next.recallSubagent(subagent(DONE))).toBe("carried");
      expect(await idsOf(next)).toEqual(["call", "answer"]);
    });
  }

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
