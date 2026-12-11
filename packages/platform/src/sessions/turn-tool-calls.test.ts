import { describe, expect, test } from "bun:test";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  parseSessionId,
  type RuntimeKind,
  type SseEvent,
  type ToolCall,
} from "@werft-ai/contracts";
import type { EventCodec } from "@werft-ai/runtime-core";
import { testCaller } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/service-errors.ts";
import { createToolCallDescriber } from "./event-codecs.ts";
import type { ReadEventsQuery } from "./ports/session-unit-of-work.ts";
import { createTurnToolCallService, shownTarget } from "./turn-tool-calls.ts";

const WORKSPACE = crypto.randomUUID();
const SESSION = parseSessionId(crypto.randomUUID());

// An engine whose codec reads `{ target }` inputs of three tools; platform
// code never imports a real adapter.
const engine: EventCodec = {
  kind: "claude_agent_sdk",
  withNeutralFields: (event) => event,
  describeToolCall(call: ToolCall) {
    const kind = (
      { Read: "read", Bash: "run", WebFetch: "web", WebSearch: "web" } as const
    )[call.name as "Read" | "Bash" | "WebFetch" | "WebSearch"];
    const target = (call.input as { target?: unknown } | null)?.target;
    if (kind === undefined || typeof target !== "string") {
      return { kind: "other", target: null };
    }
    // A fetch's field holds a URL; a search's holds words.
    return call.name === "WebFetch"
      ? { kind, target, targetIsUrl: true }
      : { kind, target };
  },
};

const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 12, 0, 0, second)).toISOString();

let nextId = 0;
function frame(
  event: "tool_use" | "assistant" | "tool_result" | "status",
  data: Record<string, unknown>,
  second: number,
  deletedAt?: string,
): SseEvent {
  nextId += 1;
  return {
    id: `c${nextId}`,
    event,
    data: {
      schema_version: 1,
      session_id: SESSION,
      turn_id: "1",
      attempt_id: "att-1",
      ...(deletedAt === undefined ? {} : { source_deleted_at: deletedAt }),
      occurred_at: at(second),
      data,
    },
  } as SseEvent;
}

const use = (id: string, name: string, input: unknown, second: number) =>
  frame(
    "tool_use",
    { type: "assistant", tool_call: { id, name, input } },
    second,
  );
const result = (id: string, isError: boolean | null, second: number) =>
  frame(
    "tool_result",
    { tool_result: { tool_call_id: id, is_error: isError, text: "out" } },
    second,
  );

function service(options: {
  pages: SseEvent[][];
  runtimeKind?: RuntimeKind | null;
  refuse?: string;
  noTurn?: boolean;
}) {
  const reads: ReadEventsQuery[] = [];
  const asked: string[] = [];
  const calls = createTurnToolCallService({
    authorization: {
      authorize: async (request: AuthorizationRequest) => {
        asked.push(`${request.action} ${request.resource.id}`);
        return (options.refuse === undefined
          ? { outcome: "allow", reason_code: "ok" }
          : {
              outcome: "deny",
              reason_code: options.refuse,
              effective_scopes: [],
            }) as unknown as AuthorizationDecision;
      },
    },
    reader: {
      getSession: async () =>
        ({
          spec:
            options.runtimeKind === null
              ? null
              : {
                  runtime: { kind: options.runtimeKind ?? "claude_agent_sdk" },
                },
        }) as never,
      readEvents: async (_owner, _session, query) => {
        reads.push(query);
        if (options.noTurn) return null;
        const index = reads.length - 1;
        return {
          items: options.pages[index] ?? [],
          more: index < options.pages.length - 1,
        };
      },
    },
    describe: createToolCallDescriber([engine]),
  });
  return {
    list: () => calls.listToolCalls(testCaller(WORKSPACE), SESSION, "1"),
    reads,
    asked,
  };
}

async function failure(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SessionServiceError)) throw error;
  return error.code;
}

