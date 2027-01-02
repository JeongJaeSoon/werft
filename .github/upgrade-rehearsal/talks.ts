// Sessions, memory and a routine against the fake model.
//   make | start <label> <name...> | pause <label> <name> | wait <label> <name>
//   turns <label> [name...]
//   remember <label> <file> <fact> [append] | recall <label> <fact,fact,...>
//   edit <label> <file> <fact> | placed <label> <file> <folder+folder>
//   routine <label> <state> | routine-pause <label>
// Prints ids of its own making, states and counts; never a row or a credential.
import { existsSync } from "node:fs";
import {
  as,
  call,
  check,
  keep,
  login,
  makeAgent,
  makeTeam,
  must,
  publish,
  read,
  root,
  setBudget,
} from "./data.ts";

const project = process.env.PROJECT ?? "werft-test-ops";
const fake = process.env.FAKE ?? "rehearsal-fake-messages";
const WAIT = 300_000;

type Talk = {
  id: string;
  /** Who started it, on which agent; the owner on the runner when left out. */
  by?: string;
  on?: string;
  /** Prompts sent so far, oldest first: what a resumed engine sends as history. */
  specs: string[];
  /** The file its turns append to, and what should be in it. */
  file: string;
  lines: string[];
  state: "idle" | "paused" | "waiting" | "stuck";
  /** Chosen as it was opened, attached midway and worked in, or attached only. */
  repo?: "chosen" | "attached" | "only";
  /** The turn a restore that failed left behind. */
  left?: string;
  /** What it was when a restore failed without one. */
  was?: "paused" | "waiting";
};
type Kept = { agent: string; coder?: string; routine: string; talks: Record<string, Talk> };

const kept = (): Kept => read(`${root}/talks.json`);
const sha = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex").slice(0, 20);

async function until<T>(
  what: string,
  look: () => Promise<T | null>,
  ms = WAIT,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const seen = await look();
    if (seen !== null) return seen;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(2000);
  }
}

/** Runs one scene; what throws is a failed check and the rest goes on. */
async function scene(label: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    check(label, String((error as Error).message).slice(0, 300), "no error");
    await told().catch(() => console.log("TRACE could not be read"));
  }
}

let last = "";
/** What is there of the session last looked at, while its containers are. */
async function told() {
  if (last === "") return;
  for (const [what, query] of [
    ["session", `SELECT status, admission_state, checkpoint_revision, updated_at FROM sessions WHERE id = '${last}'`],
    ["turns", `SELECT sequence, status, created_at, to_jsonb(t) ->> 'terminal_reason', to_jsonb(t) -> 'error' ->> 'code' FROM turns t WHERE session_id = '${last}' ORDER BY sequence`],
    ["attempts", `SELECT left(id, 12), state, end_reason, started_at, ended_at FROM attempts WHERE session_id = '${last}' ORDER BY started_at`],
  ] as const)
    for (const line of (await sql(query)).split("\n")) console.log(`TRACE ${what}: ${line}`);
  const script = `{ cat "$1"/workers/*.log; for s in api scheduler reconciler egress-proxy; do docker logs --since 20m "$(docker ps -q --filter label=com.docker.compose.project=$2 --filter label=com.docker.compose.service=$s | head -1)" 2>&1; done; } | grep -F "$3" | grep -E '"level":"(warn|error|fatal)"' | cut -c1-900 | tail -25; docker logs --since 20m "$(docker ps -q --filter label=com.docker.compose.project=$2 --filter label=com.docker.compose.service=egress-proxy | head -1)" 2>&1 | grep -E '"level":"(warn|error)"' | cut -c1-500 | tail -8`;
  for (const line of (await Bun.$`bash -c ${script} _ ${root} ${project} ${last}`.nothrow().text()).split("\n"))
    if (line) console.log(`TRACE ${line}`);
}

// A GET without the line `call` prints: polls would fill the log.
async function get(path: string): Promise<any> {
  last = /^\/v1\/sessions\/([0-9a-f-]{36})/.exec(path)?.[1] ?? last;
  const log = console.log;
  console.log = () => {};
  try {
    return await must("GET", path);
  } finally {
    console.log = log;
  }
}

async function sql(query: string): Promise<string> {
  const id = (
    await Bun.$`docker ps -q --filter label=com.docker.compose.project=${project} --filter label=com.docker.compose.service=postgres`.text()
  ).trim();
  const inner =
    'psql -v ON_ERROR_STOP=1 -X -q -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"';
  return (await Bun.$`docker exec ${id} sh -c ${inner} sh ${query}`.text()).trim();
}

type ModelCall = {
  step: number | null;
  history: string[];
  probed: boolean | null;
};
async function modelCalls(spec: string): Promise<ModelCall[]> {
  const script = `console.log(await (await fetch("http://127.0.0.1:4011/requests?spec=${spec}")).text())`;
  return JSON.parse(await Bun.$`docker exec ${fake} bun -e ${script}`.text());
}

const prompt = (id: string, steps: unknown[], probe?: string) =>
  `GATE-SPEC ${JSON.stringify({
    id,
    steps,
    final: `done ${id}`,
    ...(probe === undefined
      ? {}
      : { probe: Buffer.from(probe).toString("base64") }),
  })}`;
const bash = (command: string) => ({
  tool: "Bash",
  input: { command, description: "rehearsal step" },
});

const RUNNING = ["queued", "running", "needs_input"];

async function allowAll(session: string) {
  const { items } = await get(`/v1/sessions/${session}/pending-requests`);
  for (const item of items)
    await call("POST", `/v1/sessions/${session}/answers`, {
      request_id: item.request_id,
      kind: "permission",
      action: "allow",
    });
}

