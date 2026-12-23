/**
 * A load run of one scene against a stack tests/e2e/run.sh left up
 * (E2E_UP_ONLY=1, E2E_EXECUTION_SLOT_LIMIT=<slots>, and the
 * WORKER_IDLE_TIMEOUT_SEC it ran with exported here too), with its vars.sh
 * sourced:
 *
 *   bun run scripts/seat-load/main.ts --scenario scripts/seat-load/scenarios/d-s4.json \
 *     --out /path/result.json [--duration-sec 1200] [--max-load5 N]
 *
 * or against a kind stack deploy/kind/up.sh installed, with E2E_OWNER_SECRET
 * taken from its werft Secret as up.sh's kind_owner_cookie does (stack.ts):
 *
 *   ... --stack kind --namespace werft --api-url http://127.0.0.1:13000 \
 *     --kubeconfig ~/.cache/werft/kind/werft-dev/kubeconfig
 *
 * Every owner is a real principal, so a later policy that tells owners
 * apart sees them apart: an agent owner is an agent with its own agent key,
 * a person owner a member with a personal key. Sessions go through the
 * public API only. The run reads the database once at the end, read-only,
 * for the turn, launch, attempt and question times the result is built
 * from, then closes its sessions and waits for the slots to empty, so the
 * next scene starts clean.
 */
import { readFile, writeFile } from "node:fs/promises";
import type {
  Admission,
  Refusal,
} from "../../packages/testkit/src/fakes/bucket.ts";
import {
  deleteAtEnd,
  deleteMadeAgents,
  e2eOwnerCookie,
} from "../../tests/e2e/client.ts";
import { playChat, setUpChat, stats } from "./company-chat.ts";
import {
  admittedRequests,
  apiErrorRow,
  buildRun,
  checksOf,
  fakeDelaySec,
  type LaunchRow,
  lineWaits,
  type OutcomeRow,
  type Planned,
  plannedTurn,
  RequestError,
  type RequestRow,
  type RunInput,
  refusedRequests,
  type SessionInfo,
  type TurnRow,
  turnResults,
} from "./report.ts";
import {
  bucketSpecOf,
  companyTurn,
  modelOnlyNotes,
  type Opening,
  openingsOf,
  parseScenario,
  rngOf,
  scriptedTurn,
  spreadSeconds,
  turnSeconds,
  workSeconds,
} from "./scenario.ts";
import { execArgv, psqlArgv, stackName, stackOf } from "./stack.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
const scenarioPath = args.get("--scenario");
const outPath = args.get("--out");
if (!scenarioPath || !outPath) {
  throw new Error(
    "usage: main.ts --scenario <file> --out <file> [--duration-sec N] [--max-load5 N] [--stack kind --namespace <ns> --api-url <url> --kubeconfig <file>]",
  );
}
const stack = stackOf(args, process.env);
const { apiUrl } = stack;
const scenario = parseScenario(
  JSON.parse(await readFile(scenarioPath, "utf8")),
);
const until = Number(args.get("--duration-sec") ?? scenario.duration_sec);
const POLL_MS = 2000;
const random = rngOf(scenario.seed + 1);
const log = (...parts: unknown[]) =>
  console.error(`[seat-load ${scenario.id}]`, ...parts);

type Auth = { cookie: string } | { key: string };
async function call<T>(
  auth: Auth,
  method: string,
  path: string,
  body?: unknown,
  expect = 200,
): Promise<T> {
  const headers: Record<string, string> =
    "cookie" in auth
      ? { cookie: auth.cookie, "x-requested-with": "werft-web" }
      : { authorization: `Bearer ${auth.key}` };
  if (method === "POST") headers["idempotency-key"] = crypto.randomUUID();
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status !== expect) {
    throw new RequestError(
      method,
      path,
      response.status,
      `${method} ${path} answered ${response.status}, expected ${expect}: ${text.slice(0, 300)}`,
    );
  }
  return (text === "" ? null : JSON.parse(text)) as T;
}

