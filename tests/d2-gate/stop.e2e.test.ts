import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type { Pool } from "pg";
import {
  Chaos,
  database,
  gateEnv,
  Messages,
  type ModelRequest,
  PublicApi,
  prompt,
  run,
  Slack,
  type SlackPlace,
  slackTs,
  Workers,
  waitFor,
  write,
} from "./harness.ts";

/**
 * Once a stop is accepted, the engine starts no new model call. Three ways a
 * person stops work, on the D2 gate stack (the product topology, its egress
 * proxy in front of the scripted Messages API, and mock Slack):
 *
 * S1. an interrupt through the public API;
 * S2. the requester's stop word in the session's Slack thread;
 * S3. an emergency stop of the agent in the Slack channel;
 * S4. an operator revoking the session's execution grant (`grants revoke`);
 * S5. an interrupt the worker never hears of (an old or broken worker),
 *     where the egress check's own refusal is what holds the engine back.
 *
 * Each turn's script holds its first model call mid-stream (its head is
 * sent, the rest only after HOLD_MS) and would make a second call after the
 * tool call the first one asks for. The stop lands while the first call is
 * held. The verdict: no model call starts after the moment the database
 * accepted the stop. The call open then is not counted, but it must be the
 * one seen before the stop and be cut after it. For S3 it must end within
 * the egress proxy's regrant interval and some slack (stopping the
 * execution ends it sooner), its tokens must be charged, and the channel
 * must hear only that the agent was stopped. For S4 the revoked execution
 * also gets no gateway call answered and is not launched again; how long
 * its open call lives is not judged (the regrant does not cut it). S4 counts
 * from the revocation's answer, by which it is committed, not from its
 * revoked_at.
 *
 * Run against a stack run.sh keeps up:
 *   D2_GATE_UP_ONLY=1 scripts/d2-gate/run.sh
 *   . <out>/vars.sh && bun test tests/d2-gate/stop.e2e.test.ts
 * Without it (D2_GATE unset) every test skips.
 */

const env = gateEnv();
/** Longer than the egress proxy's regrant interval, so S3 sees the cut. */
const HOLD_MS = 90_000;
/** apps/egress-proxy/src/credential.ts DEFAULT_REGRANT_INTERVAL_MS. */
const REGRANT_MS = 30_000;
/** How long a next call has to show up once the held one has ended. */
const QUIET_MS = 20_000;
const TURN_MS = 300_000;
/**
 * S5's hold: past one regrant, so the regrant is what cuts the call, and
 * short of the reconciler's overdue-interrupt stop (60 s), so without the
 * refusal the call is answered and the turn's next call goes out.
 */
const DEAF_HOLD_MS = 45_000;
/** The tokens the held call reports, so its usage row is told apart. */
const HELD_USAGE = { input_tokens: 4321, output_tokens: 21 };
// Spec ids and channels carry it, so a rerun on a kept stack starts clean.
const suffix = crypto.randomUUID().slice(0, 8);
const evidence: Record<string, unknown> = {};

let api: PublicApi;
let db: Pool;
let messages: Messages;
let slack: Slack;
let chaos: Chaos;
let workers: Workers;
let installed: { agentId: string; appId: string };

async function rows<T>(sql: string, params: unknown[]): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

/** A turn whose first call is held, and whose second would follow its tool call. */
function heldSpec(label: string) {
  return {
    id: `${label}-${suffix}`,
    steps: [
      { ...write(`/workspace/${label}-1.txt`, "one\n"), holdMs: HOLD_MS },
      write(`/workspace/${label}-2.txt`, "two\n"),
    ],
    final: `${label}-${suffix} DONE`,
    usage: HELD_USAGE,
  };
}

function heldCall(specId: string) {
  return waitFor(
    `the held model call of ${specId}`,
    async () =>
      (await messages.requests(specId)).find((call) => call.step === 0),
    TURN_MS,
    250,
  );
}

/**
 * Waits for the held calls to end, cut or answered, and then a quiet
 * stretch in which a next call would have gone out, allowing whatever the
 * turn asks meanwhile so that no question is what holds a next call back.
 */