const settled = async (session: string, turn: string): Promise<any> => {
  let stopped = false;
  const wait = () =>
    until(`turn ${turn} to end`, async () => {
      const now = await get(`/v1/sessions/${session}/turns/${turn}`);
      if (!RUNNING.includes(now.status)) return now;
      if (!stopped && (await get(`/v1/sessions/${session}`)).admission_state === "recovery_required")
        return "stopped";
      await allowAll(session);
      return null;
    });
  const ended = await wait();
  if (ended !== "stopped") return ended;
  // Opened again by its button once five minutes have gone by.
  stopped = true;
  check(`session ${session.slice(0, 8)}: turn ${turn} starts without a button`, "recovery_required", "starts");
  await told().catch(() => console.log("TRACE could not be read"));
  await Bun.sleep(330_000);
  const now = await get(`/v1/sessions/${session}`);
  const sent = await call("POST", `/v1/sessions/${session}/recovery-decisions`, {
    expected_revision: now.revision,
    reason: "rehearsal",
    decision: "retry_restore",
  });
  console.log(`SEEN session ${session.slice(0, 8)}: opened again after five minutes: ${sent.status}, actions before ${JSON.stringify(now.available_actions)}`);
  return wait();
};

/** The save after a turn comes later than its end. */
const saved = (session: string) =>
  until("the checkpoint of the last turn", async () => {
    const now = await get(`/v1/sessions/${session}`);
    const d = now.durability;
    return now.checkpoint_revision !== null &&
      d.last_completed_turn_id !== null &&
      d.last_checkpointed_turn_id === d.last_completed_turn_id
      ? now
      : null;
  });

const fetched = "git rev-parse -q --verify attached-app/main >/dev/null";
/** In a repository each word is a commit on a branch of the session's own. */
const append = (talk: Talk, word: string) => {
  const write = `${talk.file.includes("/out/") ? "mkdir -p /workspace/out && " : ""}echo ${word} >> ${talk.file}`;
  const sum = `sha256sum ${talk.file} | cut -c1-20`;
  const first = talk.lines.length === 1;
  const settle = first
    ? `for i in $(seq 60); do ${fetched} && break; sleep 2; done; `
    : "";
  if (talk.repo === undefined) return bash(`${write} && ${sum}`);
  if (talk.repo === "only")
    return bash(
      `cd /workspace && ${settle}${write} && echo "$(${sum}) $(${fetched} && echo there)"`,
    );
  const branch = !first
    ? ""
    : talk.repo === "chosen"
      ? "git switch -q -c work && "
      : `${settle}git switch -q -c work attached-app/main && `;
  return bash(
    `cd /workspace && ${branch}${write} && git add ${talk.file} && git commit -qm ${word} && echo "$(${sum}) $(git rev-list --count HEAD) $(git branch --show-current)"`,
  );
};
const probeOf = (talk: Talk) => {
  const file = sha(`${talk.lines.join("\n")}\n`);
  if (talk.repo === undefined) return file;
  // The fake's repositories start with one commit.
  return talk.repo === "only"
    ? `${file} there`
    : `${file} ${talk.lines.length + 1} work`;
};
const attach = {
  tool: "mcp__github__attach_repository",
  input: { repository_id: "attached-app", wait_seconds: 7 },
};

async function create(
  agent: string,
  message: string,
  extra: object = {},
): Promise<string> {
  const made = await must("POST", "/v1/sessions", {
    agent_id: agent,
    message,
    ...extra,
  });
  return made.session_id;
}

/** What the model was sent in the turn: the earlier prompts and the expected text. */
async function judge(label: string, spec: string, history: string[], step = 1) {
  const last = (await modelCalls(spec)).filter((c) => c.step === step).at(-1);
  check(
    `${label}: prompts the model was sent`,
    [...new Set(last?.history ?? [])],
    history,
  );
  check(
    `${label}: the workspace file is as the turns left it`,
    last?.probed ?? null,
    true,
  );
}

/** `<name>[:<who>:<agent>:<private|workspace>[:<repo>]]` */
const start = (label: string, spelled: string) => {
  const [name = "", by, on, share, repo] = spelled.split(":");
  return scene(`${label}: session ${name} started`, async () => {
    const at = kept();
    await as(by || "owner");
    const agent = on === "coder" ? (at.coder ?? "") : on ? read(`${root}/agents.json`)[on] : at.agent;
    const talk: Talk = {
      id: "",
      by: by || "owner",
      on: on || "runner",
      specs: [`${name}-1`],
      // What a session hands over is under out/.
      file: name.startsWith("outs") ? `/workspace/out/${name}.txt` : `/workspace/${name}.txt`,
      lines: [`${name}-1`],
      state: "idle",
      ...(repo ? { repo: repo as "chosen" | "attached" | "only" } : {}),
    };
    const steps = [append(talk, `${name}-1`)];
    if (repo === "attached" || repo === "only") steps.unshift(attach as never);
    talk.id = await create(
      agent,
      prompt(`${name}-1`, steps, probeOf(talk)),
      {
        share_scope: share || "workspace",
        ...(repo === "chosen" ? { repository_id: "fixture-app" } : {}),
      },
    );
    at.talks[name] = talk;
    keep("talks.json", at);
    const turn = await settled(talk.id, "1");
    check(`${label}: ${name} turn 1`, turn.status, "completed");
    await judge(`${label}: ${name}-1`, `${name}-1`, talk.specs, steps.length);
    await saved(talk.id);
  });
};