async function pool<T>(
  items: T[],
  width: number,
  run: (item: T) => Promise<void>,
) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: width }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift())
        await run(item);
    }),
  );
}

async function sh(command: string[]): Promise<string> {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new Error(
      `${command.slice(0, 3).join(" ")} exited ${code}: ${err.slice(0, 300)}`,
    );
  return out.trim();
}

const psql = (sql: string) => sh(psqlArgv(stack, sql));
const host = async () => ({
  load5: Number(
    (await sh(["sysctl", "-n", "vm.loadavg"]))
      .replace(/[{}]/g, "")
      .trim()
      .split(/\s+/)[1],
  ),
  containers: (await sh(["docker", "ps", "-q"])).split("\n").filter(Boolean)
    .length,
});

// Numbers taken past two runnable processes per core measure the host, not
// the scheduler; such a run is no baseline.
const cores = Number(await sh(["sysctl", "-n", "hw.ncpu"]));
const maxLoad5 = Number(args.get("--max-load5") ?? cores * 2);
const loadNow = (await host()).load5;
if (loadNow >= maxLoad5) {
  throw new Error(
    `load5 is ${loadNow}, at or past --max-load5 ${maxLoad5}: wait for the host to calm down`,
  );
}

// A company scene (FORMAT.md): its provider limits are the fake model's
// buckets, so the stack must run with them; its chat needs the mock Slack.
const messagesUrl = process.env.E2E_MESSAGES_URL ?? "";
const slackUrl = process.env.E2E_SLACK_URL ?? "";
const bucketNow = await sh(
  execArgv(stack, "fake-messages", ["printenv", "FAKE_MESSAGES_BUCKET"]),
).catch(() => "");
if (scenario.provider && bucketNow !== bucketSpecOf(scenario.provider)) {
  throw new Error(
    `the stack's FAKE_MESSAGES_BUCKET is "${bucketNow}", the scene's provider ${bucketSpecOf(scenario.provider)}: start the stack with that value`,
  );
}
if (scenario.req_gap_sec !== undefined && !messagesUrl) {
  throw new Error("a company scene reads the fake model's E2E_MESSAGES_URL");
}
if (scenario.chat && !slackUrl) {
  throw new Error(
    "a chat scene needs the mock Slack: start the stack with E2E_SLACK=1",
  );
}

// ---- setup: the first owner, a team, the agents and the people
const owner: Auth = { cookie: await e2eOwnerCookie(apiUrl) };
const limits = await call<{
  limits: { execution_slot_limit: number };
  usage: { execution_slots_used: number };
}>(owner, "GET", "/v1/limits");
if (limits.limits.execution_slot_limit !== scenario.slots) {
  throw new Error(
    `the stack has ${limits.limits.execution_slot_limit} slots, the scene ${scenario.slots}: start it with E2E_EXECUTION_SLOT_LIMIT=${scenario.slots}`,
  );
}
if (limits.usage.execution_slots_used !== 0) {
  throw new Error(
    `${limits.usage.execution_slots_used} slots are still held: an earlier run has not drained`,
  );
}
const { items: connections } = await call<{
  items: { id: string; models: string[] }[];
}>(owner, "GET", "/v1/connections");
const connection = connections[0];
const model = connection?.models[0];
if (!connection || !model)
  throw new Error("the stack offers no connection with a model");
const tag = crypto.randomUUID().slice(0, 8);
const me = await call<{ user: { id: string } }>(owner, "GET", "/v1/auth/me");
const { team } = await call<{ team: { id: string } }>(
  owner,
  "POST",
  "/v1/teams",
  { name: `seat-${tag}` },
  201,
);
await call(owner, "POST", `/v1/teams/${team.id}/members`, {
  user_id: me.user.id,
});

// Disposed when the script ends, also when a step below throws.
await using _agents = { [Symbol.asyncDispose]: deleteMadeAgents };

