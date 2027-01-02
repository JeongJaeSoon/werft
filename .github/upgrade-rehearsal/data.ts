// seed | verify <label> | write <label> <n> | compare <label> <before> <after> [up|up-v080|lost|same]
// Prints status codes, names it made up and counts; never a row or a credential.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

export const root = `${process.env.RUNNER_TEMP}/rehearsal`;
const api = "http://127.0.0.1:3000";
export const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
export const keep = (file: string, value: unknown) =>
  writeFileSync(`${root}/${file}`, JSON.stringify(value), { mode: 0o600 });

export function check(name: string, seen: unknown, wanted: unknown) {
  const line = `${name}: ${JSON.stringify(seen)} (want ${JSON.stringify(wanted)})`;
  console.log(`CHECK ${line}`);
  if (JSON.stringify(seen) !== JSON.stringify(wanted))
    appendFileSync(`${root}/failed`, `${line}\n`);
}

let cookie = "";
/** Whoever the next calls are made as: "owner", or a name of people.json. */
export async function as(name: string, fresh = false): Promise<number> {
  const file = `${root}/cookies.json`;
  const jar: Record<string, string> = existsSync(file) ? read(file) : {};
  cookie = fresh ? "" : (jar[name] ?? "");
  if (cookie !== "" && (await quiet("GET", "/v1/auth/me")).status === 200) return 200;
  cookie = "";
  const account =
    name === "owner" ? read(`${root}/account.json`) : read(`${root}/people.json`)[name].login;
  const { status } = await quiet("POST", "/v1/auth/login", account);
  jar[name] = cookie;
  keep("cookies.json", jar);
  return status;
}
/** `call` without its line. */
export async function quiet(method: string, path: string, body?: unknown, key?: string) {
  const log = console.log;
  console.log = () => {};
  try {
    return await call(method, path, body, key);
  } finally {
    console.log = log;
  }
}
export async function call(method: string, path: string, body?: unknown, key?: string) {
  const res = await fetch(api + path, {
    method,
    headers: {
      "content-type": "application/json",
      "x-requested-with": "werft-web",
      ...(method === "POST" ? { "idempotency-key": crypto.randomUUID() } : {}),
      ...(key ? { authorization: `Bearer ${key}` } : cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const session = res.headers
    .getSetCookie()
    .find((c) => c.startsWith("__Host-werft_session="));
  if (session) cookie = session.split(";")[0] ?? "";
  const json = (await res.json().catch(() => ({}))) as any;
  console.log(
    `${method} ${path.replace(/[0-9a-f-]{36}/g, "{id}")} -> ${res.status} ${json?.error?.code ?? ""} ${res.status >= 400 ? (json?.error?.details?.reason_code ?? "") : ""}`,
  );
  return { status: res.status, json };
}

export async function must(method: string, path: string, body?: unknown) {
  const r = await call(method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status}`);
  return r.json;
}

export const login = async () => {
  if ((await as("owner")) !== 200) throw new Error("the owner cannot log in");
};

const card = (model: string) => ({
  role: "rehearsal role",
  instructions: "rehearsal instructions",
  language: "en",
  model,
  capabilities: { mcp: null },
  rules: [],
});

export async function makeTeam(name: string) {
  const me = await must("GET", "/v1/auth/me");
  const made = await must("POST", "/v1/teams", { name });
  const team = made.team?.id ?? made.id;
  await must("POST", `/v1/teams/${team}/members`, { user_id: me.user.id });
  return team as string;
}

export async function makeAgent(slug: string, team: string, model = "claude-sonnet-5") {
  const made = await must("POST", "/v1/agents", {
    slug,
    name: slug,
    managing_team_id: team,
    card: card(model),
  });
  return made as { agent: { id: string; activation_revision: number }; versions: { id: string }[] };
}

/** Gives an agent the fake model's connection and publishes it. */
export async function publish(made: Awaited<ReturnType<typeof makeAgent>>) {
  const id = made.agent.id;
  const { settings } = await must("POST", `/v1/agents/${id}/settings`, {
    version_id: made.versions[0]?.id,
    connection_id: "scene",
  });
  await must("POST", `/v1/agents/${id}/activate`, {
    settings_id: settings.id,
    expected_revision: made.agent.activation_revision,
  });
}

export const setBudget = (agent: string, cost: number, revision?: string | null) =>
  must("PUT", `/v1/agents/${agent}/budget-limit`, {
    cost_usd: cost,
    ...(revision === undefined ? {} : { expected_revision: revision }),
  });

const features = {
  workflows: false,
  actions: false,
  checks: false,
  review: false,
};

async function saveGitHub(agent: string, pushAttached?: "allow" | "deny") {
  const now = await must("GET", `/v1/agents/${agent}/github`);
  const save = (held: object) => ({
    expected_revision: now.settings_revision,
    settings: { repositories: ["sample-app"], features: held, actions_allow: [] },
    ...(pushAttached ? { push_attached: pushAttached } : {}),
    // Asked for by one release and refused by a later one.
    ...("start_repository_id" in now ? { start_repository_id: null } : {}),
  });
  const path = `/v1/agents/${agent}/github/settings`;
  // `issues` is asked for by the release before and refused by the next.
  const put = await call("PUT", path, save({ ...features, issues: false }));
  if (put.status === 400) await must("PUT", path, save(features));
  else if (put.status >= 300) throw new Error(`PUT GitHub settings -> ${put.status}`);
}

type Held = { id: string; budget: number; push?: string };

async function seed() {
  await login();
  const workspace = (await must("GET", "/v1/auth/me")).workspace;
  await must("PATCH", `/v1/workspaces/${workspace.id}`, {
    name: "Rehearsal renamed",
    expected_name: workspace.name,
  });
  await must("POST", `/v1/workspaces/${workspace.id}/audit-retention`, {
    audit_retention_days: 123,
  });
  const team = await makeTeam("rehearsal");
  const main = (await makeAgent("rehearsal", team)).agent.id;
  await setBudget(main, 321);
  await saveGitHub(main, "allow");
  const legacy = (await makeAgent("legacy", team)).agent.id;
  await setBudget(legacy, 12.5);
  await saveGitHub(legacy, "allow");
  const key = await must("POST", "/v1/api-keys", {
    kind: "personal",
    scopes: ["sessions:read"],
  });
  keep("seed.json", { team, key: key.secret });
  keep("expect.json", {
    rehearsal: { id: main, budget: 321, push: "allow" },
    legacy: { id: legacy, budget: 12.5, push: "allow" },
  });
}

async function verify(label: string) {
  cookie = "";
  const loggedIn = await call("POST", "/v1/auth/login", read(`${root}/account.json`));
  check(`${label}: login with the first account`, loggedIn.status, 200);
  const me = (await call("GET", "/v1/auth/me")).json;
  check(`${label}: workspace name`, me.workspace?.name, "Rehearsal renamed");
  check(`${label}: audit retention days`, me.workspace?.settings?.audit_retention_days, 123);
  const expect = read(`${root}/expect.json`) as Record<string, Held>;
  for (const [slug, held] of Object.entries(expect)) {
    const got = await call("GET", `/v1/agents/${held.id}`);
    check(`${label}: agent ${slug} read`, got.status, 200);
    check(`${label}: agent ${slug} holds its instructions`, JSON.stringify(got.json).includes("rehearsal instructions"), true);
    const budget = await call("GET", `/v1/agents/${held.id}/budget-limit`);
    check(`${label}: agent ${slug} budget read`, budget.status, 200);
    check(`${label}: agent ${slug} budget cost_usd`, budget.json.limit?.cost_usd, held.budget);
    if (held.push) {
      const github = await call("GET", `/v1/agents/${held.id}/github`);
      check(`${label}: agent ${slug} GitHub settings read`, github.status, 200);
      check(`${label}: agent ${slug} push_attached`, github.json.push_attached, held.push);
      check(`${label}: agent ${slug} GitHub repositories`, github.json.github?.repositories, ["sample-app"]);
    }
  }
  const budgets = await call("GET", "/v1/agent-budgets");
  check(`${label}: every agent's budget listed`, budgets.status, 200);
  const keyed = await call("GET", "/v1/sessions", undefined, read(`${root}/seed.json`).key);
  check(`${label}: the API key made before still answers`, keyed.status, 200);
}

// Changes a budget, makes a new one, and saves GitHub settings.
async function write(label: string, n: number) {
  cookie = "";
  await login();
  const expect = read(`${root}/expect.json`) as Record<string, Held>;
  const { team } = read(`${root}/seed.json`);
  const rehearsal = expect.rehearsal as Held;
  const legacy = expect.legacy as Held;
  const before = await must("GET", `/v1/agents/${rehearsal.id}/budget-limit`);
  const changed = await call("PUT", `/v1/agents/${rehearsal.id}/budget-limit`, {
    cost_usd: 500 + n,
    expected_revision: before.revision,
  });
  check(`${label}: change a budget limit`, changed.status, 200);
  rehearsal.budget = 500 + n;
  const slug = `made-${n}`;
  const made = (await makeAgent(slug, team)).agent.id;
  const created = await call("PUT", `/v1/agents/${made}/budget-limit`, {
    cost_usd: 70 + n,
    expected_revision: null,
  });
  check(`${label}: create a new budget limit`, created.status, 200);
  expect[slug] = { id: made, budget: 70 + n };
  rehearsal.push = rehearsal.push === "allow" ? "deny" : "allow";
  await saveGitHub(rehearsal.id, rehearsal.push as "allow" | "deny");
  // Left out, a save keeps the policy the row has.
  await saveGitHub(legacy.id);
  keep("expect.json", expect);
}

const REPORTS = new Set([
  "public.conversation_runtime_reports",
  "public.conversation_runtime_tokens",
  "public.deletion_replay",
  "public.installation_component_addresses",
  "public.installation_host_addresses",
  // How far a fill in the background has come.
  "public.neutral_field_progress",
  // When GitHub is read next.
  "public.github_mention_reads",
  "public.scheduler_pass_totals",
]);

/** What each step says it changes: a table's columns, "*" for its rows. */
const CARRIED: Record<string, string[]> = {
  "public.model_call_archives": ["version_id"],
  "public.session_event_archives": ["version_id"],
  "public.checkpoints": ["manifest_sha256", "manifest_version"],
  "public.checkpoint_bundle_verdicts": ["*"],
};
/** What the guide says this release's migrate changes. */
const MOVED: Record<string, string[]> = {
  "public.installation_config": ["*"],
  "public.secret_values": ["*"],
  "public.memberships": ["cut_off_at"],
};
const TOLD: Record<string, Record<string, string[]>> = {
  up: { ...CARRIED, ...MOVED },
  // Of members disabled before, what was theirs alone is cleaned up.
  "up-v080": {
    ...CARRIED,
    ...MOVED,
    "public.sessions": ["takeover_required_at", "updated_at"],
    // GitHub's number of a repository that had none, and the count it moves.
    "public.catalog_repositories": ["github_repository_id"],
    "public.settings_generation": ["generation"],
    "public.web_sessions": ["revoked_at"],
    "public.workspace_mcp_connections": ["*"],
  },
  // Files and saves given up for good.
  lost: {
    ...CARRIED,
    ...MOVED,
    "public.checkpoints": ["*"],
    "public.sessions": ["*"],
  },
  same: CARRIED,
  again: { ...CARRIED, ...MOVED },
};
/** The tables that go on the way from v0.8.0. */
const GONE = [
  "agent_pull_request_settings",
  "bootstrap_token_uses",
  "judgment_buffer_overflows",
  "memory_candidate_releases",
  "memory_candidates",
  "memory_derivations",
  "memory_promotions",
  "memory_tombstones",
  "slack_thread_bot_turns",
  "workers",
].map((name) => `public.${name}`);

function compare(label: string, before: string, after: string, kind = "same") {
  const told = TOLD[kind] ?? {};
  const rows = (dir: string, table: string): Record<string, unknown>[] =>
    readFileSync(`${dir}/${table}`, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const md5 = (list: string[]) =>
    new Bun.CryptoHasher("md5").update(list.sort().join("\n")).digest("hex");
  const now = new Set(readdirSync(after));
  const then = readdirSync(before).sort();
  const changed: string[] = [];
  const gone: string[] = [];
  console.log(`added tables: ${[...now].filter((t) => !then.includes(t)).join(" ") || "none"}`);
  for (const table of then) {
    if (!now.has(table)) {
      gone.push(table);
      console.log(`table ${table}: removed, had ${rows(before, table).length} rows`);
      continue;
    }
    const a = rows(before, table);
    const b = rows(after, table);
    const keys = (list: Record<string, unknown>[]) => new Set(list.flatMap((r) => Object.keys(r)));
    const ka = keys(a);
    const kb = keys(b);
    const common = [...ka].filter((k) => kb.has(k)).sort();
    const project = (r: Record<string, unknown>) => JSON.stringify(common.map((k) => [k, r[k]]));
    const dropped = a.length && b.length ? [...ka].filter((k) => !kb.has(k)) : [];
    const added = a.length && b.length ? [...kb].filter((k) => !ka.has(k)) : [];
    const ha = md5(a.map(project));
    const hb = md5(b.map(project));
    const same = a.length === b.length && ha === hb;
    if (a.length || b.length)
      console.log(
        `table ${table}: rows ${a.length} -> ${b.length}, md5 ${ha.slice(0, 12)} -> ${hb.slice(0, 12)}` +
          `${added.length ? `, new columns ${added}` : ""}${dropped.length ? `, dropped columns ${dropped}` : ""}`,
      );
    if (!same) {
      const left = new Set(b.map(project));
      const lost = a.filter((r) => !left.has(project(r)));
      // Which columns differ, never their values.
      const columns = new Set<string>();
      for (const row of lost) {
        // Some tables have no id column.
        const key = (r: Record<string, unknown>) => JSON.stringify(r.id ?? (r.revision !== undefined && r.session_id ? [r.session_id, r.revision] : (r.agent_id ?? r[common[0] ?? ""])));
        const twin = b.find((r) => key(r) === key(row));
        if (twin)
          for (const k of common)
            if (JSON.stringify(twin[k]) !== JSON.stringify(row[k])) columns.add(k);
      }
      const said = `${table}(${lost.length} of ${a.length} rows changed or gone${columns.size ? `: ${[...columns]}` : ""})`;
      console.log(said);
      const allowed = told[table] ?? [];
      const asTold =
        allowed.includes("*") ||
        (allowed.length > 0 &&
          a.length <= b.length &&
          columns.size > 0 &&
          [...columns].every((c) => allowed.includes(c)));
      // Rows only added are the step's own records; REPORTS hold what the
      // running processes report about themselves.
      if (lost.length > 0 && !REPORTS.has(table) && !asTold) changed.push(said);
    }
  }
  check(`${label}: tables removed`, gone, kind === "up-v080" ? GONE : []);
  check(`${label}: tables whose rows differ`, changed, []);
}

// talks.ts imports the helpers above.
const [verb, ...args] = import.meta.main ? process.argv.slice(2) : [""];
if (verb === "seed") await seed();
else if (verb === "verify") await verify(args[0] ?? "");
else if (verb === "write") await write(args[0] ?? "", Number(args[1] ?? 1));
else if (verb === "compare") compare(args[0] ?? "", args[1] ?? "", args[2] ?? "", args[3]);
else if (verb !== "") throw new Error("seed | verify | write | compare");