/** A new session that takes a finished one along. The source's words are plain. */
const carry = (label: string, name: string, by: string) =>
  scene(`${label}: session ${name} taken along`, async () => {
    const at = kept();
    await as(by);
    const source = await create(at.agent, "Write one line about the harbour.", {
      share_scope: "workspace",
    });
    check(`${label}: the session taken along`, (await settled(source, "1")).status, "completed");
    await saved(source);
    const talk: Talk = {
      id: "",
      by,
      on: "runner",
      specs: [`${name}-1`],
      file: `/workspace/${name}.txt`,
      lines: [`${name}-1`],
      state: "idle",
    };
    const made = await must("POST", `/v1/sessions/${source}/carry`, {
      message: prompt(`${name}-1`, [append(talk, `${name}-1`)], probeOf(talk)),
      share_scope: "private",
    });
    talk.id = made.session_id;
    at.talks[name] = talk;
    keep("talks.json", at);
    check(`${label}: ${name} turn 1`, (await settled(talk.id, "1")).status, "completed");
    const { items } = await get(`/v1/sessions/${talk.id}/carried-turns`);
    check(`${label}: ${name} has the turns taken along`, items.length, 1);
    await saved(talk.id);
  });

/** A turn left running: what an upgrade meets. */
const running = (label: string, name: string) =>
  scene(`${label}: session ${name} runs`, async () => {
    const at = kept();
    const talk: Talk = {
      id: "",
      specs: [`${name}-1`],
      file: `/workspace/${name}.txt`,
      lines: [`${name}-1`],
      state: "idle",
    };
    talk.id = await create(at.agent, prompt(`${name}-1`, [append(talk, `${name}-1`)], probeOf(talk)));
    await settled(talk.id, "1");
    await saved(talk.id);
    const sent = await must("POST", `/v1/sessions/${talk.id}/messages`, {
      message: prompt(`${name}-2`, [
        { tool: "Bash", input: { command: "timeout 240 tail -f /dev/null; true", description: "rehearsal step", timeout: 600_000 } },
      ]),
    });
    at.talks[name] = talk;
    keep("talks.json", at);
    keep("running.json", { id: talk.id, turn: sent.turn_id, name });
    await until("the turn to run its command", async () =>
      (await modelCalls(`${name}-2`)).length > 0 ? true : null,
    );
    await Bun.sleep(10_000);
    check(`${label}: ${name} runs`, (await get(`/v1/sessions/${talk.id}/turns/${sent.turn_id}`)).status, "running");
  });

/** How that turn ended, and that the session still answers. */
const cut = (label: string) =>
  scene(`${label}: the turn that ran`, async () => {
    const { id, turn, name } = read(`${root}/running.json`);
    const ended = await until("the cut turn to end", async () => {
      const now = await get(`/v1/sessions/${id}/turns/${turn}`);
      return ["queued", "running"].includes(now.status) ? null : now;
    }, 600_000);
    const now = await get(`/v1/sessions/${id}`);
    console.log(`SEEN ${label}: the turn running during the upgrade ended ${ended.status}, reason ${ended.error?.code ?? ended.reason ?? ended.error_code ?? "none"}; session ${now.status} ${now.admission_state}, actions ${JSON.stringify(now.available_actions)}`);
    // Its first turn is what the checkpoint holds.
    const sent = await must("POST", `/v1/sessions/${id}/messages`, {
      message: prompt(`${name}-3`, [bash(`cat /workspace/${name}.txt | sha256sum | cut -c1-20`)], sha(`${name}-1\n`)),
    });
    const told = setInterval(async () => {
      const at = await get(`/v1/sessions/${id}/turns/${sent.turn_id}`);
      const seen = async (n: number) => (await modelCalls(`${name}-${n}`)).length;
      console.log(`SEEN ${label}: turn ${sent.turn_id} is ${at.status}, model calls of the cut turn's script ${await seen(2)}, of this one's ${await seen(3)}`);
    }, 60_000);
    const next = await until(`turn ${sent.turn_id} to end`, async () => {
      const at = await get(`/v1/sessions/${id}/turns/${sent.turn_id}`);
      if (!RUNNING.includes(at.status)) return at;
      await allowAll(id);
      return null;
    }, 1_200_000).finally(() => clearInterval(told));
    check(`${label}: the session's next turn`, next.status, "completed");
    // The cut turn's words and that turn's go to the model together, and the
    // fake follows the first script it reads. The turn after has its own.
    await saved(id);
    const after = await must("POST", `/v1/sessions/${id}/messages`, {
      message: prompt(`${name}-4`, [bash(`cat /workspace/${name}.txt | sha256sum | cut -c1-20`)], sha(`${name}-1\n`)),
    });
    check(`${label}: the turn after it`, (await settled(id, after.turn_id)).status, "completed");
    const last = (await modelCalls(`${name}-4`)).filter((c) => c.step === 1).at(-1);
    console.log(`SEEN ${label}: prompts the model was sent ${JSON.stringify(last?.history ?? [])}`);
    check(`${label}: it knows its first turn`, last?.history.includes(`${name}-1`), true);
    check(`${label}: its file is as before`, last?.probed ?? null, true);
    await saved(id);
    const at = kept();
    delete at.talks[name];
    keep("talks.json", at);
  });

const pause = (label: string, name: string) =>
  scene(`${label}: session ${name} paused`, async () => {
    const at = kept();
    const talk = at.talks[name] as Talk;
    const { revision } = await get(`/v1/sessions/${talk.id}`);
    await must("POST", `/v1/sessions/${talk.id}/pause`, {
      expected_revision: revision,
      reason: "rehearsal",
    });
    const now = await until("paused", async () => {
      const s = await get(`/v1/sessions/${talk.id}`);
      return s.admission_state === "paused" ? s : null;
    });
    check(
      `${label}: ${name} paused with a checkpoint`,
      now.checkpoint_revision !== null,
      true,
    );
    talk.state = "paused";
    keep("talks.json", at);
  });

