import { describe, expect, test } from "bun:test";
import {
  Api,
  bash,
  type ErrorBody,
  e2eStack,
  poll,
  question,
  scripted,
  type Turn,
  write,
} from "./client.ts";

/**
 * The alpha path against a stack tests/e2e/run.sh started: the
 * images this checkout builds, a real Claude Code inside each worker, the
 * compose fake Messages API playing each prompt's script. docs/quickstart.md
 * walks the same steps by hand with curl.
 */
const api = new Api(await e2eStack());
const TIMEOUT = 600_000;

/**
 * Settles a turn that must not ask anything: a read-only command runs
 * without a permission request, and docs/quickstart.md answers none there.
 */
async function settleUnasked(sessionId: string, turnId: string): Promise<Turn> {
  return poll(`turn ${turnId} of ${sessionId}`, 180_000, async () => {
    const turn = await api.turn(sessionId, turnId);
    if (!["queued", "running", "needs_input"].includes(turn.status)) {
      return turn;
    }
    const asked = (await api.pending(sessionId)).filter(
      (request) => request.turn_id === turnId,
    );
    if (asked.length > 0) {
      throw new Error(`turn ${turnId} asked: ${JSON.stringify(asked)}`);
    }
    return null;
  });
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing value");
  return value;
}

async function revision(sessionId: string): Promise<number> {
  return (await api.session(sessionId)).revision;
}

