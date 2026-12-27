import { describe, expect, test } from "bun:test";
import type { LookAroundSource } from "@werft-ai/contracts";
import type { GitHubApi } from "../action/ports/github-api.ts";
import { GitHubCallError } from "../github/ports/github-gate.ts";
import {
  type LookAroundTargetReading,
  lookAroundTargetReader,
  lookAroundTargetVerdict,
} from "./look-around-target-check.ts";
import { lookAroundTargetKey } from "./look-around-targets.ts";

const TASK = crypto.randomUUID();
const SOURCES: LookAroundSource[] = [
  { id: "issues", kind: "issues", repositoryId: "repo-1" },
  { id: "ci", kind: "ci", repositoryId: "repo-1" },
  { id: "tasks", kind: "past_tasks" },
  { id: "mcp", kind: "connector", serverId: "server-1" },
];
const SCOPE = { workspaceId: "ws-1", agentId: "agent-1", sources: SOURCES };
const issue = (number: number) =>
  lookAroundTargetKey("issues", { kind: "issue", number });

type Answer<T> = T | Error;
const answer = async <T>(value: Answer<T>): Promise<T> => {
  if (value instanceof Error) throw value;
  return value;
};
const status = (code: number) => new GitHubCallError("read", code, null);

function readerWith(github: {
  item?: Answer<Awaited<ReturnType<GitHubApi["itemState"]>>>;
  pull?: Answer<"open" | "closed">;
  repository?: Answer<true>;
  /** The kinds the gate answers null for, or throws for. */
  noGrant?: Partial<Record<"issue" | "pull_request", null | Error>>;
  hang?: boolean;
  tasks?: string[];
}) {
  const asked: string[] = [];
  const api = {
    itemState: async () => {
      if (github.hang) return new Promise<never>(() => {});
      return answer(github.item ?? "open");
    },
    getPullRequest: async () => ({
      pullRequest: { state: await answer(github.pull ?? status(404)) },
      rateLimit: {},
    }),
    getRepository: async () => answer(github.repository ?? true),
  } as unknown as GitHubApi;
  const read = lookAroundTargetReader({
    github: {
      async conversationRead(request) {
        expect(request).toMatchObject({
          workspaceId: "ws-1",
          agentId: "agent-1",
          repositoryId: "repo-1",
        });
        asked.push(request.kind);
        const refused = github.noGrant?.[request.kind as "issue"];
        if (refused instanceof Error) throw refused;
        if (refused === null) return null;
        return {
          repo: { owner: "o", name: "r" },
          permissions: {},
          api,
          unit: async () => "unit-1",
        };
      },
    },
    taskSeen: async (workspaceId, agentId, taskId) =>
      workspaceId === "ws-1" &&
      agentId === "agent-1" &&
      (github.tasks ?? []).includes(taskId),
    timeoutMs: 50,
  });
  return { read: (key = issue(7)) => read(SCOPE, key), asked };
}

describe("a look-around target read again", () => {
  test("an issue or pull request reads open or closed with the issues read alone", async () => {
    for (const state of ["open", "closed"] as const) {
      const { read, asked } = readerWith({ item: state });
      expect(await read()).toBe(state);
      expect(asked).toEqual(["issue"]);
    }
  });

  test("one the issues read does not find is asked again as a pull request", async () => {
    const { read, asked } = readerWith({ item: "not_found", pull: "closed" });
    expect(await read()).toBe("closed");
    expect(asked).toEqual(["issue", "pull_request"]);
  });

  test("found as neither, it is gone only when its repository reads with the same token", async () => {
    expect(await readerWith({ item: "not_found" }).read()).toBe("gone");
    expect(
      await readerWith({ item: "not_found", repository: status(404) }).read(),
    ).toBe("unknown");
  });

  test("an issue transferred to another repository is gone; one of a renamed repository is not", async () => {
    const transferred = readerWith({ item: "transferred" });
    expect(await transferred.read()).toBe("gone");
    expect(transferred.asked).toEqual(["issue"]);
    expect(await readerWith({ item: "renamed" }).read()).toBe("renamed");
  });

  test("at any of its reads, an error, a rate limit, no access, no token or a late answer is unknown", async () => {
    const failures = [
      status(401),
      status(403),
      status(429),
      status(502),
      new GitHubCallError("read", null, null),
    ];
    const absent = { item: "not_found" } as const;
    for (const github of [
      ...failures.map((item) => ({ item })),
      ...failures.map((pull) => ({ ...absent, pull })),
      ...failures.map((repository) => ({ ...absent, repository })),
      ...[null, new Error("no token")].flatMap((refused) => [
        { noGrant: { issue: refused } },
        { ...absent, noGrant: { pull_request: refused } },
      ]),
      { hang: true },
    ]) {
      expect(await readerWith(github).read()).toBe("unknown");
    }
  });

  test("a past task reads from Werft's records, in the agent's workspace: present, or gone", async () => {
    const task = (taskId: string) =>
      lookAroundTargetKey("tasks", { kind: "task", taskId });
    const { read, asked } = readerWith({ tasks: [TASK] });
    expect(await read(task(TASK))).toBe("open");
    expect(await read(task(crypto.randomUUID()))).toBe("gone");
    expect(await read(task("not-an-id"))).toBe("gone");
    expect(asked).toEqual([]);
  });

  test("a workflow, a connector's item, or a place the routine no longer has is unchecked", async () => {
    const { read, asked } = readerWith({});
    expect(
      await read(lookAroundTargetKey("ci", { kind: "workflow", name: "ci" })),
    ).toBe("unchecked");
    expect(
      await read(
        lookAroundTargetKey("mcp", { kind: "connector_item", id: "T-1" }),
      ),
    ).toBe("unchecked");
    expect(
      await read(lookAroundTargetKey("gone", { kind: "issue", number: 7 })),
    ).toBe("unchecked");
    expect(asked).toEqual([]);
  });
});

describe("what a target read now says of its open proposal", () => {
  const cases: [
    "open" | "closed" | null,
    LookAroundTargetReading,
    ReturnType<typeof lookAroundTargetVerdict>,
  ][] = [
    ["open", "gone", { kind: "withdraw", reason: "target_gone" }],
    [null, "gone", { kind: "withdraw", reason: "target_gone" }],
    ["open", "closed", { kind: "withdraw", reason: "target_closed" }],
    ["closed", "closed", { kind: "keep" }],
    [null, "closed", { kind: "keep" }],
    ["open", "open", { kind: "keep" }],
    ["closed", "open", { kind: "keep" }],
    ["open", "renamed", { kind: "keep" }],
    ["open", "unchecked", { kind: "keep" }],
    ["open", "unknown", { kind: "unknown" }],
  ];
  for (const [proposed, now, verdict] of cases) {
    test(`proposed ${proposed ?? "unread"}, now ${now}: ${verdict.kind}`, () => {
      expect(lookAroundTargetVerdict(proposed, now)).toEqual(verdict);
    });
  }
});