// A write under .kube/ goes to a person in every permission mode. The turn is
// parked soon, so its worker leaves with the checkpoint the answer goes on from.
const wait = (label: string, name: string, on?: string) =>
  scene(`${label}: session ${name} waits`, async () => {
    const at = kept();
    const talk: Talk = {
      id: "",
      specs: [`${name}-1`],
      file: `/workspace/.kube/${name}.txt`,
      lines: [`${name}-1`],
      state: "waiting",
    };
    const step = {
      tool: "Write",
      input: { file_path: talk.file, content: `${name}-1\n` },
    };
    // Twice: told that the first call was cut off by the wait, the model asks
    // again once the answer is there.
    talk.id = await create(on === "coder" ? (at.coder ?? "") : at.agent, prompt(`${name}-1`, [step, step]), {
      permission_wait: { park_after_seconds: 5, expire_after_seconds: 86_400 },
    });
    at.talks[name] = talk;
    keep("talks.json", at);
    const item = await until("a parked request", async () => {
      const { items } = await get(`/v1/sessions/${talk.id}/pending-requests`);
      return items[0]?.state === "parked" ? items[0] : null;
    });
    check(`${label}: ${name} waits for an approval`, item.state, "parked");
    const now = await until("paused for the answer", async () => {
      const s = await get(`/v1/sessions/${talk.id}`);
      return s.admission_state === "paused" ? s : null;
    });
    check(
      `${label}: ${name} has a checkpoint`,
      now.checkpoint_revision !== null,
      true,
    );
  });

/** The next turn of a session, after what holds it is lifted. */
const next = (label: string, name: string) =>
  scene(`${label}: ${name} goes on`, async () => {
    const at = kept();
    const talk = at.talks[name] as Talk;
    await as(talk.by ?? "owner");
    const before = await get(`/v1/sessions/${talk.id}`);
    console.log(
      `${name}: ${before.status} ${before.admission_state} checkpoint ${before.checkpoint_revision}`,
    );
    if (talk.state === "waiting") {
      const { items } = await get(`/v1/sessions/${talk.id}/pending-requests`);
      check(
        `${label}: ${name} still waits for its approval`,
        items.length,
        1,
      );
      await allowAll(talk.id);
      // Parked, turn 1 is over; the answer goes on in a turn of its own.
      const parked = await get(`/v1/sessions/${talk.id}/turns/1`);
      check(`${label}: ${name} parked turn`, parked.status, "interrupted");
      await until("the turn that carries the answer", () =>
        get(`/v1/sessions/${talk.id}/turns/2`).catch(() => null),
      );
      const turn = await settled(talk.id, "2");
      check(`${label}: ${name} approved turn`, turn.status, "completed");
      await saved(talk.id);
    } else if (talk.state === "paused") {
      await must("POST", `/v1/sessions/${talk.id}/resume`, {
        expected_revision: before.revision,
      });
    }
    await until("active", async () =>
      (await get(`/v1/sessions/${talk.id}`)).admission_state === "active"
        ? true
        : null,
    );
    talk.state = "idle";
    const spec = `${name}-${talk.specs.length + 1}`;
    talk.specs.push(spec);
    talk.lines.push(spec);
    keep("talks.json", at);
    const sent = await must("POST", `/v1/sessions/${talk.id}/messages`, {
      message: prompt(spec, [append(talk, spec)], probeOf(talk)),
    });
    const turn = await settled(talk.id, sent.turn_id);
    check(`${label}: ${name} next turn (${spec})`, turn.status, "completed");
    await judge(`${label}: ${spec}`, spec, talk.specs);
    await saved(talk.id);
  });

const MEMORY = '"$HOME/.memory"';
/** In a session of its own, the whole workspace's: only such a turn writes memory. */
const remember = (label: string, file: string, fact: string, how?: string, by?: string) =>
  scene(`${label}: memory written${by ? ` by ${by}` : ""}`, async () => {
    const { agent } = kept();
    await as(by ?? "owner");
    // Where the release has folders, a turn may write one of them.
    const command = `d=${MEMORY}; for f in "$d"/*/; do if [ -w "$f" ]; then d="$f"; break; fi; done; echo 'fact: ${fact}' ${how === "append" ? ">>" : ">"} "$d/${file}"`;
    const id = await create(
      agent,
      prompt(`remember-${fact}`, [bash(command)]),
      by ? { share_scope: "private" } : {},
    );
    check(
      `${label}: the turn that writes ${file}`,
      (await settled(id, "1")).status,
      "completed",
    );
    const rows = `SELECT count(*) FROM memory_documents d
      JOIN memory_revisions r ON r.document_id = d.id AND r.revision = d.current_revision
      WHERE d.agent_id = '${agent}' AND d.path = '${file}' AND d.state = 'active'
        AND r.body LIKE '%fact: ${fact}%'`;
    const kept_ = await until(
      "the file in the database",
      async () => {
        const n = await sql(rows);
        return n === "0" ? null : n;
      },
      90_000,
    ).catch(() => "0");
    check(`${label}: ${file} kept with ${fact}`, kept_, "1");
  });

/** Exactly these facts are laid out for a new session. */
const recall = (label: string, facts: string[]) =>
  scene(`${label}: memory read`, async () => {
    const { agent } = kept();
    const spec = `recall-${label.replace(/[^a-z0-9]+/gi, "-")}`;
    const list = facts
      .map((f) => `fact: ${f}\n`)
      .sort()
      .join("");
    const command = `grep -rhs '^fact: ' ${MEMORY} | LC_ALL=C sort -u | sha256sum | cut -c1-20`;
    const id = await create(agent, prompt(spec, [bash(command)], sha(list)));
    check(
      `${label}: the turn that reads the memory`,
      (await settled(id, "1")).status,
      "completed",
    );
    const last = (await modelCalls(spec)).filter((c) => c.step === 1).at(-1);
    check(
      `${label}: a new session reads exactly ${facts.join(",")}`,
      last?.probed ?? null,
      true,
    );
    // The facts are this script's own words.
    for (const line of (
      await sql(`SELECT d.path || ' ' || d.state || ' ' ||
          coalesce((SELECT string_agg(m[1], ',') FROM regexp_matches(r.body, 'fact: ([a-z-]+)', 'g') m), '-')
        FROM memory_documents d
        LEFT JOIN memory_revisions r ON r.document_id = d.id AND r.revision = d.current_revision
        WHERE d.agent_id = '${agent}' AND d.path IS NOT NULL ORDER BY 1`)
    ).split("\n"))
      console.log(`memory row: ${line}`);
  });

