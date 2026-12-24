import { expect, test } from "bun:test";
import {
  apiError,
  json,
  runSample,
  type Seen,
} from "../../testing/sample-server.ts";

const SAMPLE = `${import.meta.dir}/control.ts`;
const SESSION = "fake-session";

/** Just enough of the session state machine for interrupt, pause and terminate. */
function fakeControl(options: { terminate: "succeeded" | "unknown" }) {
  const turns: { status: string; script: string }[] = [];
  const receipts = new Map<string, unknown>();
  let revision = 0;
  let admission = "active";
  let status = "idle";

  const receipt = (operation: string, result: unknown = {}, code = 202) => {
    const id = `receipt-${receipts.size + 1}`;
    receipts.set(id, { id, status: "succeeded", operation, result });
    return json({ receipt_id: id, receipt_status: "accepted" }, code);
  };
  const addTurn = (message: string) => {
    const script = message.match(/"id":"(\w+)"/)?.[1] ?? "";
    const next =
      script === "ctl2" || script === "ctl3" || script === "ctl5"
        ? "running"
        : script === "ctl4"
          ? "queued"
          : "completed";
    turns.push({ status: next, script });
    return String(turns.length);
  };
  const turnOf = (script: string) => turns.find((t) => t.script === script);
  const checkRevision = (body: unknown) =>
    (body as { expected_revision: number }).expected_revision === revision;

  const route = ({ method, path, body }: Seen) => {
    const action = path.split("/").at(-1);
    if (method === "POST" && path === "/v1/sessions") {
      addTurn((body as { message: string }).message);
      return json({ session_id: SESSION, turn_id: "1", status: "queued" }, 201);
    }
    if (method === "POST" && action === "messages") {
      if (admission === "paused") return apiError(409, "SESSION_PAUSED");
      if (admission === "closed") return apiError(409, "SESSION_CLOSED");
      return json(
        {
          turn_id: addTurn((body as { message: string }).message),
          status: "queued",
        },
        202,
      );
    }
    if (method === "POST" && action !== "interrupt" && !checkRevision(body))
      return apiError(409, "REVISION_CONFLICT");
    if (method === "POST") revision++;
    switch (method === "POST" ? action : "") {
      case "interrupt": {
        const turn =
          turns[
            Number((body as { target_turn_id: string }).target_turn_id) - 1
          ];
        if (turn) turn.status = "interrupted";
        return receipt("interrupt");
      }
      case "pause": {
        const draining = turnOf("ctl3");
        if (draining) draining.status = "completed";
        admission = "paused";
        return receipt("pause");
      }
      case "resume": {
        const queued = turnOf("ctl4");
        if (queued) queued.status = "completed";
        admission = "active";
        status = "idle";
        return receipt("resume");
      }
      case "terminate": {
        const doomed = turnOf("ctl5");
        if (doomed) doomed.status = "outcome_unknown";
        admission = "closed";
        status = "closed";
        const id = `receipt-${receipts.size + 1}`;
        receipts.set(id, {
          id,
          status: options.terminate,
          operation: "terminate",
          result: {},
        });
        return json(
          {
            receipt_id: id,
            receipt_status: "accepted",
            external_effects_reverted: false,
          },
          202,
        );
      }
    }
    if (path.startsWith("/v1/receipts/"))
      return json(receipts.get(action ?? ""));
    const turn = path.match(/\/turns\/(\d+)$/)?.[1];
    if (turn) {
      const t = turns[Number(turn) - 1];
      if (!t) return apiError(404, "NOT_FOUND");
      const ended = !["running", "queued"].includes(t.status);
      return json({
        turn_id: turn,
        status: t.status,
        ended_at: ended ? "2026-10-29T00:00:00Z" : null,
        attempts: [{}],
      });
    }
    if (path === `/v1/sessions/${SESSION}`)
      return json({ revision, admission_state: admission, status });
    return apiError(404, "NOT_FOUND");
  };
  return route;
}

test("interrupts, pauses, resumes and terminates one session", async () => {
  const { exit, stdout, stderr } = await runSample(
    SAMPLE,
    fakeControl({ terminate: "succeeded" }),
  );
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
  for (const line of [
    "interrupt: turn 2 interrupted",
    "pause with a wrong revision: 409 REVISION_CONFLICT",
    "pause: admission paused, turn 3 completed, turn 4 queued",
    "wait on turn 4: TURN_BLOCKED (paused)",
    "message while paused: 409 SESSION_PAUSED",
    "resume: turn 4 completed",
    "terminate: receipt accepted, external effects reverted false",
    "session: closed, turn 5 outcome_unknown",
    "message after terminate: 409 SESSION_CLOSED",
  ])
    expect(stdout).toContain(line);
}, 30_000);

test("fails when nobody saw the worker go", async () => {
  const { exit, stderr } = await runSample(
    SAMPLE,
    fakeControl({ terminate: "unknown" }),
  );
  expect(exit).toBe(1);
  expect(stderr).toContain("terminate receipt unknown");
}, 30_000);