async function makeAgent(slug: string) {
  const made = await call<{
    agent: { id: string; activation_revision: number };
    versions: { id: string }[];
  }>(
    owner,
    "POST",
    "/v1/agents",
    {
      slug,
      name: slug,
      managing_team_id: team.id,
      // An agent with no budget runs for no one: one the scene never reaches.
      monthly_budget_usd: 1_000_000,
      card: {
        role: "load",
        instructions: "Do what the scripted prompt says.",
        language: "en",
        model,
        capabilities: { mcp: null },
        rules: [],
      },
    },
    201,
  );
  deleteAtEnd(apiUrl, "cookie" in owner ? owner.cookie : "", made.agent.id);
  const { release } = await call<{ release: { id: string } }>(
    owner,
    "POST",
    `/v1/agents/${made.agent.id}/releases`,
    {
      version_id: made.versions[0]?.id,
      connection_id: connection?.id,
    },
  );
  await call(owner, "POST", `/v1/agents/${made.agent.id}/activate`, {
    release_id: release.id,
    expected_revision: made.agent.activation_revision,
  });
  return { agentId: made.agent.id, releaseId: release.id };
}

const SCOPES = ["sessions:read", "sessions:write", "sessions:control"];
const openings = openingsOf(scenario, until);
type Principal = {
  kind: "person" | "agent";
  releaseId: string;
  key: string;
  answer: Auth;
};
const principals = new Map<string, Principal>();
const owners = [
  ...new Map<string, "person" | "agent">([
    ...openings.map((o) => [o.owner, o.ownerKind] as const),
    // Every person of the chat is a member to link, sessions or not.
    ...Array.from(
      { length: scenario.chat?.people ?? 0 },
      (_, i) => [`p${i}`, "person"] as const,
    ),
  ]).entries(),
];
const people = owners.some(([, kind]) => kind === "person")
  ? await makeAgent(`seat-${tag}-people`)
  : null;
const anon = {
  "content-type": "application/json",
  "x-requested-with": "werft-web",
};
await pool(owners, 6, async ([name, kind]) => {
  if (kind === "agent") {
    const agent = await makeAgent(
      `seat-${tag}-${name}`.toLowerCase().slice(0, 60),
    );
    const made = await call<{ secret: string }>(
      owner,
      "POST",
      "/v1/api-keys",
      {
        kind: "agent",
        name: `seat-${tag}-${name}`.slice(0, 60),
        agent_id: agent.agentId,
        scopes: SCOPES,
      },
      201,
    );
    principals.set(name, {
      kind,
      releaseId: agent.releaseId,
      key: made.secret,
      answer: owner,
    });
    return;
  }
  const email = `seat-${tag}-${name}@example.test`.toLowerCase();
  const password = crypto.randomUUID();
  const invite = await call<{ invite_token: string }>(
    owner,
    "POST",
    "/v1/invites",
    { email, role: "member" },
    201,
  );
  const accepted = await fetch(`${apiUrl}/v1/invites/accept`, {
    method: "POST",
    headers: { ...anon, "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({
      token: invite.invite_token,
      password,
      display_name: name,
    }),
  });
  if (accepted.status !== 200)
    throw new Error(
      `invite accept answered ${accepted.status}: ${(await accepted.text()).slice(0, 300)}`,
    );
  const login = await fetch(`${apiUrl}/v1/auth/login`, {
    method: "POST",
    headers: { ...anon, "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify({ email, password }),
  });
  const cookie = login.headers
    .getSetCookie()
    .find((v) => v.startsWith("__Host-werft_session="))
    ?.split(";")[0];
  if (login.status !== 200 || !cookie)
    throw new Error(`member login answered ${login.status}`);
  const member: Auth = { cookie };
  const self = await call<{ user: { id: string } }>(
    member,
    "GET",
    "/v1/auth/me",
  );
  await call(owner, "POST", `/v1/teams/${team.id}/members`, {
    user_id: self.user.id,
  });
  const made = await call<{ secret: string }>(
    member,
    "POST",
    "/v1/api-keys",
    { kind: "personal", scopes: SCOPES },
    201,
  );
  principals.set(name, {
    kind,
    releaseId: people?.releaseId ?? "",
    key: made.secret,
    answer: member,
  });
});
log(
  `set up ${owners.length} owners, ${openings.length} sessions to open over ${until} s`,
);