/** An edit through the console's API, which only the target has. */
const edit = (label: string, file: string, fact: string) =>
  scene(`${label}: memory edited in the console`, async () => {
    const { agent } = kept();
    const base = `/v1/agents/${agent}/memory/files`;
    const { folders } = await must("GET", base);
    const at = folders
      .flatMap((f: any) => f.files)
      .find((f: any) => f.path === file);
    const now = await must("GET", `${base}/${at.document_id}`);
    const put = await call("PUT", `${base}/${at.document_id}`, {
      body: `${String(now.body ?? now.file?.body).trimEnd()}\nfact: ${fact}\n`,
      revision: at.revision,
    });
    check(`${label}: ${file} saved`, put.status, 200);
  });

const placed = (label: string, file: string, where: string) =>
  scene(`${label}: where ${file} is`, async () => {
    const { agent } = kept();
    const { folders } = await must("GET", `/v1/agents/${agent}/memory/files`);
    const { files } = await must("GET", `/v1/agents/${agent}/memory/unplaced`);
    console.log(`folder keys: ${JSON.stringify(Object.keys(folders[0] ?? {}))}`);
    const seen = [
      ...folders
        .filter((f: any) => f.files.some((x: any) => x.path === file))
        .map((f: any) => f.kind ?? f.folder ?? "folder"),
      ...(files.some((x: any) => x.path === file) ? ["unplaced"] : []),
    ];
    check(`${label}: ${file} is in`, seen.sort().join("+"), where);
  });

const routine = (label: string, state: string) =>
  scene(`${label}: routine read`, async () => {
    const { agent, routine: id } = kept();
    const list = await must("GET", `/v1/agents/${agent}/routines`);
    const rows = list.items ?? list.routines;
    check(
      `${label}: routines listed`,
      rows.map((r: any) => [r.name, r.state]),
      [["Rehearsal routine", state]],
    );
    const one = await must("GET", `/v1/routines/${id}`);
    check(
      `${label}: routine keeps its instructions`,
      JSON.stringify(one).includes("rehearsal routine instructions"),
      true,
    );
  });

async function make() {
  const connections = "/v1/installation/settings/connections";
  // An address one of the installation's containers had is refused for five
  // minutes after that container's last report, and the model may have got it.
  await until(
    "the connection to be taken",
    async () => {
      const made = await call("POST", connections, {
        id: "scene",
        kind: "anthropic",
        endpoint: "http://fake-messages:4010",
        auth_kind: "api_key",
        value: crypto.randomUUID(),
        acknowledge_private: true,
      });
      if (made.status < 300) return true;
      if (made.json?.error?.details?.reason_code !== "address_not_allowed")
        throw new Error(`connection -> ${made.status}`);
      await Bun.sleep(20_000);
      return null;
    },
    420_000,
  );
  // A release takes the whole list, the one after it what is added.
  const models = ["claude-sonnet-5"];
  const added = await call("POST", `${connections}/scene/models`, { add_models: models });
  if (added.status >= 300) await must("POST", `${connections}/scene/models`, { models });
  const teams = existsSync(`${root}/teams.json`) ? read(`${root}/teams.json`) : null;
  const made = await makeAgent("runner", teams?.alpha ?? (await makeTeam("runner")));
  const agent = made.agent.id;
  await setBudget(agent, 1000);
  await publish(made);
  await must("PUT", `/v1/agents/${agent}/memory-access`, {
    memory_access: "read_write",
  });
  // A routine posts to a Slack channel and there is no Slack here: its rows go
  // in by SQL, due in twenty days.
  const id = crypto.randomUUID();
  const install = crypto.randomUUID();
  const { user } = await must("GET", "/v1/auth/me");
  await sql(`INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
    SELECT '${install}', workspace_id, 'AREHEARSAL', 'TREHEARSAL' FROM agents WHERE id = '${agent}'`);
  await sql(`INSERT INTO routines (id, workspace_id, agent_id, created_by_user_id, name, instructions, schedule,
      time_zone, installation_id, channel_id, state, next_run_at, maker_checked)
    SELECT '${id}', workspace_id, id, '${user.id}', 'Rehearsal routine', 'rehearsal routine instructions',
      '{"kind":"daily","time":"09:00"}', 'UTC', '${install}', 'CREHEARSAL', 'on', now() + interval '20 days', true
    FROM agents WHERE id = '${agent}'`);
  keep("talks.json", { agent, routine: id, talks: {} } satisfies Kept);
}

/** The key of the fake GitHub App for both repositories, and an agent that works in them. */
const coder = (label: string) =>
  scene(`${label}: an agent for the repositories`, async () => {
    await as("owner");
    const key = await Bun.$`docker exec rehearsal-fake-git cat /tmp/key/app.pem`.text();
    for (const id of ["fixture-app", "attached-app"]) {
      const put = await call(
        "POST",
        `/v1/installation/settings/repositories/${id}/credential`,
        { value: key },
      );
      check(`${label}: the App key of ${id} is saved`, put.status < 300, true);
    }
    const made = await makeAgent("coder", await makeTeam("coders"));
    const agent = made.agent.id;
    await setBudget(agent, 1000);
    await publish(made);
    const now = await must("GET", `/v1/agents/${agent}/github`);
    await must("PUT", `/v1/agents/${agent}/github/settings`, {
      expected_revision: now.settings_revision,
      settings: {
        repositories: ["fixture-app", "attached-app"],
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review: false,
        },
        actions_allow: [],
      },
      push_attached: "allow",
    });
    keep("talks.json", { ...kept(), coder: agent });
  });