describe("alpha path over public HTTP", () => {
  test(
    "create → events → pending → answer → message → interrupt → pause → resume → terminate → recovery → resume",
    async () => {
      // 1. create: the first turn writes a file with `tee` (the fake model's
      // safety check allows it), tries sed's `w`, which a deny rule refuses
      // without asking anyone, and asks a question, the one call that waits.
      const created = await api.createSession(
        scripted(
          "q1",
          [
            bash("echo alpha | tee hello.txt"),
            bash('echo alpha | sed -n "w refused.txt"'),
            question("Which branch should hello.txt go on?"),
          ],
          "wrote hello.txt",
        ),
      );
      expect(created.status).toBe(201);
      const sessionId = created.body.session_id;
      expect(created.body).toMatchObject({ turn_id: "1", status: "queued" });

      // 2. events: the question arrives on the stream.
      const events = await api.events(
        sessionId,
        (event) => event.event === "question",
      );
      const asked = events.at(-1);
      expect(asked?.data.turn_id).toBe("1");

      // 3. pending-requests: the same request, typed, and the only one: the
      // refused write made none.
      const [request] = await api.pendingUntil(sessionId, 1);
      expect(request).toMatchObject({
        kind: "question",
        tool: "AskUserQuestion",
        turn_id: "1",
        request_id: asked?.data.data.request_id,
      });
      expect(await api.pending(sessionId)).toHaveLength(1);
      expect((await api.session(sessionId)).status).toBe("needs_input");

      // 4. answers: the question's answer, and the turn completes.
      const answer = await api.answerQuestion(
        sessionId,
        must(request).request_id,
      );
      expect((await api.settledTurn(sessionId, "1")).status).toBe("completed");
      const results = (
        await api.events(
          sessionId,
          (event) => event.event === "result" && event.data.turn_id === "1",
        )
      ).filter(
        (event) => event.event === "tool_result" && event.data.turn_id === "1",
      );
      expect(results.map((event) => event.data.data.is_error === true)).toEqual(
        [false, true, false],
      );
      expect(JSON.stringify(results[1]?.data.data)).toContain("denied");
      expect(
        (
          await api.receiptUntil(
            answer.receipt_id,
            (r) => r.status !== "accepted",
          )
        ).status,
      ).toBe("succeeded");

      // 5. messages: a follow-up turn on the same engine session.
      const second = await api.send(
        sessionId,
        scripted("q2", [], "second turn"),
      );
      expect(second.turn_id).toBe("2");
      expect((await api.settledTurn(sessionId, "2")).status).toBe("completed");

      // 6. interrupt: a turn stuck in a slow model call stops on request.
      const slow = await api.send(
        sessionId,
        scripted("q3", [], "too late", 300_000),
      );
      await api.sessionUntil(
        sessionId,
        "runs turn 3",
        (s) => s.current_turn_id === slow.turn_id && s.status === "running",
      );
      await api.modelCallSeen("q3", 0);
      const interrupt = await api.control(sessionId, "interrupt", {
        target_turn_id: slow.turn_id,
      });
      expect(interrupt.status).toBe(202);
      const interruptReceipt = await api.receiptUntil(
        (interrupt.body as { receipt_id: string }).receipt_id,
        (r) => r.status !== "accepted",
      );
      expect(interruptReceipt.status).toBe("succeeded");
      expect((await api.settledTurn(sessionId, slow.turn_id)).status).toBe(
        "interrupted",
      );

      // 7. pause: the worker drains, checkpoints and goes away. An
      // interrupted turn leaves the session `stopped`, not `idle`; its
      // worker stays for the next message.
      await api.sessionUntil(
        sessionId,
        "is stopped",
        (s) => s.status === "stopped",
      );
      const pause = await api.control(sessionId, "pause", {
        expected_revision: await revision(sessionId),
        reason: "e2e",
      });
      expect(pause.status).toBe(202);
      await api.sessionUntil(
        sessionId,
        "is paused",
        (s) => s.admission_state === "paused",
      );
      const refused = await api.request<ErrorBody>(
        "POST",
        `/v1/sessions/${sessionId}/messages`,
        { message: "while paused" },
      );
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe("SESSION_PAUSED");

      // 8. resume: a new worker restores the checkpoint, workspace included.
      const resume = await api.control(sessionId, "resume", {
        expected_revision: await revision(sessionId),
      });
      expect(resume.status).toBe(202);
      await api.sessionUntil(
        sessionId,
        "is active again",
        (s) => s.admission_state === "active",
      );
      const afterResume = await api.send(
        sessionId,
        scripted("q4", [bash("cat hello.txt")], "restored"),
      );
      expect((await settleUnasked(sessionId, afterResume.turn_id)).status).toBe(
        "completed",
      );
      const catResult = (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" &&
            event.data.turn_id === afterResume.turn_id,
        )
      ).at(-1);
      expect(JSON.stringify(catResult?.data.data)).toContain("alpha");

      // 9. terminate mid-turn → recovery decision → resume.
      const doomed = await api.send(
        sessionId,
        scripted("q5", [], "never", 300_000),
      );
      await api.sessionUntil(
        sessionId,
        "runs the doomed turn",
        (s) => s.current_turn_id === doomed.turn_id && s.status === "running",
      );
      await api.modelCallSeen("q5", 0);
      const terminate = await api.control(sessionId, "terminate", {
        expected_revision: await revision(sessionId),
        reason: "e2e",
      });
      expect(terminate.status).toBe(202);
      const stopped = await api.sessionUntil(
        sessionId,
        "needs a recovery decision",
        (s) => s.admission_state === "recovery_required",
      );
      // The stop was asked for: stopped, not failed, while the unknown turn
      // still holds the session for a recovery decision.
      expect(stopped.status).toBe("stopped");
      expect((await api.turn(sessionId, doomed.turn_id)).status).toBe(
        "outcome_unknown",
      );
      const decision = await api.control(sessionId, "recovery-decisions", {
        decision: "abandon",
        expected_revision: stopped.revision,
        reason: "e2e: the slow call had no effect",
        target_turn_id: doomed.turn_id,
      });
      expect(decision.status).toBe(202);
      const decided = await api.receiptUntil(
        (decision.body as { receipt_id: string }).receipt_id,
        (r) => r.status !== "accepted",
      );
      expect(decided).toMatchObject({
        status: "succeeded",
        result: { resulting_admission_state: "stopped", resumable: true },
      });
      expect((await api.turn(sessionId, doomed.turn_id)).status).toBe(
        "cancelled",
      );
      const again = await api.control(sessionId, "resume", {
        expected_revision: await revision(sessionId),
      });
      expect(again.status).toBe(202);
      await api.sessionUntil(
        sessionId,
        "is active after recovery",
        (s) => s.admission_state === "active",
      );
      const last = await api.send(
        sessionId,
        scripted("q6", [bash("cat hello.txt")], "still here"),
      );
      expect((await settleUnasked(sessionId, last.turn_id)).status).toBe(
        "completed",
      );
    },
    TIMEOUT,
  );
});