const chatChannels = scenario.chat
  ? await setUpChat({
      apiUrl,
      slackUrl,
      owner: { cookie: "cookie" in owner ? owner.cookie : "" },
      workspaceId:
        (
          await call<{ workspace: { id: string } | null }>(
            owner,
            "GET",
            "/v1/auth/me",
          )
        ).workspace?.id ?? "",
      tag,
      chat: scenario.chat,
      makeAgent,
      person: (index) => {
        const answer = principals.get(`p${index}`)?.answer;
        if (!answer || !("cookie" in answer))
          throw new Error(`chat person p${index} is no member`);
        return answer;
      },
    })
  : [];
if (scenario.chat) log(`chat: ${chatChannels.length} channels set up`);

// ---- run
const hostStart = await host();
const sessions: Record<string, SessionInfo & { key: string }> = {};
let apiErrors = 0;
// Both are set once the attached sessions hold their slots: t0 of the scene.
let started = Number.POSITIVE_INFINITY;
let stopAt = Number.POSITIVE_INFINITY;
// Each error counted in apiErrors, by time, route and status.
const apiErrorList: ReturnType<typeof apiErrorRow>[] = [];
function noteError(error: unknown, logAlways = false) {
  apiErrors += 1;
  apiErrorList.push(apiErrorRow(error, started, Date.now()));
  if (logAlways || apiErrors <= 5) log(String(error));
}
// A company scene's long job ends once its work is done.
const workLeft = new Map(
  openings.flatMap((o) =>
    o.continuous && o.work ? [[o, workSeconds(o.work, random)] as const] : [],
  ),
);
const working = (o: Opening) => (workLeft.get(o) ?? 1) > 0;
// Every company turn sent, by spec id: its group and the scene's length for it.
const planned: Planned = new Map();
// A company turn a person sent: when, and the spec id its model calls carry.
const sentTurns: { spec: string; tag: string | null; sentMs: number }[] = [];

function nextTurn(o: Opening): string {
  const ask = o.humanWait !== null && random() < o.humanWait.prob;
  const seconds = turnSeconds(o, random);
  if (scenario.req_gap_sec === undefined || o.model === null)
    return scriptedTurn(seconds, ask ? random() : null);
  const left = workLeft.get(o);
  if (left !== undefined) workLeft.set(o, left - seconds);
  const turn = companyTurn(
    seconds,
    ask ? random() : null,
    scenario.req_gap_sec,
    o.model,
  );
  planned.set(turn.id, plannedTurn(o, seconds, turn, ask));
  if (!o.continuous)
    sentTurns.push({ spec: turn.id, tag: o.tag, sentMs: Date.now() });
  return turn.text;
}

async function answerQuestions(
  id: string,
  o: Opening,
  p: Principal,
  seen: Set<string>,
) {
  if (o.humanWait === null) return;
  const { items } = await call<{
    items: { request_id: string; kind: string }[];
  }>({ key: p.key }, "GET", `/v1/sessions/${id}/pending-requests`);
  for (const item of items) {
    if (item.kind !== "question" || seen.has(item.request_id)) continue;
    seen.add(item.request_id);
    const wait = spreadSeconds(o.humanWait.wait, random) * 1000;
    setTimeout(
      () => {
        call(p.answer, "POST", `/v1/sessions/${id}/answers`, {
          request_id: item.request_id,
          kind: "question",
          answers: [{ question_id: "q0", selected_option_ids: ["q0o0"] }],
        }).catch((error) => noteError(error));
      },
      Math.min(wait, Math.max(0, stopAt - Date.now())),
    );
  }
}

