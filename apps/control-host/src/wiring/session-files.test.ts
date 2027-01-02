import { describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
  brandedSessionIdSchema,
  TURN_FILE_HELD_VALUES,
  type TurnFileHeld,
} from "@werft-ai/contracts";
import type { SessionThread } from "@werft-ai/platform";
import { sessionFilesPrefix, wireSessionFiles } from "./session-files.ts";

const sessionId = () => brandedSessionIdSchema.parse(randomUUID());
const SESSION = sessionId();
const OWNER = { workspaceId: randomUUID(), agentId: randomUUID() };

/** One file of the session, F1, and a Slack that gives it. */
function stage(
  options: {
    scopes?: string[] | null;
    body?: BodyInit;
    /** Whether the session's messages still have F1, read by read. */
    has?: () => boolean;
    held?: TurnFileHeld;
    /** F1 was uploaded in the console. */
    upload?: {
      workspaceId: string;
      /** An earlier thread handed it over, and keeps it here. */
      from?: { key: string; version: string | null };
    };
    /** The store that keeps what could not be read does not answer. */
    noteFails?: boolean;
    /** The session's thread, in place of its messages: null when not read. */
    thread?: {
      files: string[] | null;
      turn: number | null;
      postGone?: true;
    };
  } = {},
) {
  const stored = new Map<string, Uint8Array>();
  const streamed: string[] = [];
  let marked = false;
  const calls: string[] = [];
  const warned: unknown[] = [];
  const noted: (string | null)[] = [];
  const given: string[] = [];
  const { thread } = options;
  let has = options.has ?? (() => thread === undefined);
  const opened: unknown[] = [];
  const files = wireSessionFiles({
    thread: {
      store: {
        threadOf: async ({ attemptId }) =>
          thread === undefined || attemptId !== "att-1"
            ? null
            : ({ turn: thread.turn } as SessionThread),
        open: async (session, at, file) => {
          if (thread?.postGone) return false;
          opened.push([session, at.turn, file.id]);
          has = () => true;
          return true;
        },
      },
      reader: {
        read: async () =>
          thread?.files === null
            ? null
            : {
                files: (thread?.files ?? []).map((id) => ({
                  id,
                  name: `${id}.xlsx`,
                  post: { ts: "1.1", slackUserId: "U1" },
                })),
                closed: 0,
                more: false,
              },
      },
    },
    files: {
      upToTurn: async () => [],
      erased: async () => [],
      reader: async (session, fileId) =>
        session === SESSION && fileId === "F1" && has()
          ? { ...OWNER, held: options.held ?? null }
          : null,
      kept: async () => new Set(["F1"]),
      unnoted: async () => new Map(given.length === 0 ? [["F1", false]] : []),
      noteGiven: async (_session, { sha256 }) => {
        given.push(sha256 ?? "unread");
      },
      noteUnread: async (_session, _file, reason) => {
        if (options.noteFails) throw new Error("storage");
        noted.push(reason);
      },
    },
    objects: {
      list: async (prefix) =>
        [...stored.keys()].filter((key) => key.startsWith(prefix)),
      putImmutable: async (key, body) => {
        const parts: Uint8Array[] = [];
        if (body instanceof Uint8Array) parts.push(body);
        else for await (const part of body.open()) parts.push(part);
        stored.set(key, new Uint8Array(Buffer.concat(parts)));
        return { outcome: "created" } as never;
      },
      stream: async (key, version) => {
        streamed.push(version === undefined ? key : `${key}@${version}`);
        return (async function* () {
          yield new TextEncoder().encode("uploaded");
        })();
      },
    },
    sent: {
      ofSession: async (session, id) =>
        options.upload && session === SESSION && id === "F1"
          ? {
              ...options.upload,
              id,
              name: "a.csv",
              bytes: 8,
              sha256: "a".repeat(64),
              stored: marked,
              turn: 1,
            }
          : null,
      markStored: async () => {
        marked = true;
      },
    },
    apps: {
      findForAgent: async () =>
        ({
          id: randomUUID(),
          botScopes:
            options.scopes === undefined
              ? ["chat:write", "files:read"]
              : options.scopes,
        }) as never,
    },
    secrets: () => ({ get: async () => randomUUID() }) as never,
    slack: {
      apiUrl: "https://slack.com/api",
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        calls.push(url);
        return url.includes("files.info")
          ? Response.json({
              ok: true,
              file: { url_private: "https://files.slack.com/files-pri/F1" },
            })
          : new Response(options.body ?? "log line");
      }) as typeof fetch,
    },
    logger: { warn: (...said: unknown[]) => warned.push(said) } as never,
  });
  return { files, stored, streamed, calls, warned, noted, given, opened };
}