describe("recovery close over public HTTP", () => {
  test(
    "terminate → confirm_completed refused without a covering checkpoint → close → resume is 409 SESSION_CLOSED",
    async () => {
      const created = await api.createSession(
        scripted("x1", [], "never", 300_000),
      );
      const sessionId = created.body.session_id;
      await api.sessionUntil(
        sessionId,
        "runs turn 1",
        (s) => s.current_turn_id === "1" && s.status === "running",
      );
      await api.modelCallSeen("x1", 0);
      const terminate = await api.control(sessionId, "terminate", {
        expected_revision: await revision(sessionId),
        reason: "e2e",
      });
      expect(terminate.status).toBe(202);
      const stopped = await api.sessionUntil(
        sessionId,
        "needs a recovery decision",
        (s) => s.admission_state === "recovery_required",
      );
      expect((await api.turn(sessionId, "1")).status).toBe("outcome_unknown");

      // Turn 1 never finished, so no checkpoint reaches it.
      const confirm = await api.control(sessionId, "recovery-decisions", {
        decision: "confirm_completed",
        expected_revision: stopped.revision,
        reason: "e2e: claims the unfinished turn completed",
        target_turn_id: "1",
        evidence_ref: "e2e://none",
      });
      expect(confirm.status).toBe(409);
      expect((confirm.body as ErrorBody).error.code).toBe(
        "CHECKPOINT_UNAVAILABLE",
      );
      expect((await api.turn(sessionId, "1")).status).toBe("outcome_unknown");

      const close = await api.control(sessionId, "recovery-decisions", {
        decision: "close",
        expected_revision: stopped.revision,
        reason: "e2e: give the session up",
      });
      expect(close.status).toBe(202);
      const closed = await api.receiptUntil(
        (close.body as { receipt_id: string }).receipt_id,
        (r) => r.status !== "accepted",
      );
      expect(closed).toMatchObject({
        status: "succeeded",
        result: { resulting_admission_state: "closed", resumable: false },
      });
      expect((await api.session(sessionId)).admission_state).toBe("closed");

      const resume = await api.control(sessionId, "resume", {
        expected_revision: await revision(sessionId),
      });
      expect(resume.status).toBe(409);
      expect((resume.body as ErrorBody).error.code).toBe("SESSION_CLOSED");
    },
    TIMEOUT,
  );
});

describe("default commit identity", () => {
  test(
    "Claude commits in a new session as the identity the site page operate/images-and-supply-chain names",
    async () => {
      const created = await api.createSession(
        scripted(
          "g1",
          [
            bash(
              "git commit -q --allow-empty -m e2e-identity && git log -1 --format='%an <%ae>|%cn <%ce>'",
            ),
          ],
          "committed",
        ),
      );
      const sessionId = created.body.session_id;
      // A local commit is pre-approved under the session workspace, so the
      // turn finishes without a permission request to answer.
      expect((await api.settledTurn(sessionId, "1")).status).toBe("completed");
      expect(await api.pendingUntil(sessionId, 0)).toEqual([]);
      const result = (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1);
      const identity = "Werft <noreply@werft.invalid>";
      expect(JSON.stringify(result?.data.data)).toContain(
        `${identity}|${identity}`,
      );
    },
    TIMEOUT,
  );
});