// A loop's next turn is always in line (the model's `continuous`). One ahead
// is not enough: two turns shorter than a poll leave its worker idle, and
// main stops an idle worker as soon as a session waits for a slot.
const AHEAD = 2;
async function queueNext(id: string, o: Opening, key: string) {
  await call(
    { key },
    "POST",
    `/v1/sessions/${id}/messages`,
    { message: nextTurn(o) },
    202,
  );
}

async function open(o: Opening): Promise<string> {
  const p = principals.get(o.owner);
  if (!p) throw new Error(`no principal for ${o.owner}`);
  const { session_id: id } = await call<{ session_id: string }>(
    { key: p.key },
    "POST",
    "/v1/sessions",
    { agent_release_id: p.releaseId, message: nextTurn(o) },
    201,
  );
  sessions[id] = {
    owner: o.owner,
    ownerKind: o.ownerKind,
    kind: o.kind,
    continuous: o.continuous,
    attached: o.at === null,
    tag: o.tag,
    key: p.key,
  };
  if (o.continuous)
    for (let q = 0; q < AHEAD && working(o); q += 1)
      await queueNext(id, o, p.key);
  return id;
}

async function drive(o: Opening, opened?: string) {
  if (opened === undefined) {
    await Bun.sleep(Math.max(0, started + (o.at ?? 0) * 1000 - Date.now()));
    if (Date.now() >= stopAt) return;
  }
  const p = principals.get(o.owner);
  if (!p) throw new Error(`no principal for ${o.owner}`);
  const auth = { key: p.key };
  const id = opened ?? (await open(o));
  let left = o.turns;
  const seen = new Set<string>();
  while (Date.now() < stopAt) {
    await Bun.sleep(POLL_MS * (0.75 + 0.5 * random()));
    try {
      const s = await call<{
        current_turn_id: string | null;
        queued_turn_count: number;
      }>(auth, "GET", `/v1/sessions/${id}`);
      await answerQuestions(id, o, p, seen);
      if (o.continuous) {
        for (
          let q = s.queued_turn_count;
          q < AHEAD && Date.now() < stopAt && working(o);
          q += 1
        )
          await queueNext(id, o, p.key);
        continue;
      }
      if (s.current_turn_id !== null || s.queued_turn_count > 0) continue;
      left -= 1;
      if (left <= 0 && random() >= o.nextMessage.prob) return;
      await Bun.sleep(
        Math.min(
          spreadSeconds(o.nextMessage.delay, random) * 1000,
          Math.max(0, stopAt - Date.now()),
        ),
      );
      if (Date.now() < stopAt)
        await call(
          auth,
          "POST",
          `/v1/sessions/${id}/messages`,
          { message: nextTurn(o) },
          202,
        );
    } catch (error) {
      noteError(error);
    }
  }
}

// The model's start_attached sessions hold their slots at t=0: open them
// first and start the clock once every one of them has its turn running.
const attached = openings.filter((o) => o.at === null);
const attachedIds = await Promise.all(attached.map((o) => open(o)));
if (attachedIds.length > scenario.slots)
  throw new Error("more sessions start attached than the stack has slots");
const attachedList = `'{${attachedIds.join(",")}}'::uuid[]`;
for (let i = 0; attachedIds.length > 0; i += 1) {
  const running = Number(
    await psql(
      `select count(distinct session_id) from turns where session_id = any(${attachedList}) and started_at is not null`,
    ),
  );
  if (running === attachedIds.length) break;
  if (i === 150)
    throw new Error(
      `${running} of ${attachedIds.length} attached sessions running after 5 min`,
    );
  await Bun.sleep(2000);
}
const t0 = Number(await psql("select extract(epoch from clock_timestamp())"));
started = Date.now();
stopAt = started + until * 1000;
log(`t0: ${attachedIds.length} sessions hold their slots`);

