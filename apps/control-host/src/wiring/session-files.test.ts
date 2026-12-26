import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  brandedSessionIdSchema,
  TURN_FILE_HELD_VALUES,
  type TurnFileHeld,
} from "@werft-ai/contracts";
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
    /** The store that keeps what could not be read does not answer. */
    noteFails?: boolean;
  } = {},
) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const warned: unknown[] = [];
  const noted: (string | null)[] = [];
  const has = options.has ?? (() => true);
  const files = wireSessionFiles({
    files: {
      upToTurn: async () => [],
      reader: async (session, fileId) =>
        session === SESSION && fileId === "F1" && has()
          ? { ...OWNER, held: options.held ?? null }
          : null,
      kept: async () => new Set(["F1"]),
      noteUnread: async (_session, _file, reason) => {
        if (options.noteFails) throw new Error("storage");
        noted.push(reason);
      },
    },
    objects: {
      list: async (prefix) =>
        [...stored.keys()].filter((key) => key.startsWith(prefix)),
      putImmutable: async (key, bytes) => {
        stored.set(key, bytes as Uint8Array);
        return { outcome: "created" } as never;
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
  return { files, stored, calls, warned, noted };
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
