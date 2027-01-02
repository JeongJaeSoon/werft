import { afterAll, describe, expect, test } from "bun:test";
import {
  Api,
  deleteMadeAgents,
  type ErrorBody,
  e2eStack,
  type PendingRequest,
  poll,
  scripted,
  write,
} from "./client.ts";
import { docker } from "./docker.ts";

/**
 * A permission request nobody answers in time, on the stack
 * tests/e2e/run.sh started: the turn is saved, its worker goes, and the
 * answer, whenever it comes, has the session go on by itself. What needs more
 * than one request open at once is in packages/db's
 * parked-requests.integration.test.ts: the scripted model makes one call at a
 * time.
 */
const stack = await e2eStack();
const api = new Api(stack);
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;
const RUN = crypto.randomUUID().slice(0, 8);

/** A call a person is asked about whatever the mode: the folder is protected. */
const asks = write(".kube/note.txt", "one");

type Wait = { park_after_seconds: number; expire_after_seconds?: number };
type Answered = {
  receipt_id: string;
  resumed?: boolean;
  waiting_for?: number;
};
type TurnSummary = {
  started_at: string | null;
  status: string;
  turn_id: string;
};

/**
 * A session waiting on the first of the same calls its script makes, one for
 * each time the model goes on: a call cut by its park counts as one made.
 */
async function asking(name: string, calls: number, wait: Wait) {
  const created = await api.createSession(
    scripted(
      `${name}-${RUN}`,
      Array.from({ length: calls }, () => asks),
      `${name} done`,
    ),
    undefined,
    undefined,
    { permission_wait: wait },
  );
  expect(created.status).toBe(201);
  const id = created.body.session_id;
  const [request] = await api.pendingUntil(id, 1);
  if (request === undefined) throw new Error("no request was raised");
  return { id, request };
}

const waits = (id: string, state: string) =>
  api.sessionUntil(
    id,
    `waits ${state}`,
    (session) =>
      session.admission_state === "paused" &&
      session.input_wait?.state === state,
  );

const allow = (id: string, request: PendingRequest): Promise<Answered> =>
  api.allow(id, request.request_id);

const another = async (id: string, than: PendingRequest) =>
  (await api.pending(id)).find((one) => one.request_id !== than.request_id) ??
  null;

const turns = async (id: string) =>
  (
    await api.expect<{ items: TurnSummary[] }>(
      200,
      "GET",
      `/v1/sessions/${id}/turns`,
    )
  ).items;

/** How many of the session's calls ran, by its stream up to one more turn. */
async function ran(id: string): Promise<number> {
  const last = await api.send(id, scripted(`last-${RUN}`, [], "last done"));
  expect((await api.settledTurn(id, last.turn_id)).status).toBe("completed");
  const events = await api.events(
    id,
    (event) => event.event === "result" && event.data.turn_id === last.turn_id,
  );
  return events.filter(
    ({ event, data: { data } }) =>
      event === "tool_result" && !data.is_error && !data.not_run,
  ).length;
}

