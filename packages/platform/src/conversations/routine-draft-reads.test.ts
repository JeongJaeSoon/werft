import { expect, test } from "bun:test";
import {
  type GitHubConversationReadKind,
  GitHubGateError,
} from "../github/ports/github-gate.ts";
import { withDraftUnread } from "./routine-draft-reads.ts";

const AGENT = { workspaceId: "w1", agentId: "a1" };
const place = (kind: "code" | "issues" | "ci") => ({
  kind,
  repositoryId: "r1",
  name: "acme/app",
});
const gateThat = (
  answer: (kind: GitHubConversationReadKind) => Promise<unknown>,
) => ({
  conversationRead: (read: {
    workspaceId: string;
    agentId: string;
    repositoryId: string;
    kind: GitHubConversationReadKind;
  }) => {
    expect(read).toMatchObject({ ...AGENT, repositoryId: "r1" });
    return answer(read.kind) as Promise<never>;
  },
});
const refusing = (
  code: "app_permission_missing" | "feature_off" | "over_workspace_ceiling",
  ...kinds: GitHubConversationReadKind[]
) =>
  gateThat(async (kind) => {
    if (kinds.includes(kind)) throw new GitHubGateError(code, null);
    return null;
  });

test("a place says which permissions the App lacks for it, and one that can be read says nothing", async () => {
  const sources = [place("code"), place("issues"), place("ci")];
  const said = await withDraftUnread(
    refusing("app_permission_missing", "issue", "ci_status"),
    AGENT,
    sources,
  );
  expect(said).toEqual([
    place("code"),
    { ...place("issues"), unread: { lacks: ["Issues"] } },
    { ...place("ci"), unread: { lacks: ["Checks"] } },
  ]);
  expect(
    await withDraftUnread(
      refusing(
        "app_permission_missing",
        "tree",
        "issue",
        "pull_request",
        "ci_log",
        "ci_status",
      ),
      AGENT,
      sources,
    ),
  ).toMatchObject([
    { unread: { lacks: ["Contents"] } },
    { unread: { lacks: ["Issues", "Pull requests"] } },
    { unread: { lacks: ["Actions"] } },
  ]);
});

test.each(["feature_off", "over_workspace_ceiling"] as const)(
  "CI reads refused as %s are turned off",
  async (code) => {
    expect(
      await withDraftUnread(refusing(code, "ci_log", "ci_status"), AGENT, [
        place("ci"),
      ]),
    ).toEqual([{ ...place("ci"), unread: "turned_off" }]);
  },
);

test("a GitHub that fails or does not answer in time leaves the draft as it is, as does a place that is none of GitHub's", async () => {
  const sources = [
    place("issues"),
    { kind: "connector" as const, serverId: "m1", name: "tracker" },
  ];
  const down = gateThat(() => Promise.reject(new Error("down")));
  expect(await withDraftUnread(down, AGENT, sources)).toEqual(sources);
  const silent = gateThat(() => new Promise(() => {}));
  expect(await withDraftUnread(silent, AGENT, sources, 20)).toEqual(sources);
});

/** Refuses `issue` for want of a permission; the other reads get a token. */
const lacksIssues = (getRepository: () => Promise<unknown>) =>
  gateThat(async (kind) => {
    if (kind === "issue") {
      throw new GitHubGateError("app_permission_missing", null);
    }
    return { api: { getRepository } };
  });
const LACKS_ISSUES = [{ ...place("issues"), unread: { lacks: ["Issues"] } }];

test.each([
  [
    "public says nothing of it",
    async () => ({ private: false }),
    [place("issues")],
  ],
  ["private says it", async () => ({ private: true }), LACKS_ISSUES],
  [
    "GitHub would not tell of says it",
    () => Promise.reject(new Error("down")),
    LACKS_ISSUES,
  ],
  [
    "GitHub did not tell of in time says it",
    () => new Promise(() => {}),
    LACKS_ISSUES,
  ],
] as const)(
  "a missing permission on a repository %s",
  async (_what, getRepository, expected) => {
    expect(
      await withDraftUnread(
        lacksIssues(getRepository),
        AGENT,
        [place("issues")],
        50,
      ),
    ).toEqual([...expected]);
  },
);

test("CI turned off is said of a public repository too", async () => {
  const gate = gateThat(async (kind) => {
    if (kind === "ci_log" || kind === "ci_status") {
      throw new GitHubGateError("feature_off", null);
    }
    return { api: { getRepository: async () => ({ private: false }) } };
  });
  expect(await withDraftUnread(gate, AGENT, [place("ci")])).toEqual([
    { ...place("ci"), unread: "turned_off" },
  ]);
});
