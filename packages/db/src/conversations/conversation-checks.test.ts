import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";

let client: PGlite;

beforeAll(async () => {
  client = await migratedPGlite();
});

afterAll(() => client.close());

/** Whether the table's CHECK holds of a row with these values. */
async function holds(constraint: string, row: Record<string, unknown>) {
  const { rows } = await client.query<{ def: string }>(
    `SELECT pg_get_expr(conbin, conrelid) AS def FROM pg_constraint
     WHERE conname = $1`,
    [constraint],
  );
  const columns = Object.keys(row).map((name, index) => {
    const type = /(?<!channel)_id$/.test(name)
      ? "uuid"
      : name.endsWith("_draft") || name === "body"
        ? "jsonb"
        : "text";
    return `$${index + 1}::${type} AS ${name}`;
  });
  const read = await client.query<{ ok: boolean | null }>(
    `SELECT (${rows[0]?.def}) AS ok FROM (SELECT ${columns.join(", ")}) row`,
    Object.values(row),
  );
  // A CHECK refuses a row only when its expression is false.
  return read.rows[0]?.ok !== false;
}

describe("each CHECK takes the values every feature writes", () => {
  test("a turn's decision", async () => {
    for (const decision of [
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
      "propose_task",
      "introduce",
      "propose_routine",
    ]) {
      expect(
        await holds("conversation_turns_decision_check", { decision }),
        decision,
      ).toBe(true);
    }
    expect(
      await holds("conversation_turns_decision_check", { decision: "other" }),
    ).toBe(false);
  });

  test("what became of a turn's task or routine", async () => {
    const effect = (decision: string, task_effect: string) =>
      holds("conversation_turns_task_check", {
        task_draft: null,
        decision,
        routed_session_id: task_effect === "routed" ? randomUUID() : null,
        task_effect,
      });
    for (const [decision, effects] of Object.entries({
      spawn_task: ["opened", "refused", "failed", "voided"],
      route_to_task: ["routed", "refused", "failed", "voided"],
      propose_task: [
        "proposed",
        "open_proposal",
        "open_work",
        "expired_without_new_signal",
        "rollout_not_on",
        "no_thread",
        "channel_mention_only",
        "muted",
      ],
      propose_routine: ["proposed", "no_run_left", "no_thread", "muted"],
    })) {
      for (const one of effects) {
        expect(await effect(decision, one), `${decision} ${one}`).toBe(true);
      }
    }
    expect(await effect("propose_routine", "open_work")).toBe(false);
    expect(await effect("spawn_task", "proposed")).toBe(false);
  });

  test("a routine draft is kept with its decision and with no other", async () => {
    const routine = (routine_draft: string | null, decision: string) =>
      holds("conversation_turns_routine_check", { routine_draft, decision });
    expect(await routine("{}", "propose_routine")).toBe(true);
    expect(await routine(null, "reply")).toBe(true);
    expect(await routine(null, "propose_routine")).toBe(false);
    expect(await routine("{}", "reply")).toBe(false);
  });

  test("the outbox's kinds, and which may go to a person", async () => {
    for (const kind of [
      "instruction",
      "reply",
      "notice",
      "failure_notice",
      "input_notice",
      "welcome",
      "action_notice",
      "model_notice",
      "input_mirror",
      "channel_notice",
      "progress",
      "reaction",
      "conversation_reply",
      "emergency_stop_notice",
      "approval_dm",
      "task_proposal",
      "routine_notice",
      "channel_introduction",
      "publish_notice",
      "channel_scope_notice",
      "agent_admin_dm",
      "routine_proposal",
      "listen_change",
      "publish_dm",
    ]) {
      expect(await holds("slack_outbox_kind_check", { kind }), kind).toBe(true);
    }
    expect(await holds("slack_outbox_kind_check", { kind: "other" })).toBe(
      false,
    );
    const toPerson = (kind: string) =>
      holds("slack_outbox_channel_check", { channel_id: "U0PERSON", kind });
    for (const kind of [
      "model_notice",
      "approval_dm",
      "agent_admin_dm",
      "publish_dm",
    ]) {
      expect(await toPerson(kind), kind).toBe(true);
    }
    expect(await toPerson("reply")).toBe(false);
  });

  test("which posts name a turn, and where they go", async () => {
    const post = (
      kind: string,
      conversation_turn_id: string | null,
      thread_ts: string,
      body = "{}",
    ) =>
      holds("slack_outbox_conversation_reply_check", {
        kind,
        conversation_turn_id,
        session_id: null,
        session_link_id: null,
        thread_ts,
        body,
      });
    for (const kind of [
      "conversation_reply",
      "task_proposal",
      "routine_proposal",
    ]) {
      expect(await post(kind, randomUUID(), "1.1"), kind).toBe(true);
      expect(await post(kind, null, "1.1"), kind).toBe(false);
      expect(await post(kind, randomUUID(), ""), kind).toBe(false);
      // Only what is said in a DM's own talk stands in no thread.
      for (const [body, stands] of [
        ['{"in_talk": true}', true],
        ['{"in_talk": false}', false],
      ] as const) {
        expect(await post(kind, randomUUID(), "", body), kind).toBe(stands);
      }
    }
    expect(await post("channel_introduction", randomUUID(), "")).toBe(true);
    expect(await post("channel_introduction", null, "")).toBe(true);
    expect(await post("channel_notice", randomUUID(), "1.1")).toBe(false);
  });

  test("a follow-up may be held, and go quiet", async () => {
    for (const state of [
      "pending",
      "woken",
      "cancelled",
      "replaced",
      "dropped",
      "held",
    ]) {
      expect(
        await holds("conversation_follow_ups_state_check", { state }),
        state,
      ).toBe(true);
    }
    for (const end_reason of [
      "cancelled_by_person",
      "cancelled_by_agent",
      "arming_turn_unfinished",
      "source_deleted",
      "agent_stopped",
      "no_admin",
      "channel_unreachable",
      "conversation_off",
      "budget_refused",
      "waits_for_person",
      "server_down",
      "thread_quiet",
    ]) {
      expect(
        await holds("conversation_follow_ups_end_reason_check", { end_reason }),
        end_reason,
      ).toBe(true);
    }
    expect(
      await holds("conversation_follow_ups_state_check", { state: "other" }),
    ).toBe(false);
    expect(
      await holds("conversation_follow_ups_end_reason_check", {
        end_reason: "other",
      }),
    ).toBe(false);
  });

  test("the cards a redraw may still owe", async () => {
    const { rows } = await client.query<{ def: string }>(
      "SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'slack_outbox_settle_idx'",
    );
    for (const kind of [
      "input_notice",
      "task_proposal",
      "routine_proposal",
      "channel_introduction",
    ]) {
      expect(rows[0]?.def, kind).toContain(`'${kind}'`);
    }
  });
});
