import { describe, expect, test } from "bun:test";
import * as settings from "../testing/settings.ts";
import {
  BOT_USER,
  CHANNEL,
  MEMBER,
  slackAgentStage,
} from "./test-support/agent-stage.ts";

// A reply that answers what the agent asked back, taken by the Slack role's
// own handler over the real stores beside a mention by the same person: the
// one starts, and is refused, wherever the other is.

const { slack, client, agentInSlack } = slackAgentStage(settings);
type Agent = Awaited<ReturnType<typeof agentInSlack>>;

const at = (second: number) => `${second}.000100`;
/** A word in the thread that began at `second`. */
const mention = (second: number, user: string) => ({
  type: "app_mention",
  channel: CHANNEL,
  user,
  ts: at(second + 2),
  thread_ts: at(second),
  text: `<@${BOT_USER}> acme/web`,
});
const answer = (second: number, user: string) => ({
  ...mention(second, user),
  answered: {
    posts: [
      { ts: at(second), own: false, text: "every morning at 10" },
      { ts: at(second + 1), own: true, text: "Which repository?" },
    ],
  },
});

const FROM: [string, string, boolean, (a: Agent) => unknown][] = [
  ["a member", MEMBER, true, () => {}],
  ["an account linked to no one", "U0STRANGER", false, () => {}],
  ["a member who may not use the agent now", MEMBER, false, (a) => a.narrow()],
  [
    "a person whose membership ended",
    MEMBER,
    false,
    (a) =>
      client().query("DELETE FROM memberships WHERE user_id = $1", [
        a.memberId,
      ]),
  ],
  [
    "someone of another organization",
    "U0ELSEWHERE",
    false,
    () => slack.users.set("U0ELSEWHERE", { teamId: "T0ELSEWHERE" }),
  ],
  [
    "a guest",
    "U0GUEST",
    false,
    () => slack.users.set("U0GUEST", { isRestricted: true }),
  ],
  ["a member, the agent stopped", MEMBER, false, (a) => a.stop()],
  ["a member, the workspace stopped", MEMBER, false, (a) => a.stopWorkspace()],
  [
    "a member, the channel turned off",
    MEMBER,
    false,
    () => client().query("UPDATE surface_bindings SET mode = 'off'"),
  ],
];

describe("an answer to what the agent asked back", () => {
  test.each(FROM)(
    "from %s is taken as their mention is",
    async (_who, user, starts, prepare) => {
      const a = await agentInSlack();
      await prepare(a);
      const taken = async (event: Record<string, unknown>) => {
        await client().query("TRUNCATE slack_outbox CASCADE");
        const before = (await a.turns()) ?? 0;
        await a.takes(event);
        return {
          turns: ((await a.turns()) ?? 0) - before,
          told: (await a.sent()).map(({ to, text }) => ({ to, text })),
        };
      };
      const mentioned = await taken(mention(100, user));
      expect(mentioned.turns).toBe(starts ? 1 : 0);
      expect(await taken(answer(200, user))).toEqual(mentioned);
    },
  );

  test("is a turn of its writer's own, told where they first asked", async () => {
    const a = await agentInSlack();
    await a.takes(answer(200, MEMBER));
    const { rows } = await client().query(
      `SELECT t.requester_kind, t.requester_id, t.slack_subject ->> 'slackUserId' AS slack_user,
         t.slack_subject ->> 'firstAskedTs' AS first_asked, e.ts, e.kind
       FROM conversation_turns t
       JOIN conversation_engagements e ON e.conversation_turn_id = t.id
       WHERE t.agent_id = $1`,
      [a.agentId],
    );
    expect(rows).toEqual([
      {
        requester_kind: "user",
        requester_id: a.memberId,
        slack_user: MEMBER,
        first_asked: at(200),
        ts: at(202),
        kind: "mention",
      },
    ]);
  });
});