describe("a file attached to a session's message", () => {
  test("is kept with the session by its id and kind, and read from Slack once", async () => {
    const { files, stored, calls } = stage();
    const key = `${sessionFilesPrefix(SESSION)}F1.txt`;
    const answer = { outcome: "stored", key, kind: "txt" } as const;
    expect(await files.store(SESSION, "F1")).toEqual(answer);
    expect([...stored.keys()]).toEqual([key]);
    expect(await files.store(SESSION, "F1")).toEqual(answer);
    expect(calls).toHaveLength(2);
  });

  test("[보안] has what is in it noted once, also when it was kept before, and not when it is empty", async () => {
    const digest = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    const read = stage();
    await read.files.store(SESSION, "F1");
    await read.files.store(SESSION, "F1");
    expect([read.given, read.streamed]).toEqual([[digest("log line")], []]);

    const before = stage();
    before.stored.set(`${sessionFilesPrefix(SESSION)}F1.txt`, new Uint8Array());
    await before.files.store(SESSION, "F1");
    await before.files.store(SESSION, "F1");
    expect(before.given).toEqual([digest("uploaded")]);
    expect(before.streamed).toHaveLength(1);

    // Kept before, and not asked for again: only what has no note is read.
    const kept = stage();
    const prefix = sessionFilesPrefix(SESSION);
    kept.stored.set(`${prefix}F1.txt`, new Uint8Array());
    kept.stored.set(`${prefix}F2.txt`, new Uint8Array());
    await kept.files.noteStored(SESSION);
    await kept.files.noteStored(SESSION);
    expect(kept.given).toEqual([digest("uploaded")]);
    expect(kept.streamed).toEqual([`${prefix}F1.txt`]);

    const empty = stage({ body: "" });
    await empty.files.store(SESSION, "F1");
    expect(empty.given).toEqual([]);
  });

  test("[보안] from the console is copied once under the session's own prefix, and Slack is not asked", async () => {
    const { files, stored, streamed, calls } = stage({
      upload: OWNER,
      scopes: null,
    });
    // Beside the directory of Slack's, which an older release's cleanup reads
    // as its own and empties of files it has no row of.
    const key = `sessions/${SESSION}/message-files/F1.bin`;
    for (let asked = 0; asked < 2; asked += 1) {
      expect(await files.store(SESSION, "F1")).toMatchObject({
        outcome: "stored",
        key,
      });
    }
    expect(streamed).toEqual([`uploads/${OWNER.workspaceId}/F1`]);
    expect(new TextDecoder().decode(stored.get(key))).toBe("uploaded");
    expect([...stored.keys()]).toEqual([key]);
    expect(calls).toEqual([]);
    // Another session's worker is told nothing of it.
    expect(await files.store(sessionId(), "F1")).toEqual({
      outcome: "unread",
      reason: "deleted",
    });
  });

  test("of an earlier thread is copied once from where that keeps it", async () => {
    const { files, stored, streamed } = stage({
      upload: { ...OWNER, from: { key: "kept/minutes.md", version: "v1" } },
    });
    const key = `sessions/${SESSION}/message-files/F1.bin`;
    for (let asked = 0; asked < 2; asked += 1) {
      expect(await files.store(SESSION, "F1")).toMatchObject({ key });
    }
    expect(streamed).toEqual(["kept/minutes.md@v1"]);
    expect([...stored.keys()]).toEqual([key]);
  });

  test("before the app may read files is not read, and Slack is not asked", async () => {
    for (const scopes of [["chat:write"], null]) {
      const { files, calls, noted } = stage({ scopes });
      expect(await files.store(SESSION, "F1")).toEqual({
        outcome: "unread",
        reason: "no_permission",
      });
      expect(calls).toEqual([]);
      expect(noted).toEqual(["no_permission"]);
    }
  });

  test("that was read is noted so, and is handed over when the note is lost", async () => {
    const read = stage();
    await read.files.store(SESSION, "F1");
    expect(read.noted).toEqual([null]);
    const lost = stage({ noteFails: true });
    expect(await lost.files.store(SESSION, "F1")).toMatchObject({
      outcome: "stored",
    });
    expect(lost.warned).toHaveLength(1);
  });

  test("of no message of the session is not read", async () => {
    const { files, calls } = stage();
    for (const [session, file] of [
      [SESSION, "F2"],
      [sessionId(), "F1"],
    ] as const) {
      expect(await files.store(session, file)).toEqual({
        outcome: "unread",
        reason: "deleted",
      });
    }
    expect(calls).toEqual([]);
  });

  test("deleted while it was read is not handed over", async () => {
    let asked = 0;
    const { files } = stage({
      has: () => {
        asked += 1;
        return asked === 1;
      },
    });
    expect(await files.store(SESSION, "F1")).toEqual({
      outcome: "unread",
      reason: "deleted",
    });
  });

  test("that is no picture, PDF or text is kept as it came, and an older worker can take it", async () => {
    const { files, stored, calls } = stage({
      body: new Uint8Array([80, 75, 3, 0]),
    });
    const key = `${sessionFilesPrefix(SESSION)}F1.bin`;
    const answer = { outcome: "stored", key, kind: "txt" } as const;
    expect(await files.store(SESSION, "F1")).toEqual(answer);
    expect(Buffer.from(stored.get(key) ?? [])).toEqual(
      Buffer.from([80, 75, 3, 0]),
    );
    expect(await files.store(SESSION, "F1")).toEqual(answer);
    expect(calls).toHaveLength(2);
  });

  for (const held of TURN_FILE_HELD_VALUES) {
    test(`[보안] held as ${held} is asked of nobody, and why is kept`, async () => {
      const { files, stored, calls, noted } = stage({ held });
      expect(await files.store(SESSION, "F1")).toEqual({
        outcome: "unread",
        reason: "failed",
        held,
      });
      expect(calls).toEqual([]);
      expect(stored.size).toBe(0);
      expect(noted).toEqual([held]);
    });
  }

  test("asked for again while it is being read is read once", async () => {
    const { files, calls } = stage();
    const both = await Promise.all([
      files.store(SESSION, "F1"),
      files.store(SESSION, "F1"),
    ]);
    expect(both[0]).toEqual(both[1]);
    expect(calls).toHaveLength(2);
  });
});