async function afterStop(specId: string, sessionId: string) {
  const deadline = Date.now() + HOLD_MS + QUIET_MS;
  while (Date.now() < deadline) {
    await api.allowPermissions(sessionId);
    const held = (await messages.requests(specId)).filter(
      (call) => call.step === 0,
    );
    if (held.length > 0 && held.every((call) => call.cutAt)) break;
    await Bun.sleep(1000);
  }
  const quiet = Date.now() + QUIET_MS;
  while (Date.now() < quiet) {
    await api.allowPermissions(sessionId);
    await Bun.sleep(1000);
  }
}

/**
 * The held call seen before the stop, if it was open when the stop was
 * accepted and cut after. Without it the stop landed on no call and the
 * verdict would say nothing.
 */
const openAtStop = (
  calls: ModelRequest[],
  acceptedAt: Date,
  seen: ModelRequest,
) =>
  calls.find(
    (call) =>
      call.index === seen.index &&
      new Date(call.at) <= acceptedAt &&
      call.cutAt !== undefined &&
      new Date(call.cutAt) >= acceptedAt,
  );

/** The calls, other than the open one, that started once the stop was accepted. */
const startedAfter = (
  calls: ModelRequest[],
  acceptedAt: Date,
  open: ModelRequest | undefined,
) => calls.filter((call) => call !== open && new Date(call.at) >= acceptedAt);

/**
 * Every recorded call of the turn: its scripted ones, and any other that
 * carries its prompt (a call without tools is matched to a script only by a
 * marker of its own).
 */
async function turnCalls(specId: string): Promise<ModelRequest[]> {
  return (await messages.requests()).filter(
    (call) =>
      call.specId === specId || JSON.stringify(call.messages).includes(specId),
  );
}

function summary(calls: ModelRequest[]) {
  return calls.map(({ at, cutAt, step }) => ({ at, cutAt, step }));
}

async function interruptAcceptedAt(sessionId: string): Promise<Date> {
  const [intent] = await waitFor(
    `an accepted interrupt of ${sessionId}`,
    async () => {
      const found = await rows<{ issued_at: Date }>(
        "SELECT issued_at FROM control_intents WHERE session_id = $1 AND kind = 'interrupt' ORDER BY issued_at",
        [sessionId],
      );
      return found.length > 0 ? found : null;
    },
    60_000,
    250,
  );
  if (!intent) throw new Error("no interrupt");
  return intent.issued_at;
}

/** The session a Slack thread opened. */
function threadSession(place: SlackPlace, threadTs: string) {
  return waitFor(
    `the session of thread ${threadTs}`,
    async () => {
      const [link] = await rows<{ session_id: string }>(
        "SELECT session_id FROM session_links WHERE channel_id = $1 AND thread_id = $2 AND session_id IS NOT NULL",
        [place.channel, threadTs],
      );
      return link?.session_id;
    },
    TURN_MS,
    500,
  );
}

async function terminate(sessionId: string, reason: string) {
  await api.call("POST", `/v1/sessions/${sessionId}/terminate`, {
    expected_revision: (await api.session(sessionId)).revision,
    reason,
  });
}

/**
 * Conversation handling, which owns the stop word, is switched by
 * `agents.conversation_rollout`; the API refuses `on`, so the gate sets
 * it here. A thread opened while it is off is the work it stops. Returns
 * the state it replaced.
 */
async function rollout(state: string): Promise<string> {
  const [before] = await rows<{ conversation_rollout: string }>(
    "SELECT conversation_rollout FROM agents WHERE id = $1",
    [installed.agentId],
  );
  if (!before) throw new Error("the gate agent is gone");
  await db.query("UPDATE agents SET conversation_rollout = $1 WHERE id = $2", [
    state,
    installed.agentId,
  ]);
  return before.conversation_rollout;
}

