import { describe, expect, test } from "bun:test";
import { IMAGE_GIT_AUTHOR } from "@werft-ai/contracts";
import type {
  GitHubApi,
  GitHubTextEdits,
  GitHubTimelineEntry,
} from "../action/ports/github-api.ts";
import { GitHubCallError } from "../github/ports/github-gate.ts";
import { lookAroundChangeReader } from "./look-around-target-change.ts";
import {
  LOOK_AROUND_CHANGE_UNREAD,
  lookAroundTargetKey,
} from "./look-around-targets.ts";

const APPS = [
  { appId: 11, slug: "acme-werft" },
  { appId: 12, slug: "acme-werft-reviewer" },
];
const BOT = { login: "acme-werft[bot]", isBot: true };
const PERSON = { login: "octocat", isBot: false };
const BOT_EMAIL = "11+acme-werft[bot]@users.noreply.github.com";
const PERSON_EMAIL = "1+octocat@users.noreply.github.com";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 9, minute));

const entry = (
  minute: number,
  over: Partial<GitHubTimelineEntry> = {},
): GitHubTimelineEntry => ({
  event: "commented",
  at: at(minute),
  actor: PERSON,
  appId: null,
  key: `entry-${minute}`,
  email: null,
  editable: null,
  ...over,
});
const byApp = (minute: number, event = "commented") =>
  entry(minute, { event, actor: BOT });
const commit = (key: string, email: string) =>
  entry(0, { event: "committed", at: null, actor: null, key, email });
const edits = (
  latest: GitHubTextEdits["latest"],
  total = latest.length,
): GitHubTextEdits => ({ id: "text", latest, total });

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
  edits?: { texts?: GitHubTextEdits[]; whole?: boolean } | Error;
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
          async listItemEdits(number: number, ids: string[]) {
            asked.push(["edits", number, ...ids].join(" "));
            if (options.edits instanceof Error) throw options.edits;
            return { texts: [], whole: true, ...options.edits };
          },
        } as unknown as GitHubApi;
        return {
          repo: { owner: "o", name: "r" },
          permissions: {},
          api,
          unit: async () => "unit-1",
        };
      },
    },
    apps: async (workspaceId) => (workspaceId === "ws-1" ? APPS : []),
    timeoutMs: 50,
  });
  return { read: (target = ISSUE) => read(SCOPE, target), asked };
}
const changeOf = (...entries: GitHubTimelineEntry[]) =>
  reader({ pages: [entries] }).read();
const known = (when: number | Date) => ({ at: Number(when), undated: "" });

