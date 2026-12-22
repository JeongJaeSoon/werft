#!/usr/bin/env node
// Stop scenes on a verify run: a session's worker is stopped (idle exit,
// docker stop, docker kill, a slot taken back, storage blocked) and the
// session goes on. Each scene prints one JSON line with its checks:
//   a  the session stays active
//   b  the new worker restores the revision the old one committed last
//   c  the next turn reads the file an earlier turn wrote
//   d  the first line of the input the model is sent for the next turn
//   e  the old worker's log order, signal to exit within 120 s, exit 0
//   f  the slot comes back: a new worker starts
//
//   stop-resume.mjs <run id> [scene ...]    scenes: a b c d e1 e2 f g g2 gt gx h (default all)
//
// Needs, on a run up.sh started with WORKER_IDLE_TIMEOUT_SEC=60 and
// VERIFY_SLOT_LIMIT=2: the owner's cookie (web-user.mjs bootstrap and login
// owner, then ap_store_keys) and the owner's personal key (web-user.mjs key
// owner personal sessions:read,sessions:write,sessions:control). It makes its
// own agent, whose card allows every tool. Worker logs, the scenes' event
// streams and summary.json go to evidence/stop-resume-<time>/.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseRunState } from "./run-state.mjs";

// The product's stop grace (local-docker stopTimeoutSeconds, the Pod's
// terminationGracePeriodSeconds); a worker container carries no StopTimeout,
// so a bare `docker stop` would kill it after Docker's 10 s.
const STOP_GRACE_SEC = 120;
// The worker's empty-input poll; the margin on top of one idle time.
const INPUT_POLL_SEC = 20;
const CUT_OFF_LINE = "The request before this one was cut off midway. It was:";
const STOPPED_LINE =
  "While this session was idle, the background work it had left running was stopped";
const TERMINAL = [
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "outcome_unknown",
];
const ALL_SCENES = [
  "a",
  "b",
  "c",
  "d",
  "e1",
  "e2",
  "f",
  "g",
  "g2",
  "gt",
  "gx",
  "h",
];
const NAMED = ALL_SCENES;

const [runArg, ...picked] = process.argv.slice(2);
if (!runArg) {
  console.error(
    `usage: stop-resume.mjs <run id> [scene ...]  (${NAMED.join(" ")})`,
  );
  process.exit(2);
}
const scenes = picked.length > 0 ? picked : ALL_SCENES;
for (const scene of scenes)
  if (!NAMED.includes(scene)) {
    console.error(`stop-resume.mjs: no scene '${scene}' (${NAMED.join(" ")})`);
    process.exit(2);
  }
const root =
  process.env.VERIFY_AP_ROOT ??
  join(process.env.TMPDIR ?? tmpdir(), "verify-werft");
const run = runArg.includes("/")
  ? runArg
  : join(root, runArg.replace(/^verify-ap-/, ""));
const state = parseRunState(readFileSync(join(run, "state.env"), "utf8"));
const project = state.COMPOSE_PROJECT_NAME;
const installation = state.EXECUTION_INSTALLATION_ID;
if (!/^verify-ap-/.test(project ?? "") || installation !== project) {
  console.error(`stop-resume.mjs: ${run} is not a verify-ap run`);
  process.exit(1);
}
const apiUrl = state.VERIFY_API;
const idleSec = Number(state.VERIFY_WORKER_IDLE_SEC ?? "120");
const slots = Number(state.EXECUTION_SLOT_LIMIT ?? "3");
const key = readFileSync(join(run, "keys", "owner"), "utf8").trim();
const cookie = readFileSync(join(run, "cookie.owner"), "utf8").trim();
const evidence = join(
  run,
  "evidence",
  `stop-resume-${new Date().toISOString().replace(/[:.]/g, "-")}`,
);
mkdirSync(evidence, { recursive: true });

// ---------------------------------------------------------------- docker

const docker = (args) => execFileSync("docker", args, { encoding: "utf8" });
const children = new Set();
/** Worker containers of this installation, by id, as Docker reports them. */
const workers = new Map();

function follow(id, session, startedAt) {
  const worker = {
    id,
    session,
    startedAt,
    lines: [],
    diedAt: undefined,
    exitCode: undefined,
  };
  workers.set(id, worker);
  const file = join(
    evidence,
    `worker-${session.slice(0, 8)}-${id.slice(0, 12)}.log`,
  );
  const logs = spawn("docker", ["logs", "-f", id], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(logs);
  logs.on("exit", () => children.delete(logs));
  for (const stream of [logs.stdout, logs.stderr]) {
    let rest = "";
    stream.on("data", (chunk) => {
      appendFileSync(file, chunk);
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const line of parts) {
        try {
          const entry = JSON.parse(line);
          if (typeof entry.event === "string")
            worker.lines.push({
              at: Date.parse(entry.timestamp),
              event: entry.event,
              fields: entry.fields ?? {},
            });
        } catch {}
      }
    });
  }
}