// The fake model keeps its last 1,000 calls: read them often, keeping each
// spec's first call (the log stamps a call once the fake's own delay is spent).
const firstCall = new Map<string, number>();
// The fake model's 429s and the requests it let through, each once, read
// past the last one held.
const refusals: Refusal[] = [];
const admissions: Admission[] = [];
async function readLog<T extends { n: number }>(path: string, held: T[]) {
  const after = held.at(-1)?.n ?? 0;
  const more = await fetch(`${messagesUrl}${path}?after=${after}`);
  if (!more.ok)
    throw new RequestError(
      "GET",
      path,
      more.status,
      `${path} answered ${more.status}`,
    );
  held.push(...((await more.json()) as T[]));
}
async function readBucketLogs() {
  if (!scenario.provider) return;
  await readLog("/refused", refusals);
  await readLog("/admitted", admissions);
}
let pollingCalls = scenario.req_gap_sec !== undefined;
const callPoll = (async () => {
  while (pollingCalls) {
    try {
      const response = await fetch(`${messagesUrl}/requests`);
      const entries = (await response.json()) as {
        at: string;
        spec_id: string | null;
      }[];
      for (const entry of entries)
        if (entry.spec_id !== null && !firstCall.has(entry.spec_id))
          firstCall.set(entry.spec_id, Date.parse(entry.at));
      await readBucketLogs();
    } catch (error) {
      noteError(error);
    }
    await Bun.sleep(2000);
  }
})();
const chatDone =
  scenario.chat === undefined
    ? Promise.resolve(null)
    : playChat({
        slackUrl,
        chat: scenario.chat,
        channels: chatChannels,
        tag,
        startedMs: started,
        stopAtMs: stopAt,
        random,
        onError: (error) => noteError(error),
      });

await Promise.all(
  openings.map((o) =>
    drive(
      o,
      o.at === null ? attachedIds[attached.indexOf(o)] : undefined,
    ).catch((error) => noteError(error, true)),
  ),
);
await Bun.sleep(Math.max(0, stopAt - Date.now()));
// The chat waits up to 120 s more for its last mentions' answers.
const chat = await chatDone;
pollingCalls = false;
await callPoll;
await readBucketLogs().catch((error) => noteError(error, true));

// ---- measure, read-only
const ids = Object.keys(sessions);
if (!ids.every((id) => /^[0-9a-f-]{36}$/.test(id)))
  throw new Error("a session id is not a uuid");
const list = `'{${ids.join(",")}}'::uuid[]`;
const epoch = (column: string) => `extract(epoch from ${column}) - ${t0}`;
const rows = JSON.parse(
  await psql(`select json_build_object(
  'turns', coalesce((select json_agg(json_build_object('session_id', session_id, 'sequence', sequence,
    'created', ${epoch("created_at")}, 'started', ${epoch("started_at")}, 'ended', ${epoch("ended_at")}))
    from turns where session_id = any(${list})), '[]'),
  'launches', coalesce((select json_agg(json_build_object('session_id', w.session_id,
    'reserved', ${epoch("w.slot_reserved_at")}, 'released', ${epoch("w.slot_released_at")},
    'drain_requested', ${epoch("w.drain_requested_at")},
    'claimed', (select ${epoch("min(a.started_at)")} from attempts a where a.execution_id = w.execution_id)))
    from worker_launches w where w.session_id = any(${list})), '[]'),
  'requests', coalesce((select json_agg(json_build_object('session_id', session_id,
    'created', ${epoch("created_at")}, 'answered', ${epoch("answered_at")},
    'settled', ${epoch("settled_at")}, 'parked', ${epoch("parked_at")}, 'reason', settled_reason))
    from pending_requests where session_id = any(${list})), '[]'))`),
) as { turns: TurnRow[]; launches: LaunchRow[]; requests: RequestRow[] };
// How each company turn ended; its message is the GATE-SPEC the run sent.
const outcomes = JSON.parse(
  await psql(`select coalesce(json_agg(json_build_object(
    'spec_id', substring(message from '"id":"(seat-[0-9a-f-]+)"'),
    'session_id', session_id, 'sequence', sequence, 'status', status, 'reason', terminal_reason,
    'started', ${epoch("started_at")}, 'ended', ${epoch("ended_at")})), '[]')
    from turns where session_id = any(${list}) and message ~ '"id":"seat-'`),
) as OutcomeRow[];
const hostEnd = await host();