/** How each session's newest checkpoint holds an attached repository. */
const held = async (talk: Talk) =>
  sql(`SELECT coalesce(to_jsonb(c)->>'remote_base_attached', 'none') FROM checkpoints c
    JOIN sessions s ON s.id = c.session_id AND s.checkpoint_revision = c.revision WHERE s.id = '${talk.id}'`);
const bases = (label: string) =>
  scene(`${label}: how repositories are kept`, async () => {
    for (const [name, talk] of Object.entries(kept().talks))
      if (talk.repo)
        console.log(
          `SEEN ${label}: ${name} (${talk.repo}): attached base on its checkpoint: ${await held(talk)}`,
        );
  });

/** Whether a session goes on or waits for a person, and what it is then. */
const outcome = (talk: Talk, turn: string | undefined) =>
  until(
    "the session to stop or go on",
    async () => {
      const now = await get(`/v1/sessions/${talk.id}`);
      if (now.admission_state === "recovery_required")
        return { went: "stops", now, turn: null };
      if (turn === undefined)
        return now.admission_state === "active" ? { went: "goes", now, turn: null } : null;
      const at = await get(`/v1/sessions/${talk.id}/turns/${turn}`).catch(() => null);
      if (at === null) return null;
      if (!RUNNING.includes(at.status))
        return { went: at.status === "completed" ? "goes" : String(at.status), now, turn: at };
      await allowAll(talk.id);
      return null;
    },
    900_000,
  );

/** The release of the workers a session had, oldest first, and why it stopped. */
async function ranIn(label: string, name: string, id: string) {
  const script = `cat "$1"/workers/*.log | grep -F "$2" | grep -oE '"timestamp":"[^"]+"|"version":"[^"]+"|"attempt_id":"[^"]{12}' | paste - - - | awk '!seen[$NF]++' | sort | sed -E 's/"(timestamp|version|attempt_id)"://g'`;
  for (const line of (await Bun.$`bash -c ${script} _ ${root} ${id}`.nothrow().text()).split("\n"))
    if (line) console.log(`SEEN ${label}: ${name}: worker ${line}`);
  for (const line of (await sql(`SELECT left(id, 12), state, end_reason, started_at FROM attempts WHERE session_id = '${id}' ORDER BY started_at DESC LIMIT 3`)).split("\n"))
    if (line) console.log(`SEEN ${label}: ${name}: attempt ${line}`);
  const why = `for s in scheduler api reconciler; do docker logs --since 15m "$(docker ps -q --filter label=com.docker.compose.project=$1 --filter label=com.docker.compose.service=$s | head -1)" 2>&1; done | grep -F "$2" | grep -iE 'checkpoint|restore|incompatible|recovery|runtime' | grep -vE 'held_skipped' | cut -c1-600 | tail -5`;
  for (const line of (await Bun.$`bash -c ${why} _ ${project} ${id}`.nothrow().text()).split("\n"))
    if (line) console.log(`SEEN ${label}: ${name}: said ${line}`);
}

/** The next turn, an answer or a resume on a release that may not restore the save. */
const tried = (label: string, wanted: string, name: string) =>
  scene(`${label}: ${name} tried`, async () => {
    const at = kept();
    const talk = at.talks[name] as Talk;
    await as(talk.by ?? "owner");
    const before = await get(`/v1/sessions/${talk.id}`);
    let turn: string | undefined;
    let spec = "";
    if (talk.state === "waiting") {
      await allowAll(talk.id);
      turn = "2";
    } else if (talk.state === "paused") {
      await must("POST", `/v1/sessions/${talk.id}/resume`, {
        expected_revision: before.revision,
      });
    } else {
      spec = `${name}-${talk.specs.length + 1}`;
      talk.specs.push(spec);
      talk.lines.push(spec);
      const sent = await must("POST", `/v1/sessions/${talk.id}/messages`, {
        message: prompt(spec, [append(talk, spec)], probeOf(talk)),
      });
      turn = sent.turn_id;
    }
    const end = await outcome(talk, turn);
    console.log(
      `SEEN ${label}: ${name} (${talk.on ?? "runner"}, ${talk.repo ?? "no repository"}, was ${talk.state}): ${end.went}; session ${end.now.status} ${end.now.admission_state}, turn ${end.turn?.status ?? "-"}, actions ${JSON.stringify(end.now.available_actions)}`,
    );
    await ranIn(label, name, talk.id).catch(() => console.log(`SEEN ${label}: ${name}: its workers could not be read`));
    check(`${label}: ${name} goes on or stops`, end.went, wanted);
    if (end.went === "stops") {
      check(
        `${label}: ${name} keeps its checkpoint`,
        end.now.checkpoint_revision,
        before.checkpoint_revision,
      );
      if (talk.state === "idle") talk.left = turn;
      else talk.was = talk.state;
      talk.state = "stuck";
    } else {
      if (spec !== "") await judge(`${label}: ${spec}`, spec, talk.specs);
      if (turn !== undefined) await saved(talk.id);
      talk.state = "idle";
    }
    keep("talks.json", at);
  });

const retry = async (talk: Talk) => {
  const now = await get(`/v1/sessions/${talk.id}`);
  const sent = await call("POST", `/v1/sessions/${talk.id}/recovery-decisions`, {
    expected_revision: now.revision,
    reason: "rehearsal",
    decision: "retry_restore",
  });
  return { now, sent };
};