function watchWorkers() {
  const events = spawn(
    "docker",
    [
      "events",
      "--filter",
      "type=container",
      "--filter",
      `label=werft.installation=${installation}`,
      "--format",
      "{{json .}}",
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  children.add(events);
  let rest = "";
  events.stdout.on("data", (chunk) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    for (const line of parts) {
      if (line.trim() === "") continue;
      const event = JSON.parse(line);
      const id = event.Actor?.ID ?? event.id;
      const attributes = event.Actor?.Attributes ?? {};
      const at = Math.round(Number(event.timeNano) / 1e6);
      const session = attributes["werft.session-id"];
      if (event.Action === "start" && session !== undefined && !workers.has(id))
        follow(id, session, at);
      const worker = workers.get(id);
      if (event.Action === "die" && worker !== undefined) {
        worker.diedAt = at;
        worker.exitCode = Number(attributes.exitCode);
      }
    }
  });
}

function stackContainer(service) {
  const id = docker([
    "ps",
    "-q",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.service=${service}`,
  ]).trim();
  if (id === "" || id.includes("\n"))
    throw new Error(`no single running ${service} container in ${project}`);
  return id;
}

/** Runs `docker <args>` without blocking; resolves with its exit code. */
function dockerAsync(args) {
  const child = spawn("docker", args, {
    stdio: ["ignore", "ignore", "inherit"],
  });
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}

/**
 * The calls fake-messages took for a spec (step reached, no bodies): its
 * control port is on no network a worker reaches, so read it from inside.
 */
function modelRequests(specId) {
  const url = `http://127.0.0.1:4011/requests?spec=${encodeURIComponent(specId)}`;
  const out = docker([
    "exec",
    stackContainer("fake-messages"),
    "bun",
    "-e",
    `process.stdout.write(await (await fetch(${JSON.stringify(url)})).text())`,
  ]);
  return JSON.parse(out);
}

// ---------------------------------------------------------------- API

async function call(route, { method = "GET", body, web = false } = {}) {
  const headers = web
    ? { cookie, "x-requested-with": "werft-web" }
    : { authorization: `Bearer ${key}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST") headers["idempotency-key"] = randomUUID();
  const response = await fetch(apiUrl + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: response.status, json, text };
}

async function must(expected, route, options) {
  const answer = await call(route, options);
  if (answer.status !== expected)
    throw new Error(
      `${options?.method ?? "GET"} ${route}: ${answer.status} ${answer.text.slice(0, 300)}`,
    );
  return answer.json;
}

async function makeAgent() {
  const tag = randomBytes(3).toString("hex");
  const web = { method: "POST", web: true };
  const team = (
    await must(201, "/v1/teams", {
      ...web,
      body: { name: `stop-resume-${tag}` },
    })
  ).team.id;
  const me = (await must(200, "/v1/auth/me", { web: true })).user.id;
  const joined = await call(`/v1/teams/${team}/members`, {
    ...web,
    body: { user_id: me },
  });
  if (joined.status >= 300)
    throw new Error(`team member: ${joined.status} ${joined.text}`);
  const card = {
    role: "stop scenes",
    instructions: "Follow the script.",
    language: "en",
    model: "claude-sonnet-5",
    capabilities: { mcp: null },
    rules: [],
  };
  const made = await must(201, "/v1/agents", {
    ...web,
    body: {
      slug: `stop-resume-${tag}`,
      name: `Stop Resume ${tag}`,
      managing_team_id: team,
      monthly_budget_usd: 1000,
      card,
    },
  });
  agentId = made.agent.id;
  const release = (
    await must(200, `/v1/agents/${made.agent.id}/releases`, {
      ...web,
      body: {
        version_id: made.versions[0].id,
        connection_id: "fake-messages",
        repository_id: "sample-app",
      },
    })
  ).release.id;
  await must(200, `/v1/agents/${made.agent.id}/activate`, {
    ...web,
    body: { release_id: release, expected_revision: -1 },
  });
  return release;
}

let release;
let agentId;
async function createSession(message) {
  const made = await must(201, "/v1/sessions", {
    method: "POST",
    body: { agent_release_id: release, repository_id: "sample-app", message },
  });
  return { sid: made.session_id, tid: made.turn_id };
}
const send = async (sid, message) =>
  (
    await must(202, `/v1/sessions/${sid}/messages`, {
      method: "POST",
      body: { message },
    })
  ).turn_id;
const session = (sid) => must(200, `/v1/sessions/${sid}`);
const turn = (sid, tid) => must(200, `/v1/sessions/${sid}/turns/${tid}`);

async function until(what, probe, ms, every = 1000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end)
      throw new Error(`timed out after ${ms / 1000}s: ${what}`);
    await sleep(every);
  }
}
const settled = (sid, tid, ms = 300_000) =>
  until(
    `turn ${tid} of ${sid} ends`,
    async () => {
      const row = await turn(sid, tid);
      return TERMINAL.includes(row.status) ? row : undefined;
    },
    ms,
    2000,
  );
const workerOf = (sid, not = []) =>
  until(
    `a worker for ${sid}`,
    () =>
      [...workers.values()].find((w) => w.session === sid && !not.includes(w)),
    300_000,
  );
const exited = (worker, ms) =>
  until(
    `worker ${worker.id.slice(0, 12)} exits`,
    () => worker.diedAt !== undefined,
    ms,
  );
const stepAsked = (specId, step = 0) =>
  until(
    `the model is asked for step ${step} of ${specId}`,
    () => modelRequests(specId).some((request) => request.step === step),
    300_000,
  );

/** The session's event stream so far, as { event, data } blocks; the server never closes it. */
async function eventStream(sid, name) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  let text = "";
  try {
    const response = await fetch(`${apiUrl}/v1/sessions/${sid}/events`, {
      headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" },
      signal: controller.signal,
    });
    const decoder = new TextDecoder();
    for await (const chunk of response.body)
      text += decoder.decode(chunk, { stream: true });
  } catch (error) {
    if (error.name !== "AbortError") throw error;
  } finally {
    clearTimeout(timer);
  }
  writeFileSync(join(evidence, `${name}-events.txt`), text);
  return text.split("\n\n").map(parseBlock);
}

const parseBlock = (block) => ({
  event: block.match(/^event: (.*)$/m)?.[1],
  data: block.match(/^data: (.*)$/m)?.[1] ?? "",
});

/** When each answer the engine gave on its own after a turn ended, in ms. */
function afterTurnAnswers(blocks) {
  return blocks.flatMap((b) => {
    if (b.event !== "result") return [];
    const row = JSON.parse(b.data);
    return row.data?.after_turn === true ? [Date.parse(row.occurred_at)] : [];
  });
}

/** Resolves as soon as the session's stream shows an answer the engine gave on its own after a turn. */
async function afterTurnAnswer(sid, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(`${apiUrl}/v1/sessions/${sid}/events`, {
      headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" },
      signal: controller.signal,
    });
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of response.body) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split(
        "\n\n",
      );
      rest = parts.pop() ?? "";
      if (afterTurnAnswers(parts.map(parseBlock)).length > 0) return;
    }
  } catch (error) {
    if (error.name === "AbortError")
      throw new Error(
        `timed out after ${ms / 1000}s: an answer after the turn`,
      );
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  throw new Error("the event stream closed before an answer after the turn");
}

// ---------------------------------------------------------------- scripts

const bash = (command, extra = {}) => ({
  tool: "Bash",
  input: { command, description: "stop scene step", ...extra },
});
// What the model is sent right before a turn's own input, by the line the
// server puts first. The verify stack's fake keeps no request bodies, so a
// spec's `probe` has it look for the text and end its answer with
// [probe:found] or [probe:missing]. The text runs from the end of the line
// into the start of the input, so it is found only when the two touch.
const inputStart = (id) => `GATE-SPEC {"id":"${id}"`;
const LEAD_PROBES = {
  none: () => STOPPED_LINE,
  background: (id) =>
    `Start it again if it is still needed.\n\n${inputStart(id)}`,
  cut_off: (id) => `${CUT_OFF_LINE}\n\n${inputStart(id)}`,
};
function script(id, steps, extra = {}, lead = undefined) {
  const probe =
    lead === undefined
      ? {}
      : { probe: Buffer.from(LEAD_PROBES[lead](id)).toString("base64") };
  return {
    id,
    message: `${inputStart(id)}${JSON.stringify({ steps, final: `${id} done`, ...probe, ...extra }).replace(/^\{/, ",")}`,
  };
}
const tag = randomBytes(3).toString("hex");
const specId = (scene, n) => `sr-${tag}-${scene}${n}`;
const marker = (scene) => ({
  file: `marker-${scene}.txt`,
  token: `stop-resume-${scene}-${randomBytes(6).toString("hex")}`,
});
const writeMarker = (m) => bash(`printf '%s\\n' ${m.token} > ${m.file}`);
const background = bash("sleep 900", { run_in_background: true });

// ---------------------------------------------------------------- checks

const named = (worker, event) =>
  worker.lines.filter((line) => line.event === event);
const lastOf = (worker, event) => named(worker, event).at(-1);
// A turn's own checkpoint logs `published` (point turn_end); a capture a
// finalized turn was owed logs `committed`. Either moves the pointer.
const checkpoints = (worker) =>
  worker.lines.filter(
    (line) =>
      line.event === "worker.checkpoint.committed" ||
      (line.event === "worker.checkpoint.published" &&
        line.fields.point === "turn_end"),
  );

/** Whether `order` appears in the worker's log in that order, each after the one before. */
function inOrder(worker, order) {
  let from = 0;
  const seen = [];
  for (const event of order) {
    const index = worker.lines.findIndex(
      (line, i) => i >= from && line.event === event,
    );
    if (index < 0) return { pass: false, seen, missing: event };
    seen.push(event);
    from = index + 1;
  }
  return { pass: true, seen };
}

/**
 * The first line of turn `tid`'s input, from its answer's probe (LEAD_PROBES)
 * and the turn's `prepended_turn_id`, which names the cut-off turn put first.
 */
function leadCheck(blocks, tid, turnRow, lead, cutTid) {
  const answer = blocks.find(
    (b) =>
      b.data.includes(`"turn_id":"${tid}"`) &&
      /\[probe:(found|missing)\]/.test(b.data),
  );
  const probe = answer?.data.match(/\[probe:(found|missing)\]/)?.[1] ?? null;
  const prepended = turnRow.prepended_turn_id ?? null;
  const pass =
    probe === (lead === "none" ? "missing" : "found") &&
    prepended === (lead === "cut_off" ? cutTid : null);
  const firstLine = {
    none: "(the turn's own input)",
    background: `${STOPPED_LINE}…`,
    cut_off: CUT_OFF_LINE,
  }[lead];
  return {
    pass,
    expected_first_line: firstLine,
    probe,
    prepended_turn_id: prepended,
  };
}

function tookTokenIn(blocks, tid, token) {
  return blocks.some(
    (b) =>
      b.event === "tool_result" &&
      b.data.includes(`"turn_id":"${tid}"`) &&
      b.data.includes(token),
  );
}

/** The checks every resumed scene shares; `old` is the stopped worker, `next` the one that took the next turn. */
async function resumed({
  name,
  sid,
  old,
  next,
  nextTid,
  nextTurn,
  token,
  lead,
  cutTid,
  order,
  signalAt,
}) {
  const row = await session(sid);
  const blocks = await eventStream(sid, name);
  const committed = checkpoints(old).at(-1);
  const restored = lastOf(next, "worker.checkpoint.restored");
  const sequence = inOrder(old, order);
  const released = lastOf(old, "worker.released");
  const withinGrace =
    signalAt === undefined || old.diedAt - signalAt <= STOP_GRACE_SEC * 1000;
  return {
    a: {
      pass: row.admission_state === "active",
      admission_state: row.admission_state,
      status: row.status,
    },
    b: {
      pass:
        committed !== undefined &&
        restored?.fields.revision === committed.fields.revision,
      committed: committed?.fields.revision ?? null,
      restored: restored?.fields.revision ?? null,
    },
    c: {
      pass: tookTokenIn(blocks, nextTid, token),
      file_read_in_turn: nextTid,
    },
    d: leadCheck(blocks, nextTid, nextTurn, lead, cutTid),
    e: {
      pass:
        sequence.pass &&
        released?.fields.released === true &&
        old.exitCode === 0 &&
        withinGrace,
      order: sequence,
      released: released?.fields.released ?? null,
      exit_code: old.exitCode ?? null,
    },
    f: {
      pass: next.startedAt !== undefined && nextTurn.status === "completed",
      next_turn: nextTurn.status,
    },
  };
}

function timings(worker, signalAt) {
  if (signalAt === undefined) return {};
  const committed = checkpoints(worker).find((line) => line.at >= signalAt);
  return {
    signal_to_exit_ms:
      worker.diedAt === undefined ? null : worker.diedAt - signalAt,
    signal_to_commit_ms:
      committed === undefined ? null : committed.at - signalAt,
  };
}

/** Every worker of these sessions gone, so the next scene starts with its slots free. */
async function slotsBack(sids) {
  const mine = () =>
    [...workers.values()].filter((w) => sids.includes(w.session));
  await until(
    "the scene's workers exit",
    () => mine().every((w) => w.diedAt !== undefined),
    (idleSec + 180) * 1000,
    2000,
  );
}

const stop = (worker) =>
  dockerAsync(["stop", "-t", String(STOP_GRACE_SEC), worker.id]);

// ---------------------------------------------------------------- scenes

/** A turn that writes the marker (and leaves a background command when asked), run to its end. */
async function firstTurn(
  scene,
  m,
  { leaveBackground = false, extraSteps = [] } = {},
) {
  const first = script(specId(scene, 1), [
    writeMarker(m),
    ...(leaveBackground ? [background] : []),
    ...extraSteps,
  ]);
  const { sid, tid } = await createSession(first.message);
  const old = await workerOf(sid);
  const done = await settled(sid, tid);
  if (done.status !== "completed")
    throw new Error(`turn 1 ended ${done.status} (${done.terminal_reason})`);
  return { sid, old };
}

async function readBack(scene, sid, old, m, lead) {
  const second = script(specId(scene, 2), [bash(`cat ${m.file}`)], {}, lead);
  const nextTid = await send(sid, second.message);
  const next = await workerOf(sid, [old]);
  const nextTurn = await settled(sid, nextTid);
  return { second, nextTid, next, nextTurn };
}

const SCENES = {
  // Idle exit: the turn's own checkpoint covers it, so the worker just goes.
  async a() {
    const m = marker("a");
    const { sid, old } = await firstTurn("a", m);
    await exited(old, (idleSec + 120) * 1000);
    const { nextTid, next, nextTurn } = await readBack(
      "a",
      sid,
      old,
      m,
      "none",
    );
    const checks = await resumed({
      name: "a",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "none",
      order: ["worker.stopping", "worker.released"],
    });
    await slotsBack([sid]);
    const committed = checkpoints(old).at(-1);
    return {
      sid,
      checks,
      timings: {
        commit_to_exit_ms:
          committed === undefined ? null : old.diedAt - committed.at,
      },
    };
  },

  // docker stop while a background command the last turn left runs: the
  // drain stops it, captures what the turn is owed, and releases.
  async b() {
    const m = marker("b");
    const { sid, old } = await firstTurn("b", m, { leaveBackground: true });
    await sleep(5000);
    const signalAt = Date.now();
    await stop(old);
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const { nextTid, next, nextTurn } = await readBack(
      "b",
      sid,
      old,
      m,
      "background",
    );
    const checks = await resumed({
      name: "b",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "background",
      signalAt,
      order: [
        "worker.stopping",
        "worker.drain.capture_owed",
        "worker.idle.background_stopped",
        "worker.checkpoint.committed",
        "worker.released",
      ],
    });
    await slotsBack([sid]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // docker stop during a short turn: it ends within the drain budget and is
  // checkpointed as any turn is.
  async c() {
    const m = marker("c");
    const first = script(specId("c", 1), [
      bash(`printf '%s\\n' ${m.token} > ${m.file} && sleep 25`),
    ]);
    const { sid, tid } = await createSession(first.message);
    const old = await workerOf(sid);
    await stepAsked(first.id);
    await sleep(3000);
    const signalAt = Date.now();
    const stopping = stop(old);
    const done = await settled(sid, tid);
    await stopping;
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const { nextTid, next, nextTurn } = await readBack(
      "c",
      sid,
      old,
      m,
      "none",
    );
    const checks = await resumed({
      name: "c",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "none",
      signalAt,
      order: [
        "worker.stopping",
        "worker.checkpoint.published",
        "worker.released",
      ],
    });
    checks.turn = {
      pass: done.status === "completed",
      status: done.status,
      terminal_reason: done.terminal_reason ?? null,
    };
    await slotsBack([sid]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // docker stop during a turn that goes on to another tool: it stops before
  // that tool, and the turn queued for it goes on in the next worker.
  async h() {
    const m = marker("h");
    const first = script(specId("h", 1), [
      bash(`printf '%s\\n' ${m.token} > ${m.file} && sleep 25`),
      bash(`cat ${m.file}`),
    ]);
    const { sid, tid } = await createSession(first.message);
    const old = await workerOf(sid);
    await stepAsked(first.id);
    await sleep(3000);
    const signalAt = Date.now();
    const stopping = stop(old);
    const cut = await settled(sid, tid);
    await stopping;
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const carriedTid = String(Number(tid) + 1);
    const next = await workerOf(sid, [old]);
    const carried = await settled(sid, carriedTid);
    const { nextTid } = await readBack("h", sid, old, m, "none");
    const blocks = await eventStream(sid, "h");
    const row = await session(sid);
    const committed = checkpoints(old).at(-1);
    const restored = lastOf(next, "worker.checkpoint.restored");
    const sequence = inOrder(old, [
      "worker.stopping",
      "worker.turn.stopping_at_boundary",
      "worker.checkpoint.published",
      "worker.released",
      "worker.stopped",
    ]);
    const checks = {
      turn: {
        pass:
          cut.status === "interrupted" &&
          cut.terminal_reason === "worker_drained",
        status: cut.status,
        terminal_reason: cut.terminal_reason ?? null,
      },
      carried: {
        pass: carried.status === "completed",
        turn: carriedTid,
        status: carried.status,
      },
      session: {
        pass: row.admission_state === "active",
        admission_state: row.admission_state,
      },
      file: {
        pass: tookTokenIn(blocks, nextTid, m.token),
        read_in_turn: nextTid,
      },
      checkpoint: {
        pass:
          committed !== undefined &&
          restored?.fields.revision === committed.fields.revision,
        committed: committed?.fields.revision ?? null,
        restored: restored?.fields.revision ?? null,
      },
      log: {
        pass: sequence.pass && old.exitCode === 0,
        order: sequence,
        exit_code: old.exitCode ?? null,
        stopped: lastOf(old, "worker.stopped")?.fields ?? null,
      },
    };
    await slotsBack([sid]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // docker stop during a turn longer than the drain budget: it is given up,
  // and the next input carries it first. Its sleep runs only before the
  // deadline, so the replay on the next worker does not sleep again.
  async d() {
    const m = marker("d");
    const { sid, old } = await firstTurn("d", m);
    const deadline = Math.floor(Date.now() / 1000) + 90;
    const long = script(
      specId("d", 2),
      [
        bash(`cat ${m.file}; [ "$(date +%s)" -ge ${deadline} ] || sleep 200`, {
          timeout: 300000,
        }),
      ],
      {},
      "cut_off",
    );
    const longTid = await send(sid, long.message);
    await stepAsked(long.id);
    await sleep(3000);
    const signalAt = Date.now();
    await stop(old);
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const cut = await settled(sid, longTid);
    const own = `Scene d, turn three ${tag}: go on.`;
    const nextTid = await send(sid, own);
    const next = await workerOf(sid, [old]);
    const nextTurn = await settled(sid, nextTid);
    const checks = await resumed({
      name: "d",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "cut_off",
      cutTid: longTid,
      signalAt,
      order: ["worker.stopping", "worker.released"],
    });
    checks.turn = {
      pass:
        cut.status === "failed" &&
        ["worker_gone", "worker_ownership_lost"].includes(cut.terminal_reason),
      status: cut.status,
      terminal_reason: cut.terminal_reason ?? null,
    };
    await slotsBack([sid]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // Two docker stops at once on a worker with background work: one drain,
  // one release, one notice.
  async e1() {
    const m = marker("e1");
    const { sid, old } = await firstTurn("e1", m, { leaveBackground: true });
    await sleep(5000);
    const signalAt = Date.now();
    await Promise.all([stop(old), stop(old)]);
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const { nextTid, next, nextTurn } = await readBack(
      "e1",
      sid,
      old,
      m,
      "background",
    );
    const checks = await resumed({
      name: "e1",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "background",
      signalAt,
      order: [
        "worker.stopping",
        "worker.drain.capture_owed",
        "worker.idle.background_stopped",
        "worker.checkpoint.committed",
        "worker.released",
      ],
    });
    const notices = (await eventStream(sid, "e1-notices")).filter((b) =>
      b.data.includes("background_tasks_stopped"),
    ).length;
    checks.once = {
      pass:
        named(old, "worker.stopping").length === 1 &&
        named(old, "worker.released").length === 1 &&
        notices === 1,
      stopping: named(old, "worker.stopping").length,
      released: named(old, "worker.released").length,
      notices,
    };
    await slotsBack([sid]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // Stops one after the other: the scheduler takes an idle worker's slot
  // back for a queued session and docker stop reaches the same worker. The
  // first stop to arrive is the only one, with one release. Two stops at the
  // very same moment are the unit tests' to show.
  async e2() {
    const busy = [];
    for (let i = 1; i < slots; i += 1) {
      const long = script(specId("e2", `busy${i}`), [], {
        finalDelayMs: 240_000,
      });
      const made = await createSession(long.message);
      await workerOf(made.sid);
      busy.push(made);
    }
    const m = marker("e2");
    const { sid, old } = await firstTurn("e2", m);
    await until(
      "the idle worker's turn is committed",
      () => checkpoints(old).length > 0,
      60_000,
    );
    const queued = await createSession(script(specId("e2", "q"), []).message);
    const signalAt = Date.now();
    await stop(old);
    await exited(old, (STOP_GRACE_SEC + 30) * 1000);
    const taker = await workerOf(queued.sid);
    const takerTurn = await settled(queued.sid, queued.tid);
    for (const b of busy)
      await call(`/v1/sessions/${b.sid}/interrupt`, {
        method: "POST",
        body: { target_turn_id: b.tid },
      });
    const row = await session(sid);
    const stoppings = named(old, "worker.stopping");
    const checks = {
      a: {
        pass: row.admission_state === "active",
        admission_state: row.admission_state,
        status: row.status,
      },
      e: {
        pass:
          old.exitCode === 0 &&
          old.diedAt - signalAt <= STOP_GRACE_SEC * 1000 &&
          lastOf(old, "worker.released")?.fields.released === true,
        exit_code: old.exitCode ?? null,
        first_stop: stoppings[0]?.fields ?? null,
      },
      once: {
        pass:
          stoppings.length === 1 && named(old, "worker.released").length === 1,
        stopping: stoppings.length,
        released: named(old, "worker.released").length,
      },
      f: {
        pass: taker.startedAt !== undefined && takerTurn.status === "completed",
        queued_turn: takerTurn.status,
      },
    };
    await slotsBack([sid, queued.sid, ...busy.map((b) => b.sid)]);
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // docker kill while the last turn is uncovered: nothing is captured, and
  // the session waits on a recovery decision rather than losing the turn quietly.
  async f() {
    const m = marker("f");
    const { sid, old } = await firstTurn("f", m, { leaveBackground: true });
    await sleep(5000);
    const signalAt = Date.now();
    await dockerAsync(["kill", old.id]);
    await exited(old, 60_000);
    const row = await until(
      "the session waits on recovery",
      async () => {
        const now = await session(sid);
        return now.admission_state === "recovery_required" ? now : undefined;
      },
      300_000,
      2000,
    ).catch(() => session(sid));
    const gap = (await eventStream(sid, "f")).some((b) =>
      b.data.includes("context_gap_detected"),
    );
    const checks = {
      recovery: {
        pass: row.admission_state === "recovery_required" && gap,
        admission_state: row.admission_state,
        context_gap_detected: gap,
      },
      e: {
        exit_code: old.exitCode ?? null,
        signal_to_exit_ms: old.diedAt - signalAt,
      },
    };
    return { sid, checks, timings: timings(old, signalAt) };
  },

  // Object storage blocked while a capture is owed (storageBlocked): the
  // turn leaves a short background command, so its own checkpoint is
  // refused, and storage is blocked right after it. The background command
  // ends while storage is blocked, so the engine answers on its own and the
  // idle capture is refused while that answer runs.
  g: () => SCENES.storageBlocked("g", blockAfterTurn),
  // As g, but storage is blocked only once the background command and the
  // engine's answer have both ended: the capture owed fails on storage. The
  // owed capture is retried only at the next idle exit, so it may land as
  // before_idle_exit, but within one idle time (plus one input poll) of the
  // unblock.
  g2: () =>
    SCENES.storageBlocked("g2", blockAfterAnswer, [
      "between_turns",
      "before_idle_exit",
    ]),
  // Storage blocked during a turn for longer than the engine waits for a
  // transcript append (60 s), then let go. `docker pause` takes requests and
  // never answers them, so one send runs out its request bound three times
  // (about 90 s) before the worker says it holds the batch and sends it
  // again; storage comes back while that second send waits. The worker stays,
  // the turn completes, and its checkpoint is published only afterwards.
  async gt() {
    const m = marker("gt");
    const storage = stackContainer("localstack");
    const first = script(specId("gt", 1), [
      writeMarker(m),
      // The step's result is the batch the block catches.
      bash("sleep 20", { timeout: 300000 }),
    ]);
    const { sid, tid } = await createSession(first.message);
    const old = await workerOf(sid);
    await stepAsked(first.id, 1);
    await sleep(3000);
    docker(["pause", storage]);
    const blockedAt = Date.now();
    let held;
    try {
      held = await until(
        "the worker holds a transcript batch, or exits",
        () =>
          lastOf(old, "worker.transcript.held") ??
          (old.diedAt === undefined ? undefined : { gone: true }),
        300_000,
      );
      if (!held.gone) await sleep(3000);
    } finally {
      docker(["unpause", storage]);
    }
    const unblockedAt = Date.now();
    const done = await settled(sid, tid);
    const stoppingAtEnd = lastOf(old, "worker.stopping");
    const stayed = old.diedAt === undefined && stoppingAtEnd === undefined;
    const others = [...workers.values()].filter(
      (w) => w.session === sid && w !== old,
    );
    const saved = checkpoints(old).find((line) => line.at >= blockedAt);
    const resent = lastOf(old, "worker.transcript.resent");
    await exited(old, (idleSec + 300) * 1000);
    const { nextTid, next, nextTurn } = await readBack(
      "gt",
      sid,
      old,
      m,
      "none",
    );
    const checks = await resumed({
      name: "gt",
      sid,
      old,
      next,
      nextTid,
      nextTurn,
      token: m.token,
      lead: "none",
      order: [
        "worker.transcript.held",
        "worker.transcript.resent",
        "worker.checkpoint.published",
        "worker.stopping",
        "worker.released",
      ],
    });
    const stopping = lastOf(old, "worker.stopping");
    checks.turn = {
      pass: done.status === "completed",
      status: done.status,
      terminal_reason: done.terminal_reason,
    };
    checks.stays = {
      pass: held.gone !== true && stayed && others.length === 0,
      held: held.gone ? null : held.fields,
      stopping_at_turn_end: stoppingAtEnd?.fields ?? null,
      other_workers: others.length,
    };
    checks.after = {
      pass:
        saved !== undefined &&
        saved.at >= unblockedAt &&
        resent !== undefined &&
        stopping?.fields.kind === "idle",
      resent: resent?.fields ?? null,
      revision: saved?.fields.revision ?? null,
      stopping: stopping?.fields ?? null,
    };
    await slotsBack([sid]);
    return {
      sid,
      checks,
      timings: {
        blocked_ms: unblockedAt - blockedAt,
        block_to_held_ms: held.gone ? null : held.at - blockedAt,
        unblock_to_save_ms: saved === undefined ? null : saved.at - unblockedAt,
      },
    };
  },

  // As gt, but storage stays blocked until the worker is gone: past the hold
  // (2 min, and the send under way at its end) the worker ends the turn
  // storage_unavailable and drains, saving nothing of it. The session stays
  // active on its last checkpoint, and the next input carries the turn's
  // first. Its sleep runs only before the deadline, so the replay does not
  // sleep again.
  async gx() {
    const m = marker("gx");
    const storage = stackContainer("localstack");
    const { sid, old } = await firstTurn("gx", m);
    const deadline = Math.floor(Date.now() / 1000) + 60;
    const long = script(
      specId("gx", 2),
      [
        bash(`[ "$(date +%s)" -ge ${deadline} ] || sleep 20`, {
          timeout: 300000,
        }),
      ],
      {},
      "cut_off",
    );
    const longTid = await send(sid, long.message);
    await stepAsked(long.id);
    await sleep(3000);
    docker(["pause", storage]);
    const blockedAt = Date.now();
    try {
      await exited(old, 420_000);
    } finally {
      docker(["unpause", storage]);
    }
    const unblockedAt = Date.now();
    const cut = await settled(sid, longTid);
    const nextTid = await send(sid, `Scene gx, turn three ${tag}: go on.`);
    const next = await workerOf(sid, [old]);
    const nextTurn = await settled(sid, nextTid);
    const row = await session(sid);
    const blocks = await eventStream(sid, "gx");
    const held = lastOf(old, "worker.transcript.held");
    const stopping = lastOf(old, "worker.stopping");
    const released = lastOf(old, "worker.released");
    const ended = lastOf(old, "worker.turn.finalized");
    const kept = checkpoints(old).at(-1);
    const restored = lastOf(next, "worker.checkpoint.restored");
    const sequence = inOrder(old, [
      "worker.transcript.held",
      "worker.stopping",
      "worker.turn.finalized",
      "worker.released",
    ]);
    const checks = {
      turn: {
        pass:
          cut.status === "failed" &&
          cut.terminal_reason === "storage_unavailable",
        status: cut.status,
        terminal_reason: cut.terminal_reason ?? null,
      },
      a: {
        pass: row.admission_state === "active",
        admission_state: row.admission_state,
        status: row.status,
      },
      // Nothing of the cut-off turn was saved: the next worker starts from
      // the checkpoint of the turn before it.
      b: {
        pass:
          kept !== undefined &&
          kept.at < blockedAt &&
          restored?.fields.revision === kept.fields.revision,
        committed: kept?.fields.revision ?? null,
        restored: restored?.fields.revision ?? null,
      },
      d: leadCheck(blocks, nextTid, nextTurn, "cut_off", longTid),
      e: {
        pass:
          sequence.pass &&
          stopping?.fields.kind === "drain" &&
          released?.fields.released === true &&
          old.exitCode === 0,
        order: sequence,
        stopping: stopping?.fields ?? null,
        released: released?.fields.released ?? null,
        exit_code: old.exitCode ?? null,
      },
      f: {
        pass: next.startedAt !== undefined && nextTurn.status === "completed",
        next_turn: nextTurn.status,
      },
    };
    await slotsBack([sid]);
    return {
      sid,
      checks,
      timings: {
        blocked_ms: unblockedAt - blockedAt,
        block_to_held_ms: held === undefined ? null : held.at - blockedAt,
        block_to_turn_end_ms: ended === undefined ? null : ended.at - blockedAt,
        block_to_exit_ms: old.diedAt - blockedAt,
      },
    };
  },

  /**
   * Storage blocked by `block` while the worker owes a capture: the worker
   * stays (worker.idle.stop_blocked) and loses no turn; once storage is back
   * the engine's answer has ended, a capture of one of `kinds` lands within
   * one idle time plus one input poll, and the worker goes after it; the
   * session stays active. A next turn on a
   * new worker then restores that capture and reads the marker.
   */
  async storageBlocked(scene, block, kinds = ["between_turns"]) {
    const m = marker(scene);
    const storage = stackContainer("localstack");
    let paused = false;
    const pause = () => {
      docker(["pause", storage]);
      paused = true;
      return Date.now();
    };
    let sid;
    let old;
    let blockedAt;
    let blocked;
    let stayed;
    try {
      ({ sid, old, blockedAt } = await block(scene, m, pause));
      blocked = await until(
        "the idle stop is blocked, or the worker exits",
        () =>
          lastOf(old, "worker.idle.stop_blocked") ??
          (old.diedAt === undefined ? undefined : { gone: true }),
        (idleSec + 600) * 1000,
        2000,
      );
      stayed = old.diedAt === undefined;
    } finally {
      if (paused) docker(["unpause", storage]);
    }
    const unblockedAt = Date.now();
    const stopBlocked = blocked.gone ? undefined : blocked;
    const others = [...workers.values()].filter(
      (w) => w.session === sid && w !== old && w.startedAt < unblockedAt,
    );
    // What made the capture before the blocked stop fail.
    const cause = old.lines
      .filter(
        (line) =>
          (line.event === "worker.checkpoint.failed" ||
            line.event === "worker.checkpoint.rejected") &&
          line.at >= blockedAt &&
          line.at <= (stopBlocked?.at ?? unblockedAt),
      )
      .at(-1);
    const gone = await exited(old, (idleSec + 300) * 1000).then(
      () => true,
      () => false,
    );
    let nextTid;
    let next;
    let nextTurn;
    if (gone)
      ({ nextTid, next, nextTurn } = await readBack(scene, sid, old, m));
    const blocks = await eventStream(sid, scene);
    const row = await session(sid);
    const turns = (await must(200, `/v1/sessions/${sid}/turns?limit=100`))
      .items;
    const lost = turns.filter((t) => t.status !== "completed");
    const commit = old.lines.find(
      (line) =>
        line.event === "worker.checkpoint.committed" && line.at >= unblockedAt,
    );
    const answerEnd =
      commit === undefined
        ? undefined
        : afterTurnAnswers(blocks)
            .filter((at) => at <= commit.at)
            .at(-1);
    const stopping = lastOf(old, "worker.stopping");
    const restored = next && lastOf(next, "worker.checkpoint.restored");
    const checks = {
      a: {
        pass: row.admission_state === "active",
        admission_state: row.admission_state,
      },
      stays: {
        pass: stopBlocked !== undefined && stayed && others.length === 0,
        stop_blocked: stopBlocked?.fields ?? null,
        cause:
          cause === undefined ? null : { event: cause.event, ...cause.fields },
        stayed,
        other_workers: others.length,
      },
      turns: {
        pass: lost.length === 0,
        turns: turns.map((t) => ({
          turn_id: t.turn_id,
          status: t.status,
          terminal_reason: t.terminal_reason,
          checkpoint_revision: t.checkpoint_revision,
        })),
      },
      after: {
        pass:
          answerEnd !== undefined &&
          kinds.includes(commit?.fields.capture_kind) &&
          commit.at - unblockedAt <= (idleSec + INPUT_POLL_SEC) * 1000 &&
          stopping?.fields.kind === "idle" &&
          stopping.at >= commit.at &&
          lastOf(old, "worker.released")?.fields.released === true &&
          old.exitCode === 0,
        answer_end_from_unblock_ms:
          answerEnd === undefined ? null : answerEnd - unblockedAt,
        capture_kind: commit?.fields.capture_kind ?? null,
        revision: commit?.fields.revision ?? null,
        stopping: stopping?.fields ?? null,
        exit_code: old.exitCode ?? null,
      },
      b: {
        pass:
          commit !== undefined &&
          restored?.fields.revision === commit.fields.revision,
        committed: commit?.fields.revision ?? null,
        restored: restored?.fields.revision ?? null,
        next_turn: nextTurn?.status ?? null,
      },
      c: { pass: tookTokenIn(blocks, nextTid, m.token) },
    };
    await slotsBack([sid]);
    return {
      sid,
      checks,
      timings: {
        blocked_ms: unblockedAt - blockedAt,
        unblock_to_commit_ms:
          commit === undefined ? null : commit.at - unblockedAt,
        unblock_to_exit_ms:
          old.diedAt === undefined ? null : old.diedAt - unblockedAt,
      },
    };
  },
};

/** A turn that writes the marker and leaves a 30 s background command, run to its end. */
async function turnWithShortBackground(scene, m) {
  const first = script(specId(scene, 1), [
    writeMarker(m),
    bash("sleep 30", { run_in_background: true }),
  ]);
  const { sid, tid } = await createSession(first.message);
  const old = await workerOf(sid);
  const done = await settled(sid, tid);
  if (done.status !== "completed")
    throw new Error(`turn 1 ended ${done.status} (${done.terminal_reason})`);
  return { sid, old };
}

async function blockAfterTurn(scene, m, pause) {
  const { sid, old } = await turnWithShortBackground(scene, m);
  return { sid, old, blockedAt: pause() };
}

// The between-turns capture is taken at the first empty input poll after the
// answer, so storage is blocked the moment the stream shows that answer.
async function blockAfterAnswer(scene, m, pause) {
  const { sid, old } = await turnWithShortBackground(scene, m);
  await afterTurnAnswer(sid, 300_000);
  return { sid, old, blockedAt: pause() };
}

// ---------------------------------------------------------------- main

if (idleSec !== 60)
  console.error(
    `stop-resume.mjs: the run's worker idle time is ${idleSec}s, not 60s; scenes a, g, g2 and gt wait longer`,
  );
watchWorkers();
await sleep(1000);
const results = [];
let failed = false;
try {
  release = await makeAgent();
  for (const name of scenes) {
    const started = Date.now();
    let result;
    try {
      result = await SCENES[name]();
      result.pass = Object.values(result.checks).every(
        (check) => check.pass !== false,
      );
    } catch (error) {
      result = { pass: false, error: String(error?.message ?? error) };
    }
    result = {
      scene: name,
      ...result,
      seconds: Math.round((Date.now() - started) / 1000),
    };
    failed ||= !result.pass;
    results.push(result);
    console.log(JSON.stringify(result));
  }
} finally {
  writeFileSync(
    join(evidence, "summary.json"),
    `${JSON.stringify(results, null, 2)}\n`,
  );
  for (const child of children) child.kill();
  console.error(`evidence: ${evidence}`);
  if (agentId)
    await must(200, `/v1/agents/${agentId}`, { method: "DELETE", web: true });
}
process.exit(failed ? 1 : 0);