describe("a file of the session's thread its agent opens", () => {
  const call = { sessionId: SESSION, attemptId: "att-1" };

  test("is the session's from the running turn on, and comes with its name", async () => {
    const { files, opened } = stage({ thread: { files: ["F1"], turn: 3 } });
    expect(await files.store(SESSION, "F1")).toMatchObject({
      outcome: "unread",
    });
    expect(await files.open(call, "F1")).toEqual({
      outcome: "stored",
      key: `${sessionFilesPrefix(SESSION)}F1.txt`,
      kind: "txt",
      name: "F1.xlsx",
    });
    expect(opened).toEqual([[SESSION, 3, "F1"]]);
  });

  for (const [why, thread, reason, attemptId] of [
    ["the thread does not list", { files: ["F2"], turn: 1 }, "deleted"],
    ["no turn runs to open", { files: ["F1"], turn: null }, "deleted"],
    ["was deleted", { files: ["F1"], turn: 1, postGone: true }, "deleted"],
    ["Slack does not tell of", { files: null, turn: 1 }, "failed"],
    ["another attempt asks for", { files: ["F1"], turn: 1 }, "deleted", "att"],
  ] as const) {
    test(`[보안] is asked of nobody when it is one ${why}`, async () => {
      const { files, calls, opened } = stage({
        thread: { ...thread, files: thread.files && [...thread.files] },
      });
      expect(
        await files.open({ ...call, ...(attemptId && { attemptId }) }, "F1"),
      ).toEqual({ outcome: "unread", reason });
      expect(calls).toEqual([]);
      expect(opened).toEqual([]);
    });
  }
});