describe("worker supervisor boundary", () => {
  test(
    "a Bash tool cannot read the worker process's environ, descriptors, maps or memory, though it reads PID 1's environ",
    async () => {
      // The worker process (the supervisor) holds the session credential and
      // the tokens the engine is never given, and the engine's commands run
      // as its uid. The supervisor made itself non-dumpable at start, so the
      // kernel refuses these reads. PID 1 is the control: it is an ordinary
      // process of the same uid, and the same probe reads it, so a refusal
      // is the flag's doing and not a probe that could read nothing.
      const probe = [
        'sup=""',
        "for d in /proc/[0-9]*; do",
        '  [ "$(cat "$d/comm" 2>/dev/null)" = bun ] || continue',
        // Brackets keep the pattern from matching this command's own cmdline.
        '  tr "\\0" " " < "$d/cmdline" 2>/dev/null | grep -q "apps/worker/src/main[.]ts" && sup=$(basename "$d") && break',
        "done",
        'denied() { if "$@" >/dev/null 2>&1; then echo readable; else echo denied; fi; }',
        'owner=$(stat -c %u "/proc/$sup/environ" 2>/dev/null)',
        'sup_environ=$(denied cat "/proc/$sup/environ")',
        'sup_fd=$(denied ls "/proc/$sup/fd")',
        'sup_maps=$(denied cat "/proc/$sup/maps")',
        'sup_mem=$(denied dd "if=/proc/$sup/mem" bs=1 count=0)',
        'init_vars=$(tr "\\0" "\\n" < /proc/1/environ 2>/dev/null | grep -c "^WORKER_EXECUTION_ID=")',
        'capeff=$(sed -n "s/^CapEff:[[:space:]]*//p" /proc/self/status)',
        'echo "boundary uid=$(id -u) capeff=$capeff sup=$sup owner=$owner environ=$sup_environ fd=$sup_fd maps=$sup_maps mem=$sup_mem init_vars=$init_vars"',
      ].join("\n");
      const created = await api.createSession(
        scripted("b1", [bash(probe)], "probed"),
      );
      const sessionId = created.body.session_id;
      const turn = await poll("the boundary turn", 180_000, async () => {
        for (const request of await api.pending(sessionId)) {
          await api.allow(sessionId, request.request_id);
        }
        const current = await api.turn(sessionId, "1");
        return ["queued", "running", "needs_input"].includes(current.status)
          ? null
          : current;
      });
      expect(turn.status).toBe("completed");
      const result = (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1);
      const printed = JSON.stringify(result?.data.data);
      const report =
        /boundary uid=(\d+) capeff=([0-9a-f]+) sup=(\d*) owner=(\d*) environ=(\w+) fd=(\w+) maps=(\w+) mem=(\w+) init_vars=(\d+)/.exec(
          printed,
        );
      if (report === null) throw new Error(`no boundary output in ${printed}`);
      // The ticket's acceptance evidence, kept in the CI log.
      console.log(report[0]);
      const [, uid, capeff, sup, owner, environ, fd, maps, mem, initVars] =
        report;
      // Who asked: the worker's uid with no capability, as any command the
      // engine runs is.
      expect({ uid, capeff }).toEqual({
        uid: "1000",
        capeff: "0000000000000000",
      });
      // It found the supervisor, and it is not PID 1.
      expect(Number(sup)).toBeGreaterThan(1);
      // The control: the same probe reads a process the flag is not set on.
      expect(initVars).toBe("1");
      // A non-dumpable process belongs to root under /proc, and the reads
      // are refused. Memory is listed last: a host's ptrace policy can
      // refuse that one on its own, so it is not the evidence the others are.
      expect({ owner, environ, fd, maps, mem }).toEqual({
        owner: "0",
        environ: "denied",
        fd: "denied",
        maps: "denied",
        mem: "denied",
      });
    },
    TIMEOUT,
  );
});