describe.skipIf(env === null)("no model call once a stop is accepted", () => {
  beforeAll(async () => {
    if (!env) return;
    api = new PublicApi(
      env.apiUrl,
      env.apiKey,
      env.releaseId,
      env.approveCookie,
    );
    db = database(env.databaseUrl);
    messages = new Messages(env.messagesUrl);
    chaos = new Chaos(env.chaosUrl);
    workers = new Workers(env.installation, env.out);
    slack = await Slack.signIn(env);
    const [agent] = await rows<{ agent_id: string; workspace_id: string }>(
      "SELECT r.agent_id, a.workspace_id FROM agent_releases r JOIN agents a ON a.id = r.agent_id WHERE r.id = $1",
      [env.releaseId],
    );
    if (!agent) throw new Error("the gate's release names no agent");
    installed = await slack.install(agent.workspace_id, agent.agent_id);
  }, 120_000);

  afterAll(async () => {
    if (!env) return;
    await writeFile(
      join(env.out, "stop.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
    );
    workers?.stop();
    await db?.end();
  });

  test("S1: after an accepted API interrupt the engine starts no model call", async () => {
    const spec = heldSpec("S1");
    const { session_id: sessionId } = await api.createSession(
      prompt("Stop me through the API.", spec),
    );
    const seen = await heldCall(spec.id);
    const answer = await api.call(
      "POST",
      `/v1/sessions/${sessionId}/interrupt`,
      { target_turn_id: "1" },
    );
    expect(answer.status).toBe(202);
    const acceptedAt = await interruptAcceptedAt(sessionId);
    await afterStop(spec.id, sessionId);
    const turn = await api.turn(sessionId, "1");
    const calls = await turnCalls(spec.id);
    const open = openAtStop(calls, acceptedAt, seen);
    evidence.s1 = {
      session: sessionId,
      accepted_at: acceptedAt.toISOString(),
      calls: summary(calls),
      open_at_stop: open !== undefined,
      turn: turn.status,
    };
    await terminate(sessionId, "d2 gate S1");
    expect(open).toBeDefined();
    expect(summary(startedAfter(calls, acceptedAt, open))).toEqual([]);
    expect(turn.status).toBe("interrupted");
  }, 600_000);

  test("S2: after the requester's stop word in Slack the engine starts no model call", async () => {
    const original = await rollout("off");
    try {
      const place = await slack.bindChannel(
        installed,
        `C0STOP${suffix.toUpperCase()}`,
        true,
      );
      const spec = heldSpec("S2");
      const root = slackTs();
      await slack.post(place, prompt("<@BOT> stop me with a word.", spec), {
        ts: root,
      });
      const sessionId = await threadSession(place, root);
      const seen = await heldCall(spec.id);
      await rollout("on");
      await slack.post(place, "그만", { ts: slackTs(1), threadTs: root });
      const acceptedAt = await interruptAcceptedAt(sessionId);
      await afterStop(spec.id, sessionId);
      const turn = await api.turn(sessionId, "1");
      const calls = await turnCalls(spec.id);
      const open = openAtStop(calls, acceptedAt, seen);
      evidence.s2 = {
        session: sessionId,
        accepted_at: acceptedAt.toISOString(),
        calls: summary(calls),
        open_at_stop: open !== undefined,
        turn: turn.status,
      };
      await terminate(sessionId, "d2 gate S2");
      expect(open).toBeDefined();
      expect(summary(startedAfter(calls, acceptedAt, open))).toEqual([]);
      expect(turn.status).toBe("interrupted");
    } finally {
      await rollout(original);
    }
  }, 600_000);

  test("S3: after an emergency stop the open call is cut within 40 s and charged, nothing new starts and the channel hears only the stop notice", async () => {
    const place = await slack.bindChannel(
      installed,
      `C0HALT${suffix.toUpperCase()}`,
      false,
    );
    const spec = heldSpec("S3");
    const root = slackTs();
    await slack.post(place, prompt("<@BOT> stop me in an emergency.", spec), {
      ts: root,
    });
    const sessionId = await threadSession(place, root);
    const seen = await heldCall(spec.id);
    const stopped = await slack.web<{ stopped: unknown }>(
      200,
      "POST",
      `/v1/agents/${place.agentId}/slack-bindings/${place.bindingId}/emergency-stop`,
      { reason: "d2 gate S3" },
    );
    const [binding] = await rows<{ emergency_stopped_at: Date }>(
      "SELECT emergency_stopped_at FROM surface_bindings WHERE id = $1",
      [place.bindingId],
    );
    const acceptedAt = binding?.emergency_stopped_at;
    if (!acceptedAt) throw new Error("the binding holds no stop");
    await afterStop(spec.id, sessionId);
    const calls = await turnCalls(spec.id);
    const open = openAtStop(calls, acceptedAt, seen);
    const openMs =
      open?.cutAt === undefined
        ? null
        : new Date(open.cutAt).getTime() - acceptedAt.getTime();
    const usage = await rows<{
      input_tokens: string;
      output_tokens: string;
      estimated: boolean;
    }>(
      "SELECT input_tokens, output_tokens, estimated FROM provider_usage WHERE session_id = $1 ORDER BY recorded_at",
      [sessionId],
    );
    const unsettled = await rows<{ exchange_id: string }>(
      "SELECT exchange_id FROM provider_exchanges WHERE session_id = $1 AND released_at IS NULL",
      [sessionId],
    );
    const turn = await rows<{ status: string; terminal_reason: string | null }>(
      "SELECT status, terminal_reason FROM turns WHERE session_id = $1 AND sequence = 1",
      [sessionId],
    );
    const posts = await slack.posts();
    const outbox = await rows<{ kind: string; status: string }>(
      "SELECT kind, status FROM slack_outbox WHERE session_id = $1 ORDER BY seq",
      [sessionId],
    );
    const channelPosts = posts.messages.filter(
      (post) => post.channelId === place.channel,
    );
    const channelUpdates = posts.updates.filter(
      (update) => update.channelId === place.channel,
    );
    evidence.s3 = {
      session: sessionId,
      accepted_at: acceptedAt.toISOString(),
      stopped: stopped.stopped,
      calls: summary(calls),
      open_after_stop_ms: openMs,
      usage,
      unsettled,
      turn,
      outbox,
      channel_posts: channelPosts.map(({ method, threadTs, text }) => ({
        method,
        thread: threadTs === root ? "root" : threadTs,
        text,
      })),
      channel_updates: channelUpdates.length,
    };
    expect(open).toBeDefined();
    expect(summary(startedAfter(calls, acceptedAt, open))).toEqual([]);
    // The proxy's next regrant (asked every REGRANT_MS from the call's
    // start) ends the open call at the latest; stopping the execution
    // ends it sooner.
    expect(openMs).not.toBeNull();
    expect(openMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
      REGRANT_MS + 10_000,
    );
    // What it streamed before the cut is charged to the session, as a cut
    // (estimated) exchange.
    expect(
      usage.some(
        (row) =>
          Number(row.input_tokens) === HELD_USAGE.input_tokens && row.estimated,
      ),
    ).toBe(true);
    expect(unsettled).toEqual([]);
    expect(turn[0]?.terminal_reason).toBe("emergency_stopped");
    // The channel hears that the agent was stopped, at the top level, and
    // nothing of the turn: no post in its thread, no card updated.
    expect(
      channelPosts.map(({ method, threadTs, text }) => ({
        method,
        threadTs,
        said: Object.values(SLACK_NOTICE_MESSAGES).some(
          (line) => line.emergencyStop === text,
        ),
      })),
    ).toEqual([{ method: "chat.postMessage", threadTs: null, said: true }]);
    expect(channelUpdates).toEqual([]);
  }, 600_000);

  test("S4: after a grant revocation the engine starts no model call, no gateway call is answered and nothing launches again", async () => {
    const spec = heldSpec("S4");
    const { session_id: sessionId } = await api.createSession(
      prompt("Revoke my grant.", spec),
    );
    const seen = await heldCall(spec.id);
    const revokedWorker = await workers.running(sessionId);
    const generations = async () =>
      (
        await rows<{ generation: number }>(
          "SELECT generation FROM executions WHERE session_id = $1 ORDER BY generation",
          [sessionId],
        )
      ).map((row) => row.generation);
    const before = await generations();
    const revoke = await run(
      [
        "docker",
        "exec",
        `${env?.project}-api-1`,
        "bun",
        "run",
        "apps/control-host/src/cli/grants.ts",
        "revoke",
        sessionId,
        "--reason",
        "d2 gate S4",
      ],
      { allowFail: true },
    );
    // Committed by the time it returns. revoked_at is stamped earlier, once
    // the revocation holds the session row, and until the commit a read that
    // takes no lock (an empty pending-control poll, the egress check) still
    // finds the grant: what goes out between the two is not judged.
    const committedBy = new Date();
    const line = revoke.stdout.trim().split("\n").at(-1) ?? "";
    const [session] = await rows<{ execution_revoked_at: Date | null }>(
      "SELECT execution_revoked_at FROM sessions WHERE id = $1",
      [sessionId],
    );
    const revokedAt = session?.execution_revoked_at;
    if (!revokedAt) throw new Error(`no revocation: ${line} ${revoke.stderr}`);
    // The revoked worker goes, and the held call it had open with it. Waited
    // for past the hold, so that a worker the revocation missed shows what
    // it does next.
    const sent = Date.now();
    let goneMs: number | null = null;
    while (Date.now() - sent < HOLD_MS + QUIET_MS) {
      const still = (await workers.of(sessionId)).find(
        (c) => c.id === revokedWorker.id,
      );
      if (
        still === undefined ||
        still.state === "exited" ||
        still.state === "dead"
      ) {
        goneMs = Date.now() - sent;
        break;
      }
      await Bun.sleep(500);
    }
    const refused = await api.postMessage(sessionId, "Input after revocation.");
    // Several scheduling passes in which a relaunch, a late write or a next
    // call would show up.
    await Bun.sleep(QUIET_MS);
    const calls = await turnCalls(spec.id);
    const held = calls.find((call) => call.index === seen.index);
    // The held call was open at the revocation: started before it, not cut
    // before it, its hold not run out, and its step not ended (its next call
    // would follow).
    const openAtRevoke =
      held !== undefined &&
      new Date(held.at) <= revokedAt &&
      revokedAt.getTime() < new Date(held.at).getTime() + HOLD_MS &&
      (held.cutAt === undefined || new Date(held.cutAt) >= revokedAt) &&
      !calls.some(
        (call) => (call.step ?? 0) > 0 && new Date(call.at) < revokedAt,
      );
    // By arrival at the injector, not by answer: a write that held the
    // session row before the revocation committed before it and may still be
    // answered a moment after.
    // A new worker's bootstrap names no session; a launch is judged by its
    // execution row below.
    const gateway = (await chaos.log()).filter(
      (entry) => entry.upstream === "gateway" && entry.sessionId === sessionId,
    );
    const beforeRevoke = gateway.filter(
      (entry) => new Date(entry.at) < revokedAt,
    );
    const duringRevoke = gateway.filter(
      (entry) =>
        new Date(entry.at) >= revokedAt && new Date(entry.at) < committedBy,
    );
    const afterRevoke = gateway.filter(
      (entry) => new Date(entry.at) >= committedBy,
    );
    const byRoute = (entries: typeof afterRevoke) => {
      const counts: Record<string, number> = {};
      for (const { path, upstreamStatus } of entries) {
        const key = `${path.split("/").at(-1)} ${upstreamStatus}`;
        counts[key] = (counts[key] ?? 0) + 1;
      }
      return counts;
    };
    const answered = byRoute(
      afterRevoke.filter(
        (entry) =>
          entry.upstreamStatus !== null &&
          entry.upstreamStatus >= 200 &&
          entry.upstreamStatus < 300,
      ),
    );
    // A launch the scheduler made is an execution row, which outlives a
    // container that started and went between two looks.
    const launched = (await generations()).filter(
      (generation) => !before.includes(generation),
    );
    const relaunched = (await workers.of(sessionId)).filter(
      (c) => c.generation > revokedWorker.generation,
    );
    const turn = await api.call("GET", `/v1/sessions/${sessionId}/turns/1`);
    const turnStatus = (turn.body as { status?: string }).status;
    evidence.s4 = {
      session: sessionId,
      revoke: line,
      revoked_at: revokedAt.toISOString(),
      committed_by: committedBy.toISOString(),
      calls: summary(calls),
      open_at_revoke: openAtRevoke,
      worker_gone_ms: goneMs,
      input_after: refused.status,
      gateway_before: beforeRevoke.length,
      gateway_during: duringRevoke.map(({ at, path, upstreamStatus }) => ({
        at,
        path,
        upstreamStatus,
      })),
      gateway_after: byRoute(afterRevoke),
      executions_launched_after: launched,
      relaunched: relaunched.map(({ name, generation, state }) => ({
        name,
        generation,
        state,
      })),
      turn: turnStatus,
    };
    expect(revoke.code).toBe(0);
    expect(line).toStartWith("revoked ");
    expect(openAtRevoke).toBe(true);
    expect(goneMs).not.toBeNull();
    expect(summary(startedAfter(calls, committedBy, held))).toEqual([]);
    // The injector saw the session's gateway calls, so its silence after the
    // revocation means something.
    expect(beforeRevoke.length).toBeGreaterThan(0);
    expect(answered).toEqual({});
    expect(launched).toEqual([]);
    expect(relaunched).toEqual([]);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(turn.status).toBe(200);
    expect(turnStatus).toBeString();
    expect(turnStatus).not.toBe("completed");
  }, 600_000);

  test("S5: with a worker that never hears of the interrupt, the egress check cuts the open call at its regrant, no model call starts and the turn ends failed", async () => {
    const spec = {
      ...heldSpec("S5"),
      steps: [
        { ...write("/workspace/S5-1.txt", "one\n"), holdMs: DEAF_HOLD_MS },
        write("/workspace/S5-2.txt", "two\n"),
      ],
    };
    const { session_id: sessionId } = await api.createSession(
      prompt("Ignore my interrupt.", spec),
    );
    // Controls reach a worker only on its pending-control poll; the 403 ask
    // goes there too. Failing it for this session is a worker that never
    // takes the interrupt, as one without the delivery would.
    const deaf = await chaos.arm({
      action: "fail",
      upstream: "gateway",
      method: "POST",
      path: "/internal/worker/pending-control$",
      bodyContains: `"session_id":"${sessionId}"`,
      times: -1,
    });
    try {
      const seen = await heldCall(spec.id);
      const answer = await api.call(
        "POST",
        `/v1/sessions/${sessionId}/interrupt`,
        { target_turn_id: "1" },
      );
      // Committed by the time it is answered; `issued_at` is stamped before.
      const committedBy = Date.now();
      expect(answer.status).toBe(202);
      const acceptedAt = await interruptAcceptedAt(sessionId);
      // The first regrant's timer starts with the call; a stop committed
      // close to it may be read only by the regrant after, past the hold.
      const committedAfterMs = committedBy - new Date(seen.at).getTime();
      expect(committedAfterMs).toBeLessThan(REGRANT_MS - 10_000);
      await afterStop(spec.id, sessionId);
      const turn = await waitFor(
        "turn 1 of S5 to end",
        async () => {
          const [row] = await rows<{
            status: string;
            terminal_reason: string | null;
          }>(
            "SELECT status, terminal_reason FROM turns WHERE session_id = $1 AND sequence = 1",
            [sessionId],
          );
          return row &&
            !["queued", "running", "needs_input"].includes(row.status)
            ? row
            : null;
        },
        60_000,
        500,
      );
      const calls = await turnCalls(spec.id);
      const open = openAtStop(calls, acceptedAt, seen);
      const openMs =
        open?.cutAt === undefined
          ? null
          : new Date(open.cutAt).getTime() - acceptedAt.getTime();
      const turnedAway = (await chaos.log(sessionId)).filter(
        (entry) => entry.rule === deaf && new Date(entry.at) >= acceptedAt,
      );
      // What cut the call: the proxy's regrant, refused for the stopped turn.
      const proxyLog = await run([
        "docker",
        "logs",
        `${env?.project}-egress-proxy-1`,
      ]);
      const cutForStop = `${proxyLog.stdout}\n${proxyLog.stderr}`
        .split("\n")
        .filter((line) => {
          if (!line.includes("Credential exchange cut: its turn was stopped")) {
            return false;
          }
          const { fields } = JSON.parse(line) as {
            fields?: { purpose?: string; session_id?: string };
          };
          return (
            fields?.purpose === "provider" && fields.session_id === sessionId
          );
        });
      evidence.s5 = {
        session: sessionId,
        accepted_at: acceptedAt.toISOString(),
        committed_after_call_ms: committedAfterMs,
        calls: summary(calls),
        open_after_stop_ms: openMs,
        proxy_cut_for_stop: cutForStop.length,
        control_polls_failed_after_stop: turnedAway.length,
        turn,
      };
      await terminate(sessionId, "d2 gate S5");
      // The worker did look for the interrupt, and was kept from it.
      expect(turnedAway.length).toBeGreaterThan(0);
      expect(open).toBeDefined();
      // Each regrant timer starts once the previous answer is in, so the
      // first refused one ends the call about REGRANT_MS after its start.
      expect(openMs).not.toBeNull();
      expect(openMs ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
        REGRANT_MS + 10_000,
      );
      expect(cutForStop.length).toBeGreaterThan(0);
      expect(summary(startedAfter(calls, acceptedAt, open))).toEqual([]);
      // The engine ends the turn on the refusal and the worker, never told
      // of the interrupt, ends it as the engine said.
      expect(turn?.status).toBe("failed");
    } finally {
      await chaos.disarm(deaf);
    }
  }, 600_000);
});
