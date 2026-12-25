import { describe, expect, test } from "bun:test";
import type {
  GitHubApi,
  GitHubTimelineEntry,
} from "../action/ports/github-api.ts";
import { GitHubCallError } from "../github/ports/github-gate.ts";
import { lookAroundChangeReader } from "./look-around-target-change.ts";
import { lookAroundTargetKey } from "./look-around-targets.ts";

const APPS = [
  { appId: 11, slug: "acme-werft" },
  { appId: 12, slug: "acme-werft-reviewer" },
];
const BOT = { login: "acme-werft[bot]", isBot: true };
const PERSON = { login: "octocat", isBot: false };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 9, minute));

const entry = (
  minute: number,
  over: Partial<GitHubTimelineEntry> = {},
): GitHubTimelineEntry => ({
  event: "commented",
  at: at(minute),
  actor: PERSON,
  appId: null,
  authorEmail: null,
  ...over,
});
const byApp = (minute: number, event = "commented") =>
  entry(minute, { event, actor: BOT });
const commit = (minute: number, authorEmail: string) =>
  entry(minute, { event: "committed", actor: null, authorEmail });

const SCOPE = {
  workspaceId: "ws-1",
  agentId: "agent-1",
  sources: [
    { id: "issues", kind: "issues" as const, repositoryId: "repo-1" },
    { id: "tasks", kind: "past_tasks" as const },
  ],
};
const ISSUE = lookAroundTargetKey("issues", { kind: "issue", number: 7 });

function reader(options: {
  /** Oldest page first. */
  pages?: GitHubTimelineEntry[][];
  /** What a read of the kind fails with; null: no grant for it. */
  failing?: Partial<Record<string, Error | null>>;
  hang?: boolean;
}) {
  const pages = options.pages ?? [[]];
  const asked: string[] = [];
  const read = lookAroundChangeReader({
    github: {
      async conversationRead({ kind, ...ask }) {
        expect(ask).toEqual({
          workspaceId: "ws-1",
          agentId: "agent-1",
          repositoryId: "repo-1",
        });
        const failing = options.failing?.[kind];
        if (failing === null) return null;
        const api = {
          async listItemTimeline(number: number, page: number) {
            asked.push(`${kind} ${number} ${page}`);
            if (options.hang) return new Promise<never>(() => {});
            if (failing) throw failing;
            return { entries: pages[page - 1], lastPage: pages.length };
          },
        } as unknown as GitHubApi;
        return { repo: { owner: "o", name: "r" }, permissions: {}, api };
      },
    },
    apps: async (workspaceId) => (workspaceId === "ws-1" ? APPS : []),
    timeoutMs: 50,
  });
  return { read: (target = ISSUE) => read(SCOPE, target), asked };
}
const changeOf = (...entries: GitHubTimelineEntry[]) =>
  reader({ pages: [entries] }).read();

describe("lookAroundChangeReader", () => {
  test.each([
    ["its comment", byApp(5)],
    ["its pull request naming the issue", byApp(5, "cross-referenced")],
    ["its closing it", byApp(5, "closed")],
    ["its label", byApp(5, "labeled")],
    ["its review request", byApp(5, "review_requested")],
    ["its commit", commit(5, "11+acme-werft[bot]@users.noreply.github.com")],
    [
      "the reviewer App's review",
      entry(5, {
        event: "reviewed",
        actor: { login: "acme-werft-reviewer[bot]", isBot: true },
      }),
    ],
    [
      "a comment of the App under a name it has since",
      entry(5, { actor: { login: "renamed[bot]", isBot: true }, appId: 11 }),
    ],
  ])("what the workspace's App did is no change: %s", async (_what, made) => {
    expect(await changeOf(made)).toBe(0);
    // Whichever came first, the person's change is the last one.
    expect(await changeOf(entry(1), made)).toBe(at(1).getTime());
    expect(await changeOf(made, entry(9))).toBe(at(9).getTime());
  });

  test.each([
    ["a person's comment", entry(5)],
    ["a person's label", entry(5, { event: "labeled" })],
    ["a person's closing it", entry(5, { event: "closed" })],
    ["a person's link to it", entry(5, { event: "cross-referenced" })],
    [
      "what a person did through the App with their own account",
      entry(5, { appId: 11 }),
    ],
    ["a person's commit", commit(5, "1+octocat@users.noreply.github.com")],
    [
      "another App's comment",
      entry(5, { actor: { login: "ci[bot]", isBot: true }, appId: 99 }),
    ],
    [
      "a person named as the App is",
      entry(5, { actor: { login: "acme-werft[bot]", isBot: false } }),
    ],
    [
      "a change by an account GitHub no longer names",
      entry(5, { actor: null }),
    ],
  ])("counts %s", async (_what, made) => {
    expect(await changeOf(made)).toBe(at(5).getTime());
    expect(await changeOf(made, byApp(9))).toBe(at(5).getTime());
  });

  test("being named or subscribed is no change", async () => {
    expect(
      await changeOf(
        ...["mentioned", "subscribed", "unsubscribed"].map((event) =>
          entry(5, { event }),
        ),
      ),
    ).toBe(0);
  });

  test("a person's comment edited after a later one is the last change", async () => {
    expect(await changeOf(entry(8), entry(3))).toBe(at(8).getTime());
  });

  test("a long timeline is read from its newest page back, up to the page with a change, five at most", async () => {
    const page = [byApp(5)];
    const near = reader({ pages: [[entry(1)], [entry(2)], page, page] });
    expect(await near.read()).toBe(at(2).getTime());
    expect(near.asked).toEqual([
      "issue 7 1",
      "issue 7 4",
      "issue 7 3",
      "issue 7 2",
    ]);
    const all = reader({ pages: [page, page, page, page, page] });
    expect(await all.read()).toBe(0);
    const longer = reader({
      pages: [[entry(1)], page, page, page, page, page],
    });
    expect(await longer.read()).toBeNull();
    expect(longer.asked).toHaveLength(6);
  });

  test("one the issues read does not find is read as a pull request", async () => {
    const notFound = new GitHubCallError("read", 404, null);
    const { read, asked } = reader({
      pages: [[entry(4)]],
      failing: { issue: notFound },
    });
    expect(await read()).toBe(at(4).getTime());
    expect(asked).toEqual(["issue 7 1", "pull_request 7 1"]);
    expect(
      await reader({
        failing: { issue: notFound, pull_request: notFound },
      }).read(),
    ).toBeNull();
  });

  test("an error, a rate limit, no access and a late answer are unread, never no change", async () => {
    for (const options of [
      { failing: { issue: new GitHubCallError("read", 502, null) } },
      { failing: { issue: new GitHubCallError("read", 429, null) } },
      { failing: { issue: null } },
      { hang: true },
    ]) {
      expect(await reader(options).read()).toBeNull();
    }
  });

  test("a target of no repository, or of a place the routine no longer has, is unread and asks GitHub nothing", async () => {
    const { read, asked } = reader({});
    for (const target of [
      lookAroundTargetKey("tasks", { kind: "task", taskId: "t-1" }),
      lookAroundTargetKey("gone", { kind: "issue", number: 7 }),
      lookAroundTargetKey("issues", { kind: "workflow", name: "ci" }),
    ]) {
      expect(await read(target)).toBeNull();
    }
    expect(asked).toEqual([]);
  });
});
