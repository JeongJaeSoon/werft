import { afterAll, expect, test } from "bun:test";
import {
  Api,
  bash,
  deleteMadeAgents,
  e2eStack,
  poll,
  scripted,
} from "./client.ts";
import { docker } from "./docker.ts";
import { heldOffHost, restartedLoops, splitUnresolved } from "./outage-log.ts";

/**
 * The database is down for fifteen seconds under a running turn, on the
 * stack tests/e2e/run.sh started: shorter than a worker's lease, so the
 * worker still owns its session when the database is back. While it is down
 * nobody can say whether the worker's egress token still stands. That is
 * not a refusal: the proxy holds the engine's next model call and asks
 * again, the worker keeps the transcript batch it could not mirror and sends
 * it again, and the turn completes with its context intact.
 *
 * Stopping postgres is test scaffolding, the one step here that is not
 * public HTTP: it stands in for a restart or a failover. So is reading the
 * attempt's last heartbeat, which only times the stop. A worker gives its
 * lease up 20 s after the last heartbeat that landed and heartbeats are 2 s
 * apart, so the stop comes late in that interval, the worst case: with 5 s
 * beats an outage of 15 s that began there outlasted the lease and lost the
 * turn (`worker_ownership_lost`).
 *
 * The slack loop passes every 2 s, so it fails three passes in a row in the
 * outage and exits; it comes back as the product's would, through its
 * restart policy (tests/e2e/compose.yml). Until it is back its name answers
 * nothing, and the API keeps granting egress against the addresses that name
 * answered with in the last five minutes. Its restart count and log are read
 * the way postgres is stopped.
 *
 * A stopped container leaves Docker's DNS, and a name nobody holds is asked
 * of the host's resolver, which can leave a lookup waiting four seconds for
 * EAI_AGAIN. Two such waits as postgres came back put the API's database
 * outage at 19.7 s instead of 15.4 s, past the lease (a worker_ownership_lost
 * nobody can tell from the product's). So the outage measured here is the
 * database's alone: an idle container holds the alias `postgres` while the
 * real one is stopped. Connections still end as a stopped postgres ends them
 * (57P01 for the open ones, refused for the new), only the name keeps
 * answering. The API's log in the outage must show the 57P01 and no
 * EAI_AGAIN; the slack loop's log, no EAI_AGAIN.
 *
 * One line is not an EAI_AGAIN failure: while the slack container restarts
 * its name is briefly empty in Docker's DNS, and the API says it holds that
 * host off at the addresses it last answered with. The scheduler loop passes
 * every 5 s, so it too can fail three passes in the outage, exit and leave
 * its name empty for that moment. That is the product doing what it is meant
 * to, so splitUnresolved leaves those lines out of the count, but only for a
 * loop whose container's restart count rose since before the stop, and the
 * count is printed; every other EAI_AGAIN line still fails the test.
 */
const api = new Api(await e2eStack());
afterAll(deleteMadeAgents);
const TIMEOUT = 600_000;
const OUTAGE_MS = 15_000;
/** How old the last heartbeat is when the stop comes: late in a 2 s interval. */
const LATE_BEAT_S = { from: 1.5, to: 2.5 };
/** See workspace-loss.e2e.ts: spec ids are read back from the fake by id. */
const RUN = crypto.randomUUID().slice(0, 8);

const project = process.env.E2E_COMPOSE_PROJECT;
if (!project) {
  throw new Error(
    "E2E_COMPOSE_PROJECT is unset: run tests/e2e/run.sh, or source its vars.sh (E2E_UP_ONLY=1)",
  );
}

async function must(...args: string[]): Promise<string> {
  const done = await docker(...args);
  if (done.status !== 0) {
    throw new Error(`docker ${args.join(" ")}: ${done.stderr}`);
  }
  return done.stdout;
}

/** This stack's container of `service`, running or not, and no other stack's. */
async function container(service: string): Promise<string> {
  const ids = (
    await must(
      "ps",
      "-aq",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      "--filter",
      `label=com.docker.compose.service=${service}`,
    )
  )
    .split("\n")
    .filter((id) => id !== "");
  if (ids.length !== 1) {
    throw new Error(`${project} has ${ids.length} ${service} containers`);
  }
  return ids[0] as string;
}

/**
 * A created, not started container that answers to the alias `postgres` on
 * every network `postgres` is on and listens on nothing: started before
 * postgres stops, the name keeps resolving through the stop and a connection
 * that lands on it is refused, as one to a stopped postgres is.
 */
