import { beforeEach, describe, expect, test } from "bun:test";
import {
  type CheckpointManifest,
  type ObjectRef,
  sha256Hex,
  type TranscriptArchiveList,
  transcriptArchiveListKey,
} from "@werft-ai/runtime-core";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { lostTranscriptPart } from "./checkpoint-transcripts.ts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointPointer,
  type CheckpointStore,
} from "./ports/checkpoint-store.ts";

const prefix = "sessions/s1/";
const ARCHIVE = `${prefix}transcript-archive/`;

let objects: MemoryCheckpointObjectStore;
beforeEach(() => {
  objects = createMemoryCheckpointObjectStore();
});

const part = (name: string, bytes = 10): ObjectRef => ({
  bytes,
  key: `${prefix}transcripts/generation-0000000001/${name}`,
  sha256: sha256Hex(name),
});

type Transcripts = { root: ObjectRef[]; [subagent: string]: ObjectRef[] };

const manifestOf = (
  { root, ...subagents }: Transcripts,
  resume = "engine-session",
) => {
  const revision = (parts: ObjectRef[]) => ({
    entryCount: parts.length,
    parts,
    sha256: "",
  });
  return {
    resume,
    transcripts: {
      root: revision(root),
      subagents: Object.fromEntries(
        Object.entries(subagents).map(([name, parts]) => [
          name,
          revision(parts),
        ]),
      ),
    },
  } as unknown as CheckpointManifest;
};

/** The checkpoints committed so far, the last one the pointer. */
function judge(
  committed: CheckpointManifest[],
  candidate: CheckpointManifest,
  parentRevision: number | null = committed.length - 1,
  basis = true,
) {
  const rows = committed.map(
    (_, revision) => ({ revision }) as CheckpointPointer,
  );
  const store = {
    ...(basis && {
      checkpointBasis: async () => ({ parentRevision, repository: false }),
    }),
    listCheckpoints: async (
      _session: string,
      { belowRevision }: { belowRevision: number },
    ) =>
      rows
        .filter(({ revision }) => revision < belowRevision)
        .reverse()
        .slice(0, 1),
  } as unknown as CheckpointStore;
  return lostTranscriptPart(
    { maxListBytes: 64 * 1024, objects, store },
    {
      fence: {
        attemptId: "attempt",
        authRevision: 1,
        executionGeneration: 1,
        leaseEpoch: 1,
        sessionId: "s1",
      },
      manifest: candidate,
      prefix,
      reads: {
        manifest: async ({ revision }) => committed[revision],
        pointer: async () => rows.at(-1) ?? null,
      },
      revision: committed.length,
    },
  );
}

/** What a worker leaves once it archived `parts`. */
async function archive(
  parts: readonly ObjectRef[],
  options: { without?: "object"; replacements?: readonly ObjectRef[] } = {},
) {
  const key = `${ARCHIVE}part-${parts.length}.jsonl`;
  const body = new TextEncoder().encode("{}\n");
  if (options.without !== "object") await objects.putImmutable(key, body);
  const list: TranscriptArchiveList = {
    replacements: (options.replacements ?? []).map(({ sha256 }) => sha256),
    transcripts: {
      "": [
        {
          bytes: body.byteLength,
          key,
          parts: parts.map(({ sha256 }) => sha256),
          sha256: sha256Hex(body),
        },
      ],
    },
    version: 1,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(list));
  const number = (await objects.list(`${ARCHIVE}list-`)).length;
  await objects.putImmutable(
    transcriptArchiveListKey(ARCHIVE, number, sha256Hex(bytes)),
    bytes,
  );
}

const [a, b, c, short] = ["a", "b", "c", "short"].map((name) =>
  part(name, name === "short" ? 5 : 10),
) as [ObjectRef, ObjectRef, ObjectRef, ObjectRef];
const LOST = /which is not in the session's archive/;

describe("a checkpoint that carries less of a conversation than the one before it", () => {
  test("is refused while a part it leaves out is not archived", async () => {
    const before = manifestOf({ root: [a, b] });
    const after = manifestOf({ root: [short] });

    expect(await judge([before], after)).toMatch(LOST);
    await archive([a]);
    expect(await judge([before], after)).toContain(b.key);
  });

  test("commits once every part it leaves out is archived", async () => {
    await archive([a]);
    await archive([b]);

    expect(
      await judge(
        [manifestOf({ root: [a, b] })],
        manifestOf({ root: [short] }),
      ),
    ).toBeUndefined();
  });

  test("is refused when the archive's list names an object that is not there", async () => {
    await archive([a, b], { without: "object" });

    expect(
      await judge(
        [manifestOf({ root: [a, b] })],
        manifestOf({ root: [short] }),
      ),
    ).toMatch(LOST);
  });

  test("may leave out what an earlier shortening had written in place of archived parts", async () => {
    await archive([a], { replacements: [b] });

    expect(
      await judge(
        [manifestOf({ root: [b, c] })],
        manifestOf({ root: [c, short] }),
      ),
    ).toBeUndefined();
  });

  test("is refused for a subagent's transcript it drops unarchived", async () => {
    const before = manifestOf({ root: [a], "agents/one": [b] });

    expect(await judge([before], manifestOf({ root: [a, c] }))).toContain(
      b.key,
    );
    await archive([b]);
    expect(await judge([before], manifestOf({ root: [a, c] }))).toBeUndefined();
  });

  test("is judged by the earlier checkpoint a fallback restored, not by the damaged one", async () => {
    const committed = [manifestOf({ root: [a] }), manifestOf({ root: [a, b] })];

    expect(
      await judge(committed, manifestOf({ root: [a, short] }), 0),
    ).toBeUndefined();
    expect(await judge(committed, manifestOf({ root: [short] }), 0)).toContain(
      a.key,
    );
  });

  test("owes nothing to a conversation that was given up", async () => {
    const before = manifestOf({ root: [a, b] });

    expect(
      await judge(
        [before],
        manifestOf({ root: [short] }),
        CHECKPOINT_ROOT_PARENT,
      ),
    ).toBeUndefined();
    expect(
      await judge([before], manifestOf({ root: [short] }, "another")),
    ).toBeUndefined();
  });

  test("is judged by the pointer where the store names no basis", async () => {
    expect(
      await judge(
        [manifestOf({ root: [a, b] })],
        manifestOf({ root: [short] }),
        null,
        false,
      ),
    ).toMatch(LOST);
  });
});

test("one that merged its parts or carries more reads no archive", async () => {
  objects.list = async () => {
    throw new Error("the archive was read");
  };
  const merged = part("merged", 20);

  expect(
    await judge([manifestOf({ root: [a, b] })], manifestOf({ root: [merged] })),
  ).toBeUndefined();
  expect(
    await judge([manifestOf({ root: [a] })], manifestOf({ root: [a, b] })),
  ).toBeUndefined();
});