/** "Open again", as the guide says, once the target is back. */
const revive = (label: string, name: string) =>
  scene(`${label}: ${name} opened again`, async () => {
    const at = kept();
    const talk = at.talks[name] as Talk;
    if (talk.state !== "stuck") {
      console.log(`SEEN ${label}: ${name} is not stopped`);
      return;
    }
    await as(talk.by ?? "owner");
    const seen = await get(`/v1/sessions/${talk.id}`);
    const byItself = seen.admission_state !== "recovery_required";
    const { now, sent } = byItself
      ? { now: seen, sent: { status: 200 } }
      : await retry(talk);
    console.log(
      `SEEN ${label}: ${name}: ${byItself ? "goes on by itself" : "waits for the button"}; session ${now.status} ${now.admission_state}, actions ${JSON.stringify(now.available_actions)}`,
    );
    check(
      `${label}: ${name}: opening again is offered`,
      byItself || (now.available_actions ?? []).includes("retry_restore"),
      true,
    );
    check(`${label}: ${name}: the decision is taken`, sent.status < 300, true);
    const turn = talk.left ?? (talk.was === "waiting" ? "2" : undefined);
    await Bun.sleep(5000);
    const end = await outcome(talk, turn);
    check(
      `${label}: ${name} goes on${turn ? " with the turn it was given" : ""}`,
      end.went,
      "goes",
    );
    if (talk.left) {
      const spec = talk.specs.at(-1) ?? "";
      await judge(`${label}: ${spec}`, spec, talk.specs);
    }
    if (turn) await saved(talk.id);
    talk.state = "idle";
    delete talk.left;
    delete talk.was;
    keep("talks.json", at);
  });

/** Pressed before the servers and workers are of the new release. */
const early = (label: string, name: string) =>
  scene(`${label}: ${name} opened too early`, async () => {
    const talk = kept().talks[name] as Talk;
    await as(talk.by ?? "owner");
    const { sent } = await retry(talk);
    await Bun.sleep(90_000);
    const now = await get(`/v1/sessions/${talk.id}`);
    const turn = talk.left ? await get(`/v1/sessions/${talk.id}/turns/${talk.left}`) : null;
    console.log(
      `SEEN ${label}: ${name} opened too early: answered ${sent.status}, session ${now.status} ${now.admission_state}, its turn ${turn?.status ?? "-"}, actions ${JSON.stringify(now.available_actions)}`,
    );
  });

/** "Send the message again", after the check the guide has. */
const late = (label: string, name: string) =>
  scene(`${label}: ${name} gets its message again`, async () => {
    const at = kept();
    const talk = at.talks[name] as Talk;
    await as(talk.by ?? "owner");
    const now = await get(`/v1/sessions/${talk.id}`);
    const turn = talk.left ? await get(`/v1/sessions/${talk.id}/turns/${talk.left}`) : null;
    console.log(
      `SEEN ${label}: ${name}: session ${now.status} ${now.admission_state}, its turn ${turn?.status ?? "-"}, actions ${JSON.stringify(now.available_actions)}`,
    );
    if (now.admission_state === "recovery_required") {
      const { sent } = await retry(talk);
      check(`${label}: ${name}: the decision is taken`, sent.status < 300, true);
      await Bun.sleep(5000);
      if (talk.left) await outcome(talk, talk.left);
    }
    const spec = `${name}-again`;
    const sent = await must("POST", `/v1/sessions/${talk.id}/messages`, {
      message: prompt(spec, [bash(`head -1 ${talk.file}`)]),
    });
    const end = await outcome(talk, sent.turn_id);
    check(`${label}: ${name} goes on with the message sent again`, end.went, "goes");
    const last = (await modelCalls(spec)).at(-1);
    check(
      `${label}: ${name} knows its first turn`,
      last?.history.includes(`${name}-1`) ?? false,
      true,
    );
    await saved(talk.id);
    delete at.talks[name];
    keep("talks.json", at);
  });

/** Sessions whose saves were given up wait for a person. */
const waiting = (label: string) =>
  scene(`${label}: sessions that lost their saves`, async () => {
    await as("owner");
    const seen: Record<string, number> = {};
    for (const talk of Object.values(kept().talks)) {
      await as(talk.by ?? "owner");
      const now = await get(`/v1/sessions/${talk.id}`);
      seen[now.admission_state] = (seen[now.admission_state] ?? 0) + 1;
    }
    check(`${label}: their admission`, seen, {
      recovery_required: Object.keys(kept().talks).length,
    });
  });

const [verb, label = "", ...args] = process.argv.slice(2);
await login();
/** What a session's event stream holds: every stored frame, until it falls silent. */
async function frames(session: string) {
  const cookies = read(`${root}/cookies.json`) as Record<string, string>;
  const stop = new AbortController();
  const res = await fetch(`http://127.0.0.1:3000/v1/sessions/${session}/events`, {
    headers: { cookie: cookies.owner ?? "", "x-requested-with": "werft-web" },
    signal: stop.signal,
  });
  let text = "";
  if (res.status === 200 && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const part = await Promise.race([reader.read(), Bun.sleep(8000).then(() => null)]);
      if (part === null || part.done) break;
      text += decoder.decode(part.value, { stream: true });
    }
  } else text = await res.text();
  stop.abort();
  const lines = text.split("\n").filter((line) => /^(id|event|data): ?/.test(line));
  const kinds: Record<string, string> = {};
  let id = "";
  let kind = "";
  for (const line of lines) {
    if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("event:")) kind = line.slice(6).trim();
    if (id) kinds[id] = kind || "message";
    if (line.startsWith("data:")) id = kind = "";
  }
  return {
    kinds,
    status: res.status,
    ids: lines.filter((line) => line.startsWith("id:")).length,
    answers: lines.filter((line) => line.startsWith("data:") && line.includes("done old-")).length,
    hash: sha(lines.join("\n")),
  };
}