async function createNameHolder(postgres: string): Promise<string> {
  const networks = (
    await must(
      "inspect",
      "-f",
      "{{range $net, $v := .NetworkSettings.Networks}}{{$net}}\n{{end}}",
      postgres,
    )
  )
    .split("\n")
    .filter((net) => net !== "");
  const [first, ...rest] = networks;
  if (first === undefined) throw new Error(`${postgres} is on no network`);
  const image = (
    await must("inspect", "-f", "{{.Config.Image}}", postgres)
  ).trim();
  const id = (
    await must(
      "create",
      "--label",
      `com.docker.compose.project=${project}`,
      "--network",
      first,
      "--network-alias",
      "postgres",
      "--entrypoint",
      "sleep",
      image,
      "600",
    )
  ).trim();
  try {
    for (const net of rest) {
      await must("network", "connect", "--alias", "postgres", net, id);
    }
  } catch (error) {
    await docker("rm", "-f", id);
    throw error;
  }
  return id;
}

async function restartCount(id: string): Promise<number> {
  return Number((await must("inspect", "-f", "{{.RestartCount}}", id)).trim());
}

/** The slack loop restarted after `before` restarts and finished a pass since. */
function slackBack(id: string, before: number): Promise<number> {
  return poll("the slack loop to come back and pass", 120_000, async () => {
    const restarts = await restartCount(id);
    if (restarts <= before) return null;
    const started = (
      await must("inspect", "-f", "{{.State.StartedAt}}", id)
    ).trim();
    const logs = await docker("logs", "--since", started, id);
    return `${logs.stdout}${logs.stderr}`.includes(
      '"message":"Slack pass completed"',
    )
      ? restarts
      : null;
  });
}