describe("a turn's tool calls", () => {
  test("one line per call in the order made, its result paired across pages", async () => {
    const { list, reads, asked } = service({
      pages: [
        [
          use("a", "Read", { target: "src/a.ts" }, 1),
          frame("status", { phase: "running" }, 1),
          use("b", "Bash", { target: "bun test" }, 2),
          result("a", false, 3),
        ],
        [
          // A call told again (its assistant event) is the same call.
          frame(
            "assistant",
            {
              type: "assistant",
              parent_tool_use_id: "b",
              tool_call: { id: "c", name: "Read", input: { target: "x" } },
            },
            4,
          ),
          use("a", "Read", { target: "src/a.ts" }, 5),
          result("b", true, 9),
          result("b", false, 12),
        ],
        [use("d", "TodoWrite", { todos: [] }, 13), result("c", null, 14)],
      ],
    });
    expect(await list()).toEqual({
      session_id: SESSION,
      turn_id: "1",
      items: [
        {
          kind: "read",
          name: "Read",
          target: "src/a.ts",
          is_error: false,
          started_at: at(1),
          duration_ms: 2000,
        },
        {
          kind: "run",
          name: "Bash",
          target: "bun",
          is_error: true,
          started_at: at(2),
          duration_ms: 7000,
        },
        // A subagent's call, whose engine said neither true nor false.
        {
          kind: "read",
          name: "Read",
          target: "x",
          is_error: null,
          started_at: at(4),
          duration_ms: 10000,
        },
        // Still running: no result yet.
        {
          kind: "other",
          name: "TodoWrite",
          target: null,
          is_error: null,
          started_at: at(13),
          duration_ms: null,
        },
      ],
    });
    expect(reads.map((read) => read.turnId)).toEqual(["1", "1", "1"]);
    expect(reads.map((read) => read.after)).toEqual([
      undefined,
      expect.stringMatching(/^c/),
      expect.stringMatching(/^c/),
    ]);
    expect(asked).toEqual([`session.read ${SESSION}`]);
  });

  test("a result stamped before its call counts no negative time", async () => {
    const { list } = service({
      pages: [[use("a", "Read", { target: "a" }, 5), result("a", false, 3)]],
    });
    expect((await list()).items[0]?.duration_ms).toBe(0);
  });

  test("a turn whose Slack message was deleted keeps kind and name, no target", async () => {
    const deleted = at(30);
    const { list } = service({
      pages: [
        [
          frame(
            "tool_use",
            {
              type: "assistant",
              tool_call: { id: "a", name: "Read", input: { target: "a.ts" } },
            },
            1,
            deleted,
          ),
        ],
      ],
    });
    expect((await list()).items).toEqual([
      {
        kind: "read",
        name: "Read",
        target: null,
        is_error: null,
        started_at: at(1),
        duration_ms: null,
      },
    ]);
  });

  test("a session whose runtime no installed codec reads tells every call as other, with no target", async () => {
    for (const runtimeKind of ["pi_coding_agent", null] as const) {
      const { list } = service({
        runtimeKind,
        pages: [
          [
            use("a", "Read", { target: "src/a.ts" }, 1),
            use("b", "Bash", { target: "ls" }, 2),
          ],
        ],
      });
      expect(
        (await list()).items.map(({ kind, name, target }) => ({
          kind,
          name,
          target,
        })),
      ).toEqual([
        { kind: "other", name: "Read", target: null },
        { kind: "other", name: "Bash", target: null },
      ]);
    }
  });

  test("whoever may not read the session is refused as the turn detail refuses, and nothing is read", async () => {
    for (const reason of ["not_found", "private_channel_key"]) {
      const { list, reads } = service({ pages: [], refuse: reason });
      expect(await failure(list())).toBe("NOT_FOUND");
      expect(reads).toEqual([]);
    }
    const { list } = service({ pages: [], refuse: "role" });
    expect(await failure(list())).toBe("FORBIDDEN");
  });

  test("a turn the session does not have answers 404", async () => {
    const { list } = service({ pages: [], noTurn: true });
    expect(await failure(list())).toBe("NOT_FOUND");
  });
});