const window: [number, number] = scenario.window ?? [0, until];
const fairOwners = [...new Set(openings.map((o) => o.owner))].filter((owner) =>
  openings
    .filter((o) => o.owner === owner)
    .every((o) => o.continuous && (o.at ?? 0) <= window[0]),
);
const idleTimeout = Number(process.env.WORKER_IDLE_TIMEOUT_SEC ?? 1800);
const input: RunInput = {
  scenario,
  slots: scenario.slots,
  until,
  window,
  sampleSec:
    scenario.sample_sec ?? Math.max(1, Math.round(scenario.duration_sec / 360)),
  idleTimeoutSec: idleTimeout,
  sessions,
  fairOwners,
  turns: rows.turns,
  launches: rows.launches,
  requests: rows.requests,
};
const run = buildRun(input);
const { checks, raw } = checksOf(run, input, openings);
const notes = [
  ...modelOnlyNotes(scenario),
  ...(until < idleTimeout
    ? [
        `the run (${until} s) is shorter than WORKER_IDLE_TIMEOUT_SEC (${idleTimeout} s): an idle worker's release falls outside the window`,
      ]
    : []),
  ...(Math.max(hostStart.load5, hostEnd.load5) >= 36
    ? ["load5 reached 36 or more on this host: attach times may be inflated"]
    : []),
];
// FORMAT.md's company fields. By owner group, of the turns people sent in the
// window: `start` waits for the turn to start (turns table), and
// `start_and_model` for its first model call (the fake model's log, so it
// holds that call's own delay too). `started_to_model` is that call counted
// from the turn's start, so the wait before the turn started stays out of it.
const startedAt = new Map(outcomes.map((o) => [o.spec_id, o.started]));
const inWindow = (sec: number) => sec >= window[0] && sec <= window[1];
const shortByTag = Object.fromEntries(
  [...new Set(sentTurns.map((s) => s.tag ?? "none"))].map((group) => {
    const sent = sentTurns.filter(
      (s) =>
        (s.tag ?? "none") === group && inWindow((s.sentMs - started) / 1000),
    );
    const reached = sent.flatMap((s) => {
      const at = firstCall.get(s.spec);
      return at === undefined ? [] : [(at - s.sentMs) / 1000];
    });
    const afterStart = sent.flatMap((s) => {
      const at = firstCall.get(s.spec);
      const began = startedAt.get(s.spec);
      return at === undefined || began == null
        ? []
        : [(at - started) / 1000 - began];
    });
    const starts = rows.turns.flatMap((t) => {
      const info = sessions[t.session_id];
      return info &&
        !info.continuous &&
        (info.tag ?? "none") === group &&
        t.started !== null &&
        inWindow(t.created)
        ? [t.started - t.created]
        : [];
    });
    return [
      group,
      {
        sent: sent.length,
        start: stats(starts),
        start_and_model: stats(reached),
        started_to_model: stats(afterStart),
        no_model_call: sent.length - reached.length,
      },
    ];
  }),
);
// `model.line_wait` (see lineWaits) is each agent's later model calls' wait in
// the provider's line, from the requests the fake let through.
const bucket = scenario.provider
  ? await fetch(`${messagesUrl}/bucket`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
  : null;
const company =
  scenario.req_gap_sec === undefined && scenario.chat === undefined
    ? {}
    : {
        chat,
        short_by_tag: shortByTag,
        turn_results: turnResults(outcomes, planned),
        model: scenario.provider
          ? {
              order: scenario.provider.order ?? null,
              limits_rpm_itpm_otpm: [
                scenario.provider.rpm,
                scenario.provider.itpm,
                scenario.provider.otpm,
              ],
              n429: (bucket as { refused?: number } | null)?.refused ?? null,
              bucket,
              refused_requests: refusedRequests(refusals, started, planned),
              admitted_requests: admittedRequests(admissions, started, planned),
              line_wait: lineWaits(admissions, planned, {
                delaySec: fakeDelaySec(process.env.FAKE_MESSAGES_LATENCY),
                startedMs: started,
                window,
              }),
            }
          : null,
      };
const share = Math.max(
  1,
  Math.floor((scenario.slots * (scenario.share_pct ?? 10)) / 100),
);
const result = {
  id: scenario.id,
  case: scenario.id,
  description: scenario.description,
  source: "real",
  api_errors_note:
    "run.api_errors counts every failed try: a Slack event is tried up to 4 times (Slack's retries) and each failed try counts once; any 2xx answer is a success. Runs before this field counted a failed event once and took only 200.",
  scenario,
  policies: {
    "real-FIFO": {
      slots: scenario.slots,
      share,
      hold_sec: 0,
      long_cap: null,
      samples: run.samples,
      waits: run.waits,
      never_served: run.neverServed,
      metrics: run.metrics,
      extra: run.extra,
      checks,
      check_inputs: raw,
    },
  },
  run: {
    git_sha: await sh(["git", "rev-parse", "HEAD"]),
    generated_at: new Date().toISOString(),
    effective_duration_sec: until,
    window,
    host: {
      load5_start: hostStart.load5,
      load5_end: hostEnd.load5,
      containers_start: hostStart.containers,
      containers_end: hostEnd.containers,
    },
    stack: {
      kind: stack.kind,
      project: stackName(stack),
      slots: scenario.slots,
      worker_idle_timeout_sec: idleTimeout,
      fake_messages_latency: process.env.FAKE_MESSAGES_LATENCY ?? "",
      fake_messages_bucket: bucketNow,
      slack: scenario.chat !== undefined,
    },
    t0_epoch: t0,
    sessions_opened: ids.length,
    sessions: Object.fromEntries(
      Object.entries(sessions).map(([id, { key: _, ...info }]) => [id, info]),
    ),
    api_errors: apiErrors,
    api_error_list: apiErrorList,
    notes,
    rows,
  },
  ...company,
};
await writeFile(outPath, `${JSON.stringify(result, null, 1)}\n`);
log("metrics", JSON.stringify(run.metrics));

// ---- clean up for the next scene: close every session, wait for the slots
// Terminate, not close: the numbers are taken, and a close would wait out
// running turns and open questions.
let cleanupErrors = 0;
await pool(ids, 8, async (id) => {
  const auth = { key: sessions[id]?.key ?? "" };
  try {
    const s = await call<{ revision: number; status: string }>(
      auth,
      "GET",
      `/v1/sessions/${id}`,
    );
    if (s.status === "terminated" || s.status === "closed") return;
    const response = await fetch(`${apiUrl}/v1/sessions/${id}/terminate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${auth.key}`,
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        expected_revision: s.revision,
        reason: "load run ended",
      }),
    });
    if (response.status >= 300)
      throw new Error(
        `terminate answered ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
  } catch (error) {
    cleanupErrors += 1;
    if (cleanupErrors <= 3) log(String(error));
  }
});
for (let i = 0; i < 180; i += 1) {
  const now = await call<{ usage: { execution_slots_used: number } }>(
    owner,
    "GET",
    "/v1/limits",
  );
  if (now.usage.execution_slots_used === 0) break;
  if (i === 179)
    log(`${now.usage.execution_slots_used} slots still held after 15 min`);
  await Bun.sleep(5000);
}