/** Seconds since the session's running attempt last had a heartbeat taken. */
async function heartbeatAge(
  container: string,
  sessionId: string,
): Promise<number> {
  if (!/^[0-9a-f-]{36}$/.test(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`);
  }
  const age = await must(
    "exec",
    container,
    "psql",
    "-U",
    "postgres",
    "-d",
    "sessions",
    "-Atc",
    `select extract(epoch from clock_timestamp() - last_heartbeat_at) from attempts where session_id = '${sessionId}' and state = 'running'`,
  );
  return Number(age.trim() || "NaN");
}

/** The API answers 503, or nothing, until it has its database back. */
function apiBack(sessionId: string): Promise<true> {
  return poll("the API to answer again", 120_000, async () => {
    const answer = await api
      .request("GET", `/v1/sessions/${sessionId}`)
      .catch(() => null);
    return answer?.status === 200 ? true : null;
  });
}

/**
 * One session through the outage. Whatever became of the turn, the session
 * takes its next message and is left active; true when the turn itself came
 * through, with every model call made once and its context kept.
 */
async function throughOutage(attempt: number): Promise<boolean> {
  const spec = (name: string) => `dbo-${name}-${RUN}-${attempt}`;
  const created = await api.createSession(scripted(spec("first"), [], "ready"));
  expect(created.status).toBe(201);
  const sessionId = created.body.session_id;
  expect((await api.settleAllowing(sessionId, "1")).status).toBe("completed");
  await api.sessionUntil(
    sessionId,
    "checkpoints turn 1",
    (s) => s.durability.last_checkpointed_turn_id === "1",
  );

  // Ten model calls three seconds apart: the outage begins and ends under
  // the turn, with calls and transcript batches due all through it.
  const steps = Array.from({ length: 9 }, (_, step) => ({
    ...bash(`echo step-${step}`),
    delayMs: 3_000,
  }));
  const long = await api.send(
    sessionId,
    scripted(spec("long"), steps, "all steps done", 3_000),
  );
  await api.modelCallSeen(spec("long"), 2);

  const postgres = await container("postgres");
  const slack = await container("slack");
  const scheduler = await container("scheduler");
  const restartCounts = async () => ({
    slack: await restartCount(slack),
    scheduler: await restartCount(scheduler),
  });
  const restarts = await restartCounts();
  const apiContainer = await container("api");
  const holder = await createNameHolder(postgres);
  let stopAt = new Date();
  try {
    // Started before postgres stops, so the alias is never without an owner.
    // It is up before the beat is picked, so nothing but the stop follows the
    // pick and the stop lands as late in the interval as the pick found it.
    await must("start", holder);
    expect(
      (await must("inspect", "-f", "{{.State.Running}}", holder)).trim(),
    ).toBe("true");
    await poll(
      "a heartbeat late in its interval",
      30_000,
      async () => {
        const age = await heartbeatAge(postgres, sessionId);
        return age >= LATE_BEAT_S.from && age < LATE_BEAT_S.to ? true : null;
      },
      100,
    );
    stopAt = new Date();
    await must("stop", "-t", "10", postgres);
    const down = Date.now();
    try {
      await Bun.sleep(Math.max(0, OUTAGE_MS - (Date.now() - down)));
    } finally {
      await must("start", postgres);
    }
  } finally {
    // After postgres is back, so its name is never without an answer.
    await docker("rm", "-f", holder);
  }

  await apiBack(sessionId);
  const logLines = async (id: string) => {
    const log = await docker("logs", "--since", stopAt.toISOString(), id);
    return `${log.stdout}${log.stderr}`.split("\n");
  };
  const outageLines = await logLines(apiContainer);
  // A loop that exited as the database came back is restarted a moment after
  // the API's line about it: the loops such a line names are given ten
  // seconds, and one that has not restarted by then is counted.
  const named = new Set(outageLines.map(heldOffHost));
  const broughtBack = await poll(
    "the loops a held-off line names to restart",
    10_000,
    async () => {
      const now = restartedLoops(restarts, await restartCounts());
      const waiting = Object.keys(restarts).some(
        (loop) => named.has(loop) && !now.has(loop),
      );
      return waiting ? null : now;
    },
  ).catch(async () => restartedLoops(restarts, await restartCounts()));
  const { unresolved, heldOff } = splitUnresolved(outageLines, broughtBack);
  const slackUnresolved = (await logLines(slack)).filter((line) =>
    line.includes("EAI_AGAIN"),
  );
  const dropped = outageLines.filter((line) =>
    /57P01|terminating connection due to administrator command/.test(line),
  );
  console.log(
    `db outage: API log since the stop has ${unresolved.length} EAI_AGAIN lines (${heldOff.length} held-off lines of restarted loops not counted; restarted: ${[...broughtBack].join(", ") || "none"}) and ${dropped.length} 57P01 lines; slack log has ${slackUnresolved.length} EAI_AGAIN lines`,
  );
  if (dropped[0] !== undefined) {
    console.log(`db outage: first 57P01 line: ${dropped[0].slice(0, 400)}`);
  }
  expect(unresolved).toEqual([]);
  expect(slackUnresolved).toEqual([]);
  // The name holder must not hide the outage: open connections still end 57P01.
  expect(dropped.length).toBeGreaterThan(0);
  const restarted = Date.now();
  expect(await slackBack(slack, restarts.slack)).toBeGreaterThan(
    restarts.slack,
  );
  console.log(
    `db outage: slack loop back and passing ${Date.now() - restarted} ms after the API answered`,
  );
  const turn = await api.settledTurn(sessionId, long.turn_id);
  const calls = await api.modelCalls(spec("long"));
  const completed = turn.status === "completed";
  if (completed) {
    // A held call is the same call, not a new one.
    expect(calls.map((call) => call.step)).toEqual(
      Array.from({ length: steps.length + 1 }, (_, step) => step),
    );
  } else {
    expect(turn).toMatchObject({
      status: "failed",
      terminal_reason: "worker_ownership_lost",
    });
  }

  // Before this held, the next message was 409 CHECKPOINT_UNAVAILABLE and
  // the session went to recovery_required over a CONTEXT_GAP.
  const next = await api.send(
    sessionId,
    scripted(spec("next"), [], "after the outage"),
  );
  expect((await api.settleAllowing(sessionId, next.turn_id)).status).toBe(
    "completed",
  );
  const session = await api.sessionUntil(
    sessionId,
    `checkpoints turn ${next.turn_id}`,
    (s) => s.durability.last_checkpointed_turn_id === next.turn_id,
  );
  expect(session).toMatchObject({ admission_state: "active", attention: null });
  if (completed) {
    const [first] = await api.modelCalls(spec("next"));
    expect(first?.history).toContain(spec("long"));
  }
  console.log(
    `db outage ${sessionId} (attempt ${attempt}): turn ${long.turn_id} ${turn.status}, ${calls.length} model calls, next turn completed`,
  );

  // Frees the slot: the suites after this one need theirs.
  const close = await api.control(sessionId, "close", {
    expected_revision: session.revision,
    reason: "e2e: db outage done",
  });
  expect(close.status).toBe(202);
  return completed;
}

test(
  "a turn running through fifteen seconds without the database, stopped late in a heartbeat interval, completes with its context, and the session takes its next message",
  async () => {
    expect(await throughOutage(1)).toBe(true);
  },
  TIMEOUT,
);