describe("what a line shows of its target", () => {
  test("a command shows only its name, never a setting before it or the rest of the line", () => {
    expect({
      plain: shownTarget("run", "curl -H 'Authorization: Bearer abc' x"),
      env: shownTarget("run", "API_TOKEN=s3cr3t GH_X=1 gh pr list"),
      onlyEnv: shownTarget("run", "TOKEN=s3cr3t"),
      lines: shownTarget("run", "  \n"),
      second: shownTarget("run", "cd app\nTOKEN=x deploy"),
    }).toEqual({
      plain: "curl",
      env: "gh",
      onlyEnv: null,
      lines: null,
      second: "cd",
    });
  });

  test("a first word that is not a name but holds an = shows no command", () => {
    expect({
      dashed: shownTarget("run", "MY-NAME=[REDACTED] deploy"),
      quoted: shownTarget("run", "'NAME=[REDACTED]' deploy"),
    }).toEqual({ dashed: null, quoted: null });
  });

  test("a URL with no scheme loses its login, query and fragment too, words stay", () => {
    expect({
      login: shownTarget("web", "user:pw@example.com/a/b?key=1#x"),
      query: shownTarget("web", "example.com/search?token=abc"),
      fragment: shownTarget("web", "example.com#token"),
      atInPath: shownTarget("web", "example.com/@user/repo"),
      words: shownTarget("web", "is bun faster? a@b"),
    }).toEqual({
      login: "example.com/a/b",
      query: "example.com/search",
      fragment: "example.com",
      atInPath: "example.com/@user/repo",
      words: "is bun faster? a@b",
    });
  });

  test("a URL of a scheme without an origin keeps scheme and host, never its login", () => {
    expect({
      git: shownTarget(
        "web",
        "git+ssh://user:pw@example.com:2222/org/repo.git",
      ),
      query: shownTarget("web", "custom://host/a?token=1#x"),
    }).toEqual({
      git: "git+ssh://example.com:2222/org/repo.git",
      query: "custom://host/a",
    });
  });

  test("a URL keeps where it goes, without its login, query or fragment", () => {
    expect({
      login: shownTarget("web", "https://user:pw@example.com/a/b?key=1#x"),
      query: shownTarget("web", "https://example.com/search?token=abc"),
      bad: shownTarget("web", "https://exa mple.com/"),
      words: shownTarget("web", "bun release notes"),
    }).toEqual({
      login: "https://example.com/a/b",
      query: "https://example.com/search",
      bad: null,
      words: "bun release notes",
    });
  });

  // The secret is made at run time: nothing here is a real key.
  const secret = () => crypto.randomUUID().replaceAll("-", "");

  test("a field known to hold a URL loses its login, query and fragment whatever spaces it holds", () => {
    const key = secret();
    const shown = [" ", "\t", " ", " "].flatMap((space) => [
      shownTarget("web", `example.com/a${space}b?key=${key}`, true),
      shownTarget("web", `example.com/a?key=${key}${space}x`, true),
      shownTarget("web", `user:${key}@example.com/a${space}b#x`, true),
      shownTarget("web", `example.com/a#${key}${space}x`, true),
      shownTarget("web", `login${space}example.com/a?key=${key}`, true),
    ]);
    for (const line of shown) {
      expect(line === null || !line.includes(key)).toBe(true);
    }
    // The same words in a search's field stay as they are.
    expect(shownTarget("web", `is bun faster? ${key}`)).toBe(
      `is bun faster? ${key}`,
    );
    expect(shownTarget("web", "example.com/a b?x=1", true)).toBe(
      "example.com/a%20b",
    );
    expect(shownTarget("web", "exa mple.com/a", true)).toBeNull();
    expect(shownTarget("web", "bun release notes", true)).toBeNull();
  });

  test("a URL field shows the host and path however its scheme and slashes are spelled", () => {
    const key = secret();
    const rows: string[] = [];
    for (const prefix of ["", "/", "//", "https:", "https:/", "https://"]) {
      for (const login of ["", `user:${key}@`, `${key}@`]) {
        for (const tail of ["", `?k=${key}`, `#${key}`, `?k=${key}#${key}`]) {
          const target = `${prefix}${login}example.com/a${tail}`;
          const shown = shownTarget("web", target, true);
          // `https:example.com` reads as a port that is not one: nothing shows.
          const expected =
            prefix === "https://"
              ? "https://example.com/a"
              : prefix === "https:" && login === ""
                ? null
                : "example.com/a";
          if (shown !== expected || (shown?.includes(key) ?? false)) {
            rows.push(`${target.replaceAll(key, "KEY")} -> ${shown}`);
          }
        }
      }
    }
    expect(rows).toEqual([]);
    expect(shownTarget("web", "example.com:8080/a?k=1", true)).toBe(
      "example.com:8080/a",
    );
    expect(shownTarget("web", "https:\\\\user:pw@example.com/a", true)).toBe(
      "example.com/a",
    );
  });

  test("a URL field with text before its scheme shows no login and no host that is not a hostname", () => {
    const key = secret();
    const rows: string[] = [];
    for (const lead of ['"', "'", "(", "`", ".", "1", "*", "-", "_x://"]) {
      for (const prefix of ["", "/", "//", "https:", "https:/", "https://"]) {
        for (const login of ["", `user:${key}@`, `${key}@`]) {
          for (const tail of ["", `?k=${key}`, `#${key}`]) {
            const target = `${lead}${prefix}${login}example.com/a${tail}`;
            const shown = shownTarget("web", target, true);
            if (shown === null) continue;
            const slash = shown.indexOf("/");
            const host = slash === -1 ? shown : shown.slice(0, slash);
            const path = slash === -1 ? "" : shown.slice(slash);
            if (
              shown.includes(key) ||
              shown.includes("@") ||
              !/^[a-z0-9.-]+(?::\d+)?$/i.test(host) ||
              path.includes("://")
            ) {
              rows.push(`${target.replaceAll(key, "KEY")} -> ${shown}`);
            }
          }
        }
      }
    }
    expect(rows).toEqual([]);
    expect({
      quoted: shownTarget("web", '"example.com/a', true),
      loginInPath: shownTarget(
        "web",
        `1https:/user:${key}@example.com/a`,
        true,
      ),
      urlInPath: shownTarget(
        "web",
        "example.com/r/https://example.org/a",
        true,
      ),
      atInPath: shownTarget("web", "example.com/@user/repo", true),
      ipv6: shownTarget("web", "[::1]:8080/a", true),
      idn: shownTarget("web", "bücher.example/a", true),
    }).toEqual({
      quoted: null,
      loginInPath: null,
      urlInPath: null,
      atInPath: null,
      ipv6: "[::1]:8080/a",
      idn: "xn--bcher-kva.example/a",
    });
  });

  test("a fetch's url loses its login and query when a line is made, a search's words stay", async () => {
    const key = secret();
    const { list } = service({
      pages: [
        [
          use("a", "WebFetch", { target: `example.com/a b?key=${key}` }, 1),
          use("b", "WebSearch", { target: `is bun faster? ${key}` }, 2),
        ],
      ],
    });
    expect((await list()).items.map((line) => line.target)).toEqual([
      "example.com/a%20b",
      `is bun faster? ${key}`,
    ]);
  });

  test("a target is one line of at most 200 characters, no surrogate cut in half", () => {
    expect(shownTarget("read", `${"a".repeat(250)}\nb`)).toBe("a".repeat(200));
    const emoji = `${"a".repeat(199)}😀tail`;
    expect(shownTarget("search", emoji)).toBe("a".repeat(199));
    expect(shownTarget("read", null)).toBeNull();
  });
});
