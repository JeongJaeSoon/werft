// What Slack says of a turn its agent's budget refused is judged by the
// channel the line goes to: the thread the work came from for what was asked
// there, else the code channel the work moved to.
import { afterEach, expect, test } from "bun:test";
import {
  type SessionId,
  SLACK_NOTICE_MESSAGES,
  slackPublicLineText,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  CODE,
  type CodeChannelHandoffs,
  codeChannelHandoffs,
  ORIGIN,
} from "../testing/code-channel-handoffs.ts";
import { endLastTurn } from "../testing/handoffs.ts";

const { budgetUntold, agentUnavailable } = SLACK_NOTICE_MESSAGES.en;
/** Each refusal, with all that is said of it to whom no reason is told. */
const REFUSALS = [
  ["too little left", { budget_held: true }, budgetUntold],
  ["a budget of $0", { budget_zero: true }, agentUnavailable],
] as const;

let c: CodeChannelHandoffs;
afterEach(() => c.close());

/** Work whose first turn was answered, moved to the code channel or not. */
async function work(moves: boolean): Promise<SessionId> {
  const { sessionId } = await c.begun();
  await c.ends(sessionId, "I will look.");
  await c.pass();
  if (moves) await c.moved(sessionId);
  return sessionId;
}

const sharedNow = (channel: string) =>
  c.sql(
    `UPDATE surface_bindings SET external_shared = true,
       external_shared_at = now() WHERE external_surface_id = $1`,
    channel,
  );

/** What is posted of a turn asked in `channel` that the budget refused. */
async function refusedIn(
  sessionId: SessionId,
  channel: string,
  refusal: object,
): Promise<{ channel: string; text: string }[]> {
  await c.writes(sessionId, channel);
  await endLastTurn(c.w.db, sessionId, "failed");
  await c.sql(
    `INSERT INTO events (session_id, turn_id, attempt_id, source_sequence,
       type, payload)
     SELECT session_id, id, attempt_id, 900, 'error', $2::jsonb
     FROM turns WHERE session_id = $1 ORDER BY sequence DESC LIMIT 1`,
    sessionId,
    JSON.stringify({
      code: "BUDGET_EXCEEDED",
      budget_owner: "agent",
      message: "refused",
      ...refusal,
    }),
  );
  return (await c.pass())
    .filter(({ kind }) => kind === "failure_notice" || kind === "notice")
    .filter(
      ({ text }) => text !== slackPublicLineText("en", "requestUnanswered"),
    )
    .map(({ channel: at, text }) => ({ channel: at, text }));
}

for (const [name, refusal, untold] of REFUSALS) {
  test.each([
    ["neither channel is shared", null, true],
    ["the first channel is shared", ORIGIN, false],
    ["the code channel is shared", CODE, true],
  ] as const)(
    `${name}, asked in the first thread while %s: moved work is told what work that stayed is`,
    async (_name, shared, told) => {
      c = await codeChannelHandoffs(await migratedPGlite(), "public_channel");
      const [stayed, moved] = [await work(false), await work(true)];
      if (shared !== null) await sharedNow(shared);
      const plain = await refusedIn(stayed, ORIGIN, refusal);
      expect(plain).toHaveLength(1);
      expect(plain[0]?.channel).toBe(ORIGIN);
      expect(plain[0]?.text.includes(untold)).toBe(!told);
      expect(await refusedIn(moved, ORIGIN, refusal)).toEqual(plain);
    },
  );

  test.each([
    ["the first channel is shared", ORIGIN, true],
    ["the code channel is shared", CODE, false],
  ] as const)(
    `${name}, asked in the code channel while %s: the code channel decides`,
    async (_name, shared, told) => {
      c = await codeChannelHandoffs(await migratedPGlite(), "public_channel");
      const moved = await work(true);
      await sharedNow(shared);
      const said = await refusedIn(moved, CODE, refusal);
      expect(said).toHaveLength(1);
      expect(said[0]?.channel).toBe(CODE);
      expect(said[0]?.text.includes(untold)).toBe(!told);
    },
  );
}
