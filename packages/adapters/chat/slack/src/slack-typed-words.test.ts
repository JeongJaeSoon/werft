import { describe, expect, test } from "bun:test";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import { SLACK_TEXT_MAX } from "./slack-outbox-render.ts";

const row = (over: Partial<SurfaceOutboxClaim>): SurfaceOutboxClaim => ({
  id: "outbox-1",
  claimToken: crypto.randomUUID(),
  workspaceId: "workspace-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "installation-1",
  kind: "input_mirror",
  channelId: "D0PERSON",
  threadTs: "",
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body: { text: "hi", sender: { username: "Ada (web)" } },
  dedupeKey: "input_mirror:1",
  attempts: 1,
  ...over,
});

/** The bodies of the posts Slack is sent for the row, each answered in turn. */
async function posted(
  over: Partial<SurfaceOutboxClaim>,
  answers: object[] = [{ ok: true, ts: "200.000200" }],
) {
  const bodies: Record<string, unknown>[] = [];
  const claim = row(over);
  const outcome = await createRowDelivery({
    slack: createSlackBotApi({
      apiUrl: "https://slack.example/api",
      fetch: (async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json(answers[bodies.length - 1] ?? { ok: false });
      }) as unknown as typeof fetch,
    }),
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
  }).direct({ row: claim, attempts: 1, begin: async () => true });
  return { outcome, bodies };
}

const CALLS = [
  "<!channel>",
  "<!here|here>",
  "<!subteam^S0ONCALL>",
  "<@U0SOMEONE>",
  "@channel",
  "@here",
];

describe("what a person typed on the web, posted in their DM", () => {
  test.each([
    ["at the top", { kind: "input_mirror", threadTs: "" }],
    ["in a thread", { kind: "instruction", threadTs: "100.000100" }],
  ] as const)("%s it stands as written and calls no one", async (_, place) => {
    const typed = [
      ...CALLS,
      "*별표* _밑줄_ ~물결~ `<!here>` **굵게**",
      "> 인용 <https://example.test|링크> a && b &lt;",
      "| a | b |\n| --- | --- |\n| 1 | 2 |",
    ].join("\n");
    const { outcome, bodies } = await posted({
      ...place,
      body: { text: typed, sender: { username: "Ada (web)" } },
    });
    expect(outcome.kind).toBe("sent");
    const [post] = bodies;
    // Slack reads no mark-up and links no name, and nothing it could still
    // read is left in brackets.
    expect(post).toMatchObject({ mrkdwn: false, link_names: false });
    expect(post).not.toHaveProperty("blocks");
    expect(post?.text).not.toMatch(/[<>]/);
    expect(unescapeSlackText(String(post?.text))).toBe(typed);
  });

  test("refused the person's name, it goes as the app with the name first and the words as written", async () => {
    const { bodies } = await posted(
      { body: { text: "*a* <!here>", sender: { username: "Ada (web)" } } },
      [
        { ok: false, error: "missing_scope" },
        { ok: true, ts: "200.000200" },
      ],
    );
    expect(bodies.map(({ text, mrkdwn }) => [text, mrkdwn])).toEqual([
      ["*a* &lt;!here&gt;", false],
      ["Ada (web)\n*a* &lt;!here&gt;", false],
    ]);
  });

  test("a longer one than a post holds is cut between characters, and says so", async () => {
    for (const unit of ["<", "&", "😀", "가"]) {
      for (const lead of ["", "a", "ab", "abc"]) {
        const typed = lead + unit.repeat(SLACK_TEXT_MAX + 1);
        const { bodies } = await posted({
          body: {
            text: typed,
            locale: "ko",
            sender: { username: "Ada (web)" },
          },
        });
        const text = String(bodies[0]?.text);
        expect(text.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
        const [kept = "", said] = unescapeSlackText(text).split("…\n\n");
        expect(typed.startsWith(kept)).toBe(true);
        expect(kept.length % unit.length).toBe(lead.length % unit.length);
        expect(said).toBe("글이 길어 앞부분만 올렸습니다.");
      }
    }
  });

  test("in a channel a group is still not named, and mark-up is read", async () => {
    const { bodies } = await posted({
      kind: "instruction",
      channelId: "C0OPS",
      threadTs: "100.000100",
      body: { text: "*a* <!here> b", sender: { username: "Ada (web)" } },
    });
    expect(bodies[0]?.text).not.toContain("here");
    expect(bodies[0]).not.toHaveProperty("mrkdwn");
  });
});