describe("a permission request nobody answers in time", () => {
  test(
    "parks, and its allow has the turn go on by itself, before what was sent while it was parked",
    async () => {
      const { id, request } = await asking("carried", 2, {
        park_after_seconds: 0,
      });
      const parked = await waits(id, "parked");
      const refused = await api.control(id, "resume", {
        expected_revision: parked.revision,
      });
      expect(refused.status).toBe(409);
      expect((refused.body as ErrorBody).error.code).toBe(
        "PENDING_REQUESTS_OPEN",
      );
      const meanwhile = await api.send(
        id,
        scripted(`meanwhile-${RUN}`, [], "meanwhile done"),
      );
      // The park keeps the number after its own for the turn that carries it on.
      expect(meanwhile.turn_id).toBe("3");

      expect(await allow(id, request)).toMatchObject({
        resumed: true,
        waiting_for: 0,
      });
      await api.settledTurn(id, "3");
      const inOrder = [...(await turns(id))].sort(
        (a, b) => Date.parse(`${a.started_at}`) - Date.parse(`${b.started_at}`),
      );
      expect(inOrder.map((turn) => [turn.turn_id, turn.status])).toEqual([
        ["1", "interrupted"],
        ["2", "completed"],
        ["3", "completed"],
      ]);
      expect(await ran(id)).toBe(1);
    },
    TIMEOUT,
  );

  test(
    "is let through once: the same call later in the turn asks, and parks, again",
    async () => {
      const { id, request } = await asking("again", 4, {
        park_after_seconds: 0,
      });
      await waits(id, "parked");
      await allow(id, request);
      const again = await poll("the next ask", 180_000, () =>
        another(id, request),
      );
      expect(again).toMatchObject({ turn_id: "2", input: request.input });
      await waits(id, "parked");
      await allow(id, again);
      await poll("the turn that carries it on", 180_000, async () =>
        (await turns(id)).length === 3 ? true : null,
      );
      expect((await api.settledTurn(id, "3")).status).toBe("completed");
      // The two their parks cut did not run; the two allowed did.
      expect(await ran(id)).toBe(2);
    },
    TIMEOUT,
  );

  test.each([
    ["before its turn is cut", 20, ["waiting"]],
    // Cut within a second or two: an answer a moment late carries it on.
    ["while its turn is cut", 0, ["parking", "parked"]],
  ])(
    "an allow that comes %s runs the call once",
    async (when, park_after_seconds, states) => {
      const { id, request } = await asking(when.replaceAll(" ", "-"), 2, {
        park_after_seconds,
      });
      await api.sessionUntil(id, `is ${states.join(" or ")}`, (session) =>
        states.includes(session.input_wait?.state ?? ""),
      );
      await allow(id, request);
      // Its own turn makes the script's second call, and is asked again; a
      // turn that carries it on makes that call as the allowed one.
      const second = await poll("the turn to ask or end", 180_000, async () => {
        const next = await another(id, request);
        if (next !== null) return next;
        const ended = (await turns(id)).at(-1)?.status === "completed";
        return ended ? "ended" : null;
      });
      if (second !== "ended") await api.deny(id, second.request_id);
      await api.sessionUntil(
        id,
        "rests",
        (session) =>
          session.admission_state === "active" && session.status === "idle",
      );
      expect(await ran(id)).toBe(1);
    },
    TIMEOUT,
  );

  test(
    "its times outlast a restart of what keeps them, and nobody answering leaves the session paused until a person writes",
    async () => {
      // A request parks only where its park may outlast what the stack lets a
      // worker hold it for; given back once this one is raised.
      await liveRequestTtl(45);
      const { id, request } = await asking("expired", 1, {
        park_after_seconds: 15,
        expire_after_seconds: 45,
      }).finally(() => liveRequestTtl(1_800));
      const before = (await api.session(id)).input_wait;
      expect(before?.state).toBe("waiting");
      await restart("reconciler");
      const parked = await waits(id, "parked");
      expect(parked.input_wait?.expires_at).toBe(before?.expires_at);
      expect(Date.now()).toBeGreaterThanOrEqual(
        Date.parse(`${before?.park_at}`),
      );
      await restart("reconciler");
      const expired = await waits(id, "expired");
      expect(Date.now()).toBeGreaterThanOrEqual(
        Date.parse(`${before?.expires_at}`),
      );
      expect(expired.input_wait?.request_ids).toEqual([request.request_id]);

      const sent = await api.send(
        id,
        scripted(`woken-${RUN}`, [], "woken done"),
      );
      expect(sent).toMatchObject({ resumed: true });
      expect((await api.settledTurn(id, sent.turn_id)).status).toBe(
        "completed",
      );
      const all = await turns(id);
      expect(all[0]?.status).toBe("interrupted");
      expect(all.slice(1).map((turn) => turn.status)).toEqual([
        "completed",
        "completed",
      ]);
      expect(await ran(id)).toBe(0);
    },
    TIMEOUT,
  );
});

/** Saves, as the stack's owner, how long a request waits on its worker. */
async function liveRequestTtl(seconds: number) {
  const saved = await fetch(`${stack.apiUrl}/v1/installation-config`, {
    method: "PATCH",
    headers: {
      cookie: `${stack.approveCookie}`,
      "content-type": "application/json",
      "x-requested-with": "werft-web",
    },
    body: JSON.stringify({ pending_request_ttl_sec: seconds }),
  });
  expect(saved.status).toBe(200);
}

/** Restarts this stack's container of `service`. */
async function restart(service: string) {
  const project = process.env.E2E_COMPOSE_PROJECT;
  if (!project) throw new Error("E2E_COMPOSE_PROJECT is unset: see run.sh");
  const label = (name: string, value: string) => [
    "--filter",
    `label=com.docker.compose.${name}=${value}`,
  ];
  const found = await docker(
    "ps",
    "-q",
    ...label("project", project),
    ...label("service", service),
  );
  const id = found.stdout.trim();
  expect(id).toMatch(/^[0-9a-f]+$/);
  expect((await docker("restart", id)).status).toBe(0);
}