/** A conversation of long ago, which the archive job moves. */
const old = (label: string) =>
  scene(`${label}: an old conversation`, async () => {
    await as("owner");
    const id = await create(kept().agent, prompt("old-1", [bash("echo one")]));
    check(`${label}: the old conversation's turn 1`, (await settled(id, "1")).status, "completed");
    await saved(id);
    const sent = await must("POST", `/v1/sessions/${id}/messages`, { message: prompt("old-2", [bash("echo two")]) });
    check(`${label}: the old conversation's turn 2`, (await settled(id, sent.turn_id)).status, "completed");
    await saved(id);
    keep("old.json", { id });
  });
const story = (label: string, how: string) =>
  scene(`${label}: the old conversation opens`, async () => {
    await as("owner");
    const held = read(`${root}/old.json`);
    const now = await frames(held.id);
    const chunks = await sql(`SELECT count(*) FROM session_event_archives WHERE session_id = '${held.id}'`);
    const left = await sql(`SELECT count(*) FROM events WHERE session_id = '${held.id}'`);
    console.log(`SEEN ${label}: the old conversation: files ${chunks}, events left in the database ${left}, frames ${now.ids}, status ${now.status}`);
    if (how === "lost") {
      check(`${label}: the old conversation still opens`, now.status, 200);
      check(`${label}: its lost answers are not made up`, now.answers < held.now.answers, true);
    } else if (how === "first") {
      check(`${label}: the old conversation has its answers`, now.answers > 0 && now.ids > 0, true);
      keep("old.json", { ...held, now });
    } else {
      const { hash, kinds, ids, ...told } = now;
      const { hash: was, kinds: then, ids: count, ...before } = held.now;
      const added = Object.keys(kinds).filter((id) => !(id in then)).map((id) => kinds[id]);
      console.log(`SEEN ${label}: the old conversation: frames ${count} -> ${ids}, added ${JSON.stringify(added)}`);
      check(`${label}: frames of the old conversation that are gone`, Object.keys(then).filter((id) => !(id in kinds)).length, 0);
      // Giving up its save is told in the conversation.
      if (how !== "given") check(`${label}: frames added to the old conversation`, added.length, 0);
      check(`${label}: the old conversation reads as before`, told, before);
      console.log(`SEEN ${label}: the old conversation's frames are ${hash === was ? "" : "not "}the same to the byte`);
    }
  });
const more = (label: string) =>
  scene(`${label}: the old conversation goes on`, async () => {
    await as("owner");
    const { id } = read(`${root}/old.json`);
    const sent = await must("POST", `/v1/sessions/${id}/messages`, { message: prompt("old-3", [bash("echo three")]) });
    check(`${label}: the old conversation's next turn`, (await settled(id, sent.turn_id)).status, "completed");
    const last = (await modelCalls("old-3")).at(-1);
    check(`${label}: it knows its first turns`, ["old-1", "old-2"].every((spec) => last?.history.includes(spec)), true);
  });

if (verb === "make") await make();
else if (verb === "start") for (const name of args) await start(label, name);
else if (verb === "carry") await carry(label, args[0] ?? "", args[1] ?? "owner");
else if (verb === "running") await running(label, args[0] ?? "");
else if (verb === "cut") await cut(label);
else if (verb === "pause") await pause(label, args[0] ?? "");
else if (verb === "wait") await wait(label, args[0] ?? "", args[1]);
else if (verb === "turns")
  for (const name of args.length
    ? args
    : Object.keys(kept().talks).filter(
        (n) =>
          kept().talks[n]?.state !== "stuck" &&
          !(process.env.SKIP ?? "").split(" ").includes(n),
      ))
    await next(label, name);
else if (verb === "mark") {
  // What a person or a stop did to them outside this script.
  const at = kept();
  for (const name of args.slice(1))
    (at.talks[name] as Talk).state = args[0] as Talk["state"];
  keep("talks.json", at);
} else if (verb === "stuck") {
  // Without touching them: do they go on by themselves?
  for (const [name, talk] of Object.entries(kept().talks))
    if (talk.state === "stuck") {
      await as(talk.by ?? "owner");
      const now = await get(`/v1/sessions/${talk.id}`);
      console.log(
        `SEEN ${label}: ${name}: session ${now.status} ${now.admission_state}, actions ${JSON.stringify(now.available_actions)}`,
      );
    }
} else if (verb === "coder") await coder(label);
else if (verb === "bases") await bases(label);
else if (verb === "tried")
  for (const name of args.slice(1)) await tried(label, args[0] ?? "", name);
else if (verb === "early") await early(label, args[0] ?? "");
else if (verb === "late") await late(label, args[0] ?? "");
else if (verb === "revive") for (const name of args) await revive(label, name);
else if (verb === "waiting") await waiting(label);
else if (verb === "keepsakes")
  for (const name of args)
    await remember(label, "own.md", `of-${name}`, undefined, name);
else if (verb === "old") await old(label);
else if (verb === "story") await story(label, args[0] ?? "");
else if (verb === "more") await more(label);
else if (verb === "remember")
  await remember(label, args[0] ?? "", args[1] ?? "", args[2]);
else if (verb === "recall") await recall(label, (args[0] ?? "").split(","));
else if (verb === "edit") await edit(label, args[0] ?? "", args[1] ?? "");
else if (verb === "placed") await placed(label, args[0] ?? "", args[1] ?? "");
else if (verb === "routine") await routine(label, args[0] ?? "");
else if (verb === "routine-pause") {
  const paused = await call("POST", `/v1/routines/${kept().routine}/pause`);
  check(`${label}: routine paused`, paused.status, 200);
} else throw new Error("unknown verb");
