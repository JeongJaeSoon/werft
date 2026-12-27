// Queued -> seat reserved: a new session, an idle one called back, and one
// whose worker was killed with input left. Times are the database's own.
import { $ } from "bun";
import { bash, scripted } from "../tests/e2e/client.ts";
import {
  inTurn,
  keep,
  query,
  type Sample,
  type Side,
  type Stack,
  stacks,
  table,
} from "./lib.ts";

const samples: Sample[] = [];

async function post(stack: Stack, path: string, body: unknown) {
  const response = await fetch(`${stack.api}${path}`, {
    method: "POST",
    headers: { ...stack.auth, "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  if (response.status >= 300)
    throw new Error(`POST ${path} ${response.status} ${await response.text()}`);
  return (await response.json()) as any;
}

const read = async (stack: Stack, id: string) =>
  (await (
    await fetch(`${stack.api}/v1/sessions/${id}`, { headers: stack.auth })
  ).json()) as any;

async function until(
  what: string,
  check: () => Promise<boolean>,
  ms = 120_000,
) {
  const began = Date.now();
  while (!(await check())) {
    if (Date.now() - began > ms) throw new Error(`timed out: ${what}`);
    await Bun.sleep(300);
  }
}

const idle = (stack: Stack, id: string) =>
  until(`${id} idle`, async () => {
    const s = await read(stack, id);
    return s.status === "idle" && !s.queued_turn_count && !s.current_turn_id;
  });

const worker = async (id: string) =>
  (await $`docker ps -q --filter label=werft.session-id=${id}`.text()).trim();

async function end(stack: Stack, id: string) {
  const s = await read(stack, id);
  await post(stack, `/v1/sessions/${id}/terminate`, {
    expected_revision: s.revision,
    reason: "probe done",
  });
}

const start = async (stack: Stack, message: string) =>
  (await post(stack, "/v1/sessions", { agent_id: stack.agentId, message }))
    .session_id as string;

/** Anywhere in the scheduler's 5 s interval. */
const anyMoment = () => Bun.sleep(500 + Math.random() * 5000);
const short = () => crypto.randomUUID().slice(0, 8);
const text = () => scripted(`probe-${short()}`, [], "done");

await inTurn(20, async (side) => {
  const stack = stacks[side];
  await anyMoment();
  const id = await start(stack, text());
  await idle(stack, id);
  const ms = Number(
    await query(
      stack,
      `SELECT extract(epoch FROM (l.slot_reserved_at - t.created_at)) * 1000
       FROM turns t JOIN worker_launches l ON l.session_id = t.session_id
       WHERE t.session_id = '${id}' ORDER BY l.generation, t.sequence LIMIT 1`,
    ),
  );
  samples.push({ side, what: "new session, queued to seat", ms });
  console.log(side, "new", Math.round(ms));
  await end(stack, id);
});

const BACK = 10;
const waiting: Record<Side, string[]> = { before: [], after: [] };
await inTurn(BACK, async (side) => {
  const id = await start(stacks[side], text());
  await idle(stacks[side], id);
  waiting[side].push(id);
});
for (const id of [...waiting.before, ...waiting.after]) {
  await until(
    `${id} worker gone`,
    async () => (await worker(id)) === "",
    240_000,
  );
}
// The seat goes back after the container: both schedulers settle first.
await Bun.sleep(12_000);
await inTurn(BACK, async (side, round) => {
  const stack = stacks[side];
  const id = waiting[side][round]!;
  await anyMoment();
  await post(stack, `/v1/sessions/${id}/messages`, { message: text() });
  await Bun.sleep(300);
  await idle(stack, id);
  const ms = Number(
    await query(
      stack,
      `SELECT extract(epoch FROM (min(l.slot_reserved_at) - t.created_at)) * 1000
       FROM turns t JOIN worker_launches l
         ON l.session_id = t.session_id AND l.slot_reserved_at > t.created_at
       WHERE t.session_id = '${id}' AND t.sequence = 2 GROUP BY t.created_at`,
    ),
  );
  samples.push({ side, what: "idle session called back, message to seat", ms });
  console.log(side, "back", Math.round(ms));
  await end(stack, id);
});

await inTurn(10, async (side) => {
  const stack = stacks[side];
  const id = await start(
    stack,
    scripted(`gone-${short()}`, [bash("ls")], "done", 60_000),
  );
  await until(
    `${id} runs`,
    async () =>
      (await read(stack, id)).status === "running" && (await worker(id)) !== "",
  );
  await Bun.sleep(3000);
  await post(stack, `/v1/sessions/${id}/messages`, { message: text() });
  await anyMoment();
  const killed = Number(
    await query(
      stack,
      "SELECT extract(epoch FROM clock_timestamp()) * 1000",
    ),
  );
  await $`docker kill ${await worker(id)}`.quiet();
  let row = "";
  try {
    await until(`${id} next seat`, async () => {
      row = await query(
        stack,
        `SELECT extract(epoch FROM a.ended_at) * 1000, extract(epoch FROM l.slot_reserved_at) * 1000
         FROM attempts a JOIN worker_launches l
           ON l.session_id = a.session_id AND l.slot_reserved_at > a.ended_at
         WHERE a.session_id = '${id}' ORDER BY a.started_at, l.generation LIMIT 1`,
      );
      return row !== "";
    });
    const [ended, reserved] = row.split("|").map(Number) as [number, number];
    samples.push({
      side,
      what: "worker gone, seen gone to next seat",
      ms: reserved - ended,
    });
    samples.push({
      side,
      what: "the same runs, kill to next seat",
      ms: reserved - killed,
    });
    console.log(
      side,
      "gone",
      Math.round(reserved - ended),
      "from the kill",
      Math.round(reserved - killed),
    );
  } catch (error) {
    console.log(
      side,
      String(error),
      await query(
        stack,
        `SELECT s.status, s.admission_state, (SELECT string_agg(t.status, ',') FROM turns t WHERE t.session_id = s.id) FROM sessions s WHERE s.id = '${id}'`,
      ),
    );
  }
  await end(stack, id);
});

await table("Waits, ms", samples);
await keep("waits", samples);