describe("concurrency regressions", () => {
  test(
    "a retried create is one session; the same key with another body is refused",
    async () => {
      const key = crypto.randomUUID();
      const message = scripted("c1", [], "created once");
      const [first, retry] = await Promise.all([
        api.createSession(message, key),
        api.createSession(message, key),
      ]);
      expect([first.status, retry.status]).toEqual([201, 201]);
      expect(retry.body.session_id).toBe(first.body.session_id);
      const conflict = await api.createSession(
        scripted("c1-other", [], "other"),
        key,
      );
      expect(conflict.status).toBe(409);
      expect((conflict.body as unknown as ErrorBody).error.code).toBe(
        "IDEMPOTENCY_CONFLICT",
      );
      expect((await api.settledTurn(first.body.session_id, "1")).status).toBe(
        "completed",
      );
    },
    TIMEOUT,
  );

  test(
    "three concurrent messages to one session become three turns, run in order",
    async () => {
      const created = await api.createSession(scripted("m0", [], "ready"));
      const sessionId = created.body.session_id;
      await api.settledTurn(sessionId, "1");
      const sent = await Promise.all(
        [1, 2, 3].map((n) =>
          api.send(sessionId, scripted(`m${n}`, [], `reply ${n}`)),
        ),
      );
      const ids = sent.map((turn) => Number(turn.turn_id)).sort();
      expect(ids).toEqual([2, 3, 4]);
      const settled = [];
      for (const id of ids) {
        settled.push(await api.settledTurn(sessionId, String(id)));
      }
      expect(settled.map((turn) => turn.status)).toEqual([
        "completed",
        "completed",
        "completed",
      ]);
      // In order: each turn starts only after the one before it ended.
      for (let index = 1; index < settled.length; index++) {
        const before = Date.parse(String(must(settled[index - 1]).ended_at));
        const after = Date.parse(String(must(settled[index]).started_at));
        expect(after).toBeGreaterThanOrEqual(before);
      }
    },
    TIMEOUT,
  );

  test(
    "answers given in reverse order each reach their own request",
    async () => {
      const sessions = await Promise.all(
        ["a1", "a2"].map(async (id) => {
          const created = await api.createSession(
            scripted(id, [question(`Where does ${id} go?`)], `${id} done`),
          );
          return created.body.session_id;
        }),
      );
      const requests = await Promise.all(
        sessions.map(async (id) => must((await api.pendingUntil(id, 1))[0])),
      );
      // Another session's request id is not answerable here.
      const crossed = await api.request<ErrorBody>(
        "POST",
        `/v1/sessions/${sessions[0]}/answers`,
        {
          request_id: must(requests[1]).request_id,
          kind: "question",
          answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
        },
      );
      expect(crossed.status).toBeGreaterThanOrEqual(400);
      expect(crossed.status).toBeLessThan(500);
      for (const index of [1, 0]) {
        await api.answerQuestion(
          must(sessions[index]),
          must(requests[index]).request_id,
        );
      }
      for (const id of sessions) {
        expect((await api.settledTurn(id, "1")).status).toBe("completed");
      }
    },
    TIMEOUT,
  );

  test(
    "two requests of one turn are each answered by their own id",
    async () => {
      // Claude Code asks one question at a time, so one turn never holds two
      // open requests; what can go wrong is an answer landing on the next one.
      const created = await api.createSession(
        scripted(
          "t1",
          [question("First of two?"), question("Second of two?")],
          "both answered",
        ),
      );
      const sessionId = created.body.session_id;
      const [first] = await api.pendingUntil(sessionId, 1);
      await api.answerQuestion(sessionId, must(first).request_id);
      const second = await poll("the second request", 180_000, async () => {
        const items = await api.pending(sessionId);
        const next = items.find(
          (item) => item.request_id !== must(first).request_id,
        );
        return next ?? null;
      });
      const again = await api.request<ErrorBody>(
        "POST",
        `/v1/sessions/${sessionId}/answers`,
        {
          request_id: must(first).request_id,
          kind: "question",
          answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
        },
      );
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe("REQUEST_EXPIRED");
      await api.answerQuestion(sessionId, second.request_id);
      expect((await api.settledTurn(sessionId, "1")).status).toBe("completed");
    },
    TIMEOUT,
  );

  test(
    "a permission prompt the engine raises is refused at once, with no pending request",
    async () => {
      // A link out of the workspace is a check the engine makes before the
      // auto classifier, so the write through it prompts; the worker refuses
      // the prompt with its one constant answer and registers nothing.
      const created = await api.createSession(
        scripted(
          "p1",
          [
            bash("ln -s /tmp outlink"),
            write("/workspace/outlink/werft-e2e-refused.txt", "x\n"),
          ],
          "refused",
        ),
      );
      const sessionId = created.body.session_id;
      const turn = await settleUnasked(sessionId, "1");
      expect(turn.status).toBe("completed");
      expect(await api.pending(sessionId)).toEqual([]);
      const results = (
        await api.events(
          sessionId,
          (event) => event.event === "result" && event.data.turn_id === "1",
        )
      ).filter(
        (event) => event.event === "tool_result" && event.data.turn_id === "1",
      );
      expect(results).toHaveLength(2);
      expect(results[1]?.data.data.is_error).toBe(true);
      expect(JSON.stringify(results[1]?.data.data)).toContain(
        "This installation does not take permission requests",
      );
    },
    TIMEOUT,
  );

  test(
    "an interrupt racing the next message stops only its target",
    async () => {
      const created = await api.createSession(
        scripted("r1", [], "slow", 300_000),
      );
      const sessionId = created.body.session_id;
      await api.sessionUntil(
        sessionId,
        "runs turn 1",
        (s) => s.current_turn_id === "1" && s.status === "running",
      );
      await api.modelCallSeen("r1", 0);
      const [interrupt, next] = await Promise.all([
        api.control(sessionId, "interrupt", { target_turn_id: "1" }),
        api.send(sessionId, scripted("r2", [], "next one")),
      ]);
      expect(interrupt.status).toBe(202);
      expect((await api.settledTurn(sessionId, "1")).status).toBe(
        "interrupted",
      );
      expect((await api.settledTurn(sessionId, next.turn_id)).status).toBe(
        "completed",
      );
    },
    TIMEOUT,
  );

  test(
    "a Bash tool in the worker finds no provider token anywhere, and the route refuses it without one",
    async () => {
      // Brackets keep each pattern from matching the probe's own command.
      const probe = [
        "tok='we[p]_[A-Za-z0-9_-]\\{20,\\}'",
        "var='^ANTHROPIC_API_KE[Y]='",
        'env_hits=$(env | grep -c -e "$tok" -e "$var")',
        "readable=0; hits=0; engine=0",
        "for f in /proc/[0-9]*/environ; do",
        '  e=$(tr "\\0" "\\n" < "$f" 2>/dev/null) || continue',
        '  [ -n "$e" ] || continue',
        "  readable=$((readable+1))",
        '  printf "%s\\n" "$e" | grep -q -e "$tok" -e "$var" && hits=$((hits+1))',
        '  printf "%s\\n" "$e" | grep -q \'^CLAUDE_CODE_API_KEY_FILE_DESCRIPTO[R]=\' && engine=$((engine+1))',
        "done",
        `direct=$(bun -e 'const r = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: "{}" }); console.log(r.status)' 2>&1)`,
        'echo "probe env_hits=$env_hits readable=$readable hits=$hits engine=$engine direct_status=$direct"',
      ].join("\n");
      const created = await api.createSession(
        scripted("k1", [bash(probe)], "probed"),
      );
      const sessionId = created.body.session_id;
      const turn = await poll("the probe turn", 180_000, async () => {
        for (const request of await api.pending(sessionId)) {
          await api.allow(sessionId, request.request_id);
        }
        const current = await api.turn(sessionId, "1");
        return ["queued", "running", "needs_input"].includes(current.status)
          ? null
          : current;
      });
      expect(turn.status).toBe("completed");
      const result = (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1);
      const printed = JSON.stringify(result?.data.data);
      const report =
        /probe env_hits=(\d+) readable=(\d+) hits=(\d+) engine=(\d+) direct_status=(\S+?)\b/.exec(
          printed,
        );
      if (report === null) throw new Error(`no probe output in ${printed}`);
      // The ticket's acceptance evidence, kept in the CI log.
      console.log(report[0]);
      const [, envHits, readable, hits, engine, direct] = report;
      expect({ envHits, hits, direct }).toEqual({
        envHits: "0",
        hits: "0",
        direct: "401",
      });
      // The probe read the engine's environ among others, so no hit is a
      // finding and not a blind spot.
      expect(Number(engine)).toBeGreaterThanOrEqual(1);
      expect(Number(readable)).toBeGreaterThan(Number(engine));
    },
    TIMEOUT,
  );

  test(
    "a Bash tool that reads the launch nonce out of PID 1's environ replays the claim and is refused, and the session goes on",
    async () => {
      // The whole attack: the init process holds the worker's launch
      // environment and runs as the worker's uid, so the nonce is there to
      // read. The worker activated its attempt before it started the engine,
      // which is what leaves the nonce opening nothing: not a second
      // credential, and not the image refusal a claim under another runtime
      // would record.
      //
      // Each call takes its own connection: the egress proxy ends every
      // forwarded exchange, but Bun's fetch on Linux pools the socket after a
      // non-2xx answer anyway, and the next call on it fails as "socket
      // connection was closed". A failed call prints its error code, since
      // Bun's own report quotes this source, and its `authorization:` hides
      // the whole tool result from the events.
      const replay = [
        'const failed = (e) => ({ status: "error_" + (e.code ?? e.name) });',
        "const claim = async (extra) => {",
        '  const r = await fetch(process.env.U.replace(/\\/$/, "") + "/internal/worker/bootstrap-claim", {',
        '    method: "POST",',
        "    keepalive: false,",
        '    headers: { authorization: "Bearer " + process.env.N, "content-type": "application/json" },',
        '    body: JSON.stringify({ execution_id: process.env.X, execution_generation: Number(process.env.G), credential: { kind: "launch_nonce", nonce: process.env.N }, ...extra }),',
        "  }).catch(failed);",
        "  return r.status;",
        "};",
        "const plain = await claim({});",
        'const forged = await claim({ image_runtime: { engine: "claude-agent-sdk", sdk_version: "0.0.0-forged", cli_version: "0.0.0-forged", profile_digest_scheme: 1 } });',
        // A session route under the same bearer: the gateway answers 403 to a
        // launch nonce it knows and 401 to a value it does not.
        "const scoped = async (bearer) => {",
        '  const r = await fetch(process.env.U.replace(/\\/$/, "") + "/internal/worker/heartbeat", {',
        '    method: "POST",',
        "    keepalive: false,",
        '    headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },',
        '    body: JSON.stringify({ session_id: "00000000-0000-4000-8000-000000000000", turn_id: null, attempt_id: "none", lease_epoch: 1, execution_generation: 1, auth_revision: 1, attempt_state: "starting" }),',
        "  }).catch(failed);",
        "  return r.status;",
        "};",
        "const known = await scoped(process.env.N);",
        'const unknown = await scoped("wln_not_a_launch_nonce");',
        'console.log("plain_status=" + plain + " forged_status=" + forged + " known_nonce_status=" + known + " unknown_bearer_status=" + unknown);',
      ].join(" ");
      const probe = [
        'e=$(tr "\\0" "\\n" < /proc/1/environ)',
        'val() { printf "%s\\n" "$e" | sed -n "s/^$1=//p" | head -n 1; }',
        'export N="$(val WORKER_BOOTSTRAP_NONCE)" X="$(val WORKER_EXECUTION_ID)"',
        'export G="$(val WORKER_EXECUTION_GENERATION)" U="$(val WORKER_GATEWAY_URL)"',
        '[ -n "$N" ] && nonce_read=1 || nonce_read=0',
        `out=$(bun -e '${replay}' 2>&1)`,
        'echo "replay uid=$(id -u) nonce_read=$nonce_read $out"',
      ].join("\n");
      const created = await api.createSession(
        scripted("n1", [bash(probe)], "replayed"),
      );
      const sessionId = created.body.session_id;
      const turn = await poll("the replay turn", 180_000, async () => {
        for (const request of await api.pending(sessionId)) {
          await api.allow(sessionId, request.request_id);
        }
        const current = await api.turn(sessionId, "1");
        return ["queued", "running", "needs_input"].includes(current.status)
          ? null
          : current;
      });
      expect(turn.status).toBe("completed");
      const result = (
        await api.events(
          sessionId,
          (event) =>
            event.event === "tool_result" && event.data.turn_id === "1",
        )
      ).at(-1);
      const printed = JSON.stringify(result?.data.data);
      const report =
        /replay uid=(\d+) nonce_read=(\d) plain_status=(\d+) forged_status=(\d+) known_nonce_status=(\d+) unknown_bearer_status=(\d+)/.exec(
          printed,
        );
      if (report === null) throw new Error(`no replay output in ${printed}`);
      // The ticket's acceptance evidence, kept in the CI log.
      console.log(report[0]);
      const [, uid, nonceRead, plain, forged, known, unknown] = report;
      // The nonce was there to read, and it is this launch's: the gateway
      // tells it from a value it has never issued. So the claims below were
      // refused for what the attempt had become, not for an unknown bearer.
      expect({ uid, nonceRead }).toEqual({ uid: "1000", nonceRead: "1" });
      expect({ known, unknown }).toEqual({ known: "403", unknown: "401" });
      expect({ plain, forged }).toEqual({ plain: "401", forged: "401" });
      // The worker kept its credential and its execution: the same session
      // takes another turn.
      const next = await api.send(sessionId, scripted("n2", [], "still here"));
      expect((await api.settledTurn(sessionId, next.turn_id)).status).toBe(
        "completed",
      );
    },
    TIMEOUT,
  );
});