describe("lookAroundChangeReader", () => {
  test.each([
    ["its comment", byApp(5)],
    ["its pull request naming the issue", byApp(5, "cross-referenced")],
    ["its closing it", byApp(5, "closed")],
    ["its label", byApp(5, "labeled")],
    ["its review request", byApp(5, "review_requested")],
    ["its commit", commit("c0ffee", BOT_EMAIL)],
    [
      "its commit under the name an agent has with no App's",
      commit("c0ffee", IMAGE_GIT_AUTHOR.email),
    ],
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
    expect(await changeOf(made)).toEqual(known(0));
    // Whichever came first, the person's change is the last one.
    expect(await changeOf(entry(1), made)).toEqual(known(at(1)));
    expect(await changeOf(made, entry(9))).toEqual(known(at(9)));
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
    expect(await changeOf(made)).toEqual(known(at(5)));
    expect(await changeOf(made, byApp(9))).toEqual(known(at(5)));
  });

  test("being named or subscribed is no change", async () => {
    expect(
      await changeOf(
        ...["mentioned", "subscribed", "unsubscribed"].map((event) =>
          entry(5, { event }),
        ),
      ),
    ).toEqual(known(0));
  });

  test("a commit by anyone else is a change of no certain time, one mark for the same ones in any order", async () => {
    const mark = async (...entries: GitHubTimelineEntry[]) => {
      const { at: when, undated } = await changeOf(entry(1), ...entries);
      expect(when).toBe(at(1).getTime());
      return undated;
    };
    const one = commit("aaaa", PERSON_EMAIL);
    const two = commit("bbbb", "someone@example.com");
    const first = await mark(one);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await mark(one, byApp(9), commit("cccc", BOT_EMAIL))).toBe(
      first as string,
    );
    const both = await mark(one, two);
    expect(both).not.toBe(first as string);
    expect(await mark(two, one)).toBe(both as string);
  });

  test("an entry of a kind not known yet is a change, of no certain time when it tells none", async () => {
    const made = { event: "of a new kind", actor: null, key: "node" };
    expect(await changeOf(entry(5, made))).toEqual(known(at(5)));
    const { at: when, undated } = await changeOf(
      entry(5, { ...made, at: null }),
    );
    expect(when).toBe(0);
    expect(undated).toMatch(/^[0-9a-f]{64}$/);
  });

  test("an edit is its editor's, whoever wrote the words", async () => {
    const edited = (...texts: GitHubTextEdits[]) =>
      reader({
        pages: [[entry(1), { ...byApp(2), editable: "node-2" }]],
        edits: { texts },
      });
    const person = { at: at(8), editor: PERSON };
    const own = { at: at(9), editor: BOT };
    const { read, asked } = edited(edits([own, person]));
    expect(await read()).toEqual(known(at(8)));
    expect(asked).toEqual(["issue 7 1", "edits 7 node-2"]);
    expect(await edited(edits([own])).read()).toEqual(known(at(1)));
    expect(await edited(edits([{ at: at(7), editor: null }])).read()).toEqual(
      known(at(7)),
    );
  });

  test("edits past the ones read, all the App's own, may hold someone else's", async () => {
    const own = { at: at(9), editor: BOT };
    const markAt = async (total: number) => {
      const read = reader({ edits: { texts: [edits([own], total)] } });
      return (await read.read()).undated;
    };
    expect(await markAt(1)).toBe("");
    expect(await markAt(2)).toMatch(/^[0-9a-f]{64}$/);
    expect(await markAt(3)).not.toBe(await markAt(2));
    // Theirs is in the ones read: its time is known.
    const theirs = edits([own, { at: at(8), editor: PERSON }], 30);
    expect(await reader({ edits: { texts: [theirs] } }).read()).toEqual(
      known(at(8)),
    );
  });

  test("a long timeline is read whole, up to its newest five pages: past those something may have changed unread", async () => {
    const page = [byApp(5)];
    const whole = reader({ pages: [[entry(3)], page, [entry(2)], page, page] });
    expect(await whole.read()).toEqual(known(at(3)));
    expect([...whole.asked].sort()).toEqual([
      "edits 7",
      ...[1, 2, 3, 4, 5].map((n) => `issue 7 ${n}`),
    ]);
    const longer = reader({
      pages: [page, page, page, [entry(2)], page, page, page],
    });
    expect(await longer.read()).toEqual({
      at: at(2).getTime(),
      undated: null,
    });
    expect(longer.asked).toHaveLength(7);
  });

  test("comments on lines past the ones read may have changed unread", async () => {
    expect(
      await reader({ pages: [[entry(4)]], edits: { whole: false } }).read(),
    ).toEqual({ at: at(4).getTime(), undated: null });
  });

  test("one the issues read does not find is read as a pull request", async () => {
    const notFound = new GitHubCallError("read", 404, null);
    const { read, asked } = reader({
      pages: [[entry(4)]],
      failing: { issue: notFound },
    });
    expect(await read()).toEqual(known(at(4)));
    expect(asked).toEqual(["issue 7 1", "pull_request 7 1", "edits 7"]);
    expect(
      await reader({
        failing: { issue: notFound, pull_request: notFound },
      }).read(),
    ).toEqual(LOOK_AROUND_CHANGE_UNREAD);
  });

  test("an error, a rate limit, no access and a late answer are unread, never no change", async () => {
    for (const options of [
      { failing: { issue: new GitHubCallError("read", 502, null) } },
      { failing: { issue: new GitHubCallError("read", 429, null) } },
      { failing: { issue: null } },
      { edits: new GitHubCallError("read", 502, null) },
      { edits: new GitHubCallError("read", 404, null) },
      { hang: true },
    ]) {
      expect(await reader(options).read()).toEqual(LOOK_AROUND_CHANGE_UNREAD);
    }
  });

  test("a target of no repository, or of a place the routine no longer has, is unread and asks GitHub nothing", async () => {
    const { read, asked } = reader({});
    for (const target of [
      lookAroundTargetKey("tasks", { kind: "task", taskId: "t-1" }),
      lookAroundTargetKey("gone", { kind: "issue", number: 7 }),
      lookAroundTargetKey("issues", { kind: "workflow", name: "ci" }),
    ]) {
      expect(await read(target)).toEqual(LOOK_AROUND_CHANGE_UNREAD);
    }
    expect(asked).toEqual([]);
  });
});
