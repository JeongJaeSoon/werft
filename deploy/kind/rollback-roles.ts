/**
 * Who may do what, over an upgrade and the way back (rollback-scene.sh): people
 * and teams made on the release through the public API, then each stage signs
 * everyone in afresh and holds what they see and change to the upgrade guide.
 *
 *   bun deploy/kind/rollback-roles.ts <command> <state file> <owner header file>
 *     people    on the release: the people, two teams, an agent of each
 *     sessions  on the release: sessions shared with a team
 *     check <stage>   released | upgraded | rolled-back | again
 *     later <stage>   what is changed on that stage, for the next to carry
 *
 * The state file (0600) holds the made-up passwords; none is printed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [command = "", statePath = "", ownerHeader = "", stage = ""] =
  process.argv.slice(2);
const base = process.env.KIND_API_URL ?? "";
const namespace = process.env.NAMESPACE ?? "werft";
if (!base || !statePath) throw new Error("KIND_API_URL and a state file");

type Person = { id: string; password: string; workspaceRole: string };
type State = {
  workspace: string;
  owner: string;
  people: Record<string, Person>;
  teams: Record<string, string>;
  agents: Record<string, string>;
  sessions: Record<string, string>;
  /** Disabled on the release, before the upgrade. */
  gone?: Person;
  /** What each check saw on the release. */
  seen?: Record<string, string>;
  /** Sessions hidden, booked for deletion, or asked to be hidden. */
  hidden?: Record<string, string>;
};
const state: State = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : {
      workspace: "",
      owner: "",
      people: {},
      teams: {},
      agents: {},
      sessions: {},
    };
const save = () =>
  writeFileSync(statePath, JSON.stringify(state), { mode: 0o600 });

let problems = 0;
function check(name: string, seen: string, wanted: string) {
  console.log(`CHECK ${name}: ${seen} (${wanted})`);
  if (seen !== wanted) {
    problems += 1;
    console.log(`PROBLEM ${name}: '${seen}', not '${wanted}'`);
  }
}
/**
 * The first stage's answer is kept, and every later stage is to give the same,
 * with who joined since (`joined`) beside them.
 */
function same(name: string, seen: string, joined: string[] = []) {
  const kept = state.seen ?? {};
  state.seen = kept;
  if (stage === "released") {
    kept[name] = seen;
    save();
  }
  const wanted = [...(kept[name] ?? "nothing kept").split(","), ...joined]
    .sort()
    .join(",");
  check(`${stage}: ${name}`, seen, joined.length > 0 ? wanted : (kept[name] ?? "nothing kept"));
}

class Client {
  constructor(private cookie = "") {}
  async ask(method: string, path: string, body?: unknown) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          "x-requested-with": "werft-web",
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(method === "POST"
            ? { "idempotency-key": crypto.randomUUID() }
            : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? null : JSON.stringify(body),
      });
      const text = await response.text();
      // Sign-ins share one address here, and only so many go a minute.
      if ([429, 503].includes(response.status) && attempt < 10) {
        await Bun.sleep(12_000);
        continue;
      }
      const set = response.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-werft_session="));
      if (set) this.cookie = set.split(";")[0] ?? "";
      let parsed: any = null;
      try {
        parsed = text === "" ? null : JSON.parse(text);
      } catch {}
      return { status: response.status, body: parsed };
    }
  }
  async must(status: number, method: string, path: string, body?: unknown) {
    const answer = await this.ask(method, path, body);
    if (answer.status !== status) {
      const { code, details } = answer.body?.error ?? {};
      throw new Error(
        `${method} ${path} answered ${answer.status}, expected ${status}: ${JSON.stringify({ code, details })}`,
      );
    }
    return answer.body;
  }
}

const owner = new Client(
  /^Cookie: (.*)$/m.exec(readFileSync(ownerHeader, "utf8"))?.[1] ?? "",
);

function sql(query: string): string {
  const run = Bun.spawnSync([
    "kubectl",
    "-n",
    namespace,
    "exec",
    "deploy/postgres",
    "--",
    ...["psql", "-U", "postgres", "-d", "sessions", "-v", "ON_ERROR_STOP=1"],
    "-Atqc",
    query,
  ]);
  if (run.exitCode !== 0) throw new Error(`psql: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const emailOf = (name: string) => `vl-${name}@example.com`;

async function join(inviter: Client, name: string, role: string) {
  const { invite_token } = await inviter.must(201, "POST", "/v1/invites", {
    email: emailOf(name),
    role,
  });
  const password = crypto.randomUUID() + crypto.randomUUID();
  const joined = new Client();
  await joined.must(200, "POST", "/v1/invites/accept", {
    token: invite_token,
    password,
    // One name is an address, which the newer release cuts at the @.
    display_name: name === "admin2" ? emailOf(name) : name,
  });
  const me = await joined.must(200, "GET", "/v1/auth/me");
  state.people[name] = { id: me.user.id, password, workspaceRole: role };
  save();
  return joined;
}

async function signIn(name: string) {
  const client = new Client();
  const answer = await client.ask("POST", "/v1/auth/login", {
    email: emailOf(name),
    password: state.people[name]?.password,
  });
  return { client, status: answer.status };
}

async function published(slug: string, team: string) {
  const { items } = await owner.must(200, "GET", "/v1/connections");
  const connection = items[0];
  const made = await owner.must(201, "POST", "/v1/agents", {
    slug,
    name: slug,
    managing_team_id: team,
    card: {
      role: "upgrade check",
      instructions: "Do what the scripted prompt says.",
      language: "en",
      model: connection.models[0],
      capabilities: { mcp: null },
      rules: [],
    },
  });
  const path = `/v1/agents/${made.agent.id}`;
  await owner.must(200, "PUT", `${path}/budget-limit`, { cost_usd: 1000 });
  const saved = await owner.must(200, "POST", `${path}/settings`, {
    version_id: made.versions[0].id,
    connection_id: connection.id,
  });
  await owner.must(200, "POST", `${path}/activate`, {
    settings_id: saved.settings.id,
    expected_revision: made.agent.activation_revision,
  });
  return made.agent.id as string;
}

// One turn, the share, then a pause, so that its worker leaves room.
async function session(
  name: string,
  client: Client,
  agent: string,
  share: Record<string, unknown>,
) {
  const spec = { id: `rb-role-${name}`, steps: [], final: `${name} answer` };
  const made = await client.must(201, "POST", "/v1/sessions", {
    agent_id: state.agents[agent],
    message: `GATE-SPEC ${JSON.stringify(spec)}`,
  });
  const path = `/v1/sessions/${made.session_id}`;
  const until = async (what: string, holds: () => Promise<boolean>) => {
    for (let tries = 0; tries < 300; tries++) {
      if (await holds()) return;
      await Bun.sleep(1000);
    }
    throw new Error(`${name}: ${what} never held`);
  };
  await until("turn 1 completed", async () => {
    const turn = await client.ask("GET", `${path}/turns/1`);
    return turn.body?.status === "completed";
  });
  await client.must(200, "POST", `${path}/share`, share);
  const { revision } = await client.must(200, "GET", path);
  await client.must(202, "POST", `${path}/pause`, {
    expected_revision: revision,
    reason: "rollback scene",
  });
  await until("paused", async () => {
    const now = await client.ask("GET", path);
    return now.body?.admission_state === "paused";
  });
  state.sessions[name] = made.session_id;
  save();
  console.log(`session ${name}: ${JSON.stringify(share.scope)} by its starter`);
}

async function people() {
  const me = await owner.must(200, "GET", "/v1/auth/me");
  state.workspace = me.workspace.id;
  state.owner = me.user.id;
  await join(owner, "admin2", "owner");
  for (const name of ["lead", "mate", "umate", "direct", "outsider"]) {
    await join(owner, name, "member");
  }
  await join(owner, "gone", "member");
  const gone = state.people.gone as Person;
  await owner.must(200, "POST", `/v1/members/${gone.id}/disable`, {
    reason: "left before the upgrade",
  });
  delete state.people.gone;
  state.gone = gone;
  save();
  const team = async (name: string, members: string[]) => {
    const made = await owner.must(201, "POST", "/v1/teams", { name });
    for (const member of members) {
      await owner.must(200, "POST", `/v1/teams/${made.team.id}/members`, {
        user_id: state.people[member]?.id,
      });
    }
    return made.team.id as string;
  };
  state.teams.support = await team("Support", ["lead", "mate"]);
  await owner.must(
    200,
    "PATCH",
    `/v1/teams/${state.teams.support}/members/${state.people.lead?.id}`,
    { role: "manager" },
  );
  state.teams.unassigned = await team("Second", ["umate"]);
  state.agents.support = await published("vl-support", state.teams.support);
  state.agents.unassigned = await published(
    "vl-unassigned",
    state.teams.unassigned,
  );
  await owner.must(200, "POST", `/v1/agents/${state.agents.unassigned}/managers`, {
    user_id: state.people.direct?.id,
  });
  save();
}

async function sessions() {
  const lead = (await signIn("lead")).client;
  const mate = (await signIn("mate")).client;
  const umate = (await signIn("umate")).client;
  await session("inside", mate, "support", { scope: "workspace" });
  await session("named-team", lead, "support", {
    scope: "team",
    team_ids: [state.teams.support],
  });
  await session("unassigned", umate, "unassigned", { scope: "workspace" });
}

async function later() {
  const umate = (await signIn("umate")).client;
  if (stage === "upgraded") {
    const admin2 = (await signIn("admin2")).client;
    await join(admin2, "newmate", "member");
    const lead = (await signIn("lead")).client;
    await lead.must(200, "POST", `/v1/teams/${state.teams.support}/members`, {
      user_id: state.people.newmate?.id,
    });
    await lead.must(
      200,
      "PATCH",
      `/v1/teams/${state.teams.support}/members/${state.people.mate?.id}`,
      { role: "member" },
    );
    await session("unassigned-new", umate, "unassigned", {
      scope: "workspace",
    });
    for (const name of ["mate", "newmate"]) {
      const answer = await (await signIn(name)).client.ask(
        "PATCH",
        `/v1/agents/${state.agents.support}`,
        { description: `lowered ${name}` },
      );
      check(`${stage}: ${name}, a team member, edits the agent`, `${answer.status}`, "403");
    }
  } else if (stage === "rolled-back") {
    await session("unassigned-old", umate, "unassigned", {
      scope: "workspace",
    });
  }
}

async function verify() {
  const late = state.people.newmate ? ["newmate"] : [];
  const known = `(CASE WHEN u.id = '${state.owner}' THEN 'owner' ELSE replace(split_part(u.email, '@', 1), 'vl-', '') END)`;
  const mine = `(u.id = '${state.owner}' OR u.email LIKE 'vl-%@example.com')`;
  const sorted = (list: string) => list.split(",").sort().join(",");
  same(
    "workspace roles",
    sorted(
      sql(
        `SELECT string_agg(${known} || '=' || m.role, ',') FROM memberships m JOIN users u ON u.id = m.user_id WHERE ${mine}`,
      ),
    ),
    late.map((name) => `${name}=member`),
  );
  same(
    "team roles",
    sorted(
      sql(
        `SELECT string_agg(CASE WHEN t.id = '${state.teams.support}' THEN 'support' ELSE 'second' END || ':' || ${known} || '=' || mm.role, ',')
          FROM member_team_members mm JOIN member_teams t ON t.id = mm.team_id JOIN users u ON u.id = mm.user_id
          WHERE mm.removed_at IS NULL AND t.id IN ('${state.teams.support}', '${state.teams.unassigned}')`,
      ),
    ),
    late.map((name) => `support:${name}=member`),
  );
  same(
    "agent managers named one by one",
    sorted(
      sql(
        `SELECT string_agg(${known}, ',') FROM agent_admins aa JOIN users u ON u.id = aa.user_id WHERE aa.agent_id IN ('${state.agents.support}', '${state.agents.unassigned}')`,
      ),
    ),
  );
  same(
    "primary owner",
    sql(
      `SELECT count(*) FROM workspaces WHERE id = '${state.workspace}' AND primary_owner_user_id = '${state.owner}'`,
    ),
  );
  same(
    "display names",
    sql(
      `SELECT string_agg(${known} || '=' || u.display_name, ',' ORDER BY ${known}) FROM users u WHERE u.email LIKE 'vl-%@example.com' AND u.email <> '${emailOf("newmate")}'`,
    ),
  );
  if (stage === "released") {
    const roles = state.seen?.["workspace roles"] ?? "";
    check("released: roles of the people made", roles, "admin2=owner,direct=member,gone=member,lead=member,mate=member,outsider=member,owner=owner,umate=member");
  }
  if (state.gone) {
    const answer = await new Client().ask("POST", "/v1/auth/login", {
      email: emailOf("gone"),
      password: state.gone.password,
    });
    same("sign-in of the member disabled before the upgrade", `${answer.status}`);
    same(
      "rows of the member disabled before the upgrade that say so",
      sql(
        `SELECT count(*) FROM memberships WHERE user_id = '${state.gone.id}' AND disabled_at IS NOT NULL`,
      ),
    );
  }
  console.log(
    `${stage}: shares: ${sql(`SELECT string_agg(coalesce(sh.scope, 'none') || ' r' || coalesce(sh.revision, 0) || ' teams ' || (SELECT count(*) FROM session_share_targets x WHERE x.session_id = s.id AND x.team_id IS NOT NULL), '; ' ORDER BY s.created_at) FROM sessions s LEFT JOIN session_shares sh ON sh.session_id = s.id WHERE s.id IN (${Object.values(
      state.sessions,
    )
      .map((id) => `'${id}'`)
      .join(",")})`)}`,
  );

  const clients: Record<string, Client> = { owner };
  const failed: string[] = [];
  for (const name of Object.keys(state.people)) {
    const { client, status } = await signIn(name);
    if (status !== 200) failed.push(`${name} ${status}`);
    clients[name] = client;
  }
  check(
    `${stage}: people whose password does not sign them in`,
    failed.join(",") || "none",
    "none",
  );

  const allowed = async (ask: (name: string, client: Client) => Promise<number>) => {
    const yes: string[] = [];
    const odd: string[] = [];
    for (const [name, client] of Object.entries(clients)) {
      const status = await ask(name, client);
      if (status === 200) yes.push(name);
      else if (status !== 403 && status !== 404) odd.push(`${name} ${status}`);
    }
    return [...yes.sort(), ...odd].join(",");
  };
  const sane = (name: string, seen: string, yes: string[], no: string[]) => {
    const names = seen.split(",");
    check(
      `${stage}: ${name}, sanity`,
      `${yes.every((one) => names.includes(one))} ${no.some((one) => names.includes(one))}`,
      "true false",
    );
  };
  for (const name of ["support", "unassigned"]) {
    const seen = await allowed(async (person, client) => {
      const answer = await client.ask(
        "PATCH",
        `/v1/agents/${state.agents[name]}`,
        { description: `${stage} by ${person}` },
      );
      return answer.status;
    });
    same(`who edits the ${name} agent`, seen);
    if (name === "support") {
      sane(`who edits the ${name} agent`, seen, ["lead", "owner"], ["mate", "outsider", "newmate"]);
    } else {
      sane(`who edits the ${name} agent`, seen, ["direct", "owner", "umate"], ["mate", "outsider"]);
    }
  }
  for (const [name, id] of Object.entries(state.sessions)) {
    const seen = await allowed(
      async (_, client) => (await client.ask("GET", `/v1/sessions/${id}`)).status,
    );
    // Those made on a later stage are shared as the first of their agent.
    const first = name.startsWith("unassigned") ? "unassigned" : name;
    same(
      `who sees the ${first} session`,
      seen,
      seen.includes("mate") && first !== "unassigned" ? late : [],
    );
    sane(`who sees the ${name} session`, seen, [first === "unassigned" ? "umate" : "mate"], ["outsider"]);
  }

  for (const name of ["owner", "admin2"]) {
    const client = clients[name] as Client;
    const me = await client.must(200, "GET", "/v1/auth/me");
    same(`${name}'s role as told`, me.principal.role);
    check(
      `${stage}: ${name} may manage the workspace`,
      String(me.permissions.includes("workspace.manage")),
      "true",
    );
    const key = "turn_stall_after_sec";
    const config = "/v1/installation-config";
    const before = (await client.must(200, "GET", config))[key].value;
    await client.must(200, "PATCH", config, { [key]: before === 1900 ? 1901 : 1900 });
    const saved = (await client.must(200, "GET", config))[key].value;
    await client.must(200, "PATCH", config, { [key]: before });
    check(
      `${stage}: ${name} saves an installation setting`,
      String(saved),
      before === 1900 ? "1901" : "1900",
    );
    const budget = `/v1/agents/${state.agents.support}/budget-limit`;
    const { revision } = await client.must(200, "GET", budget);
    const put = await client.ask("PUT", budget, {
      cost_usd: 1000 + Math.floor(Math.random() * 1000),
      expected_revision: revision,
    });
    check(`${stage}: ${name} sets a budget`, `${put.status}`, "200");
  }
  for (const name of ["lead", "outsider"]) {
    const answer = await (clients[name] as Client).ask(
      "PATCH",
      "/v1/installation-config",
      { turn_stall_after_sec: 1902 },
    );
    check(`${stage}: ${name} saves an installation setting`, `${answer.status}`, "403");
  }
  const lead = clients.lead as Client;
  const team = `/v1/teams/${state.teams.support}`;
  const renamed = await lead.ask("PATCH", team, { name: `Support ${stage}` });
  same("the lead renames the team", `${renamed.status}`);
  const seen = await lead.must(200, "GET", team);
  const emails = seen.members.filter((one: { email?: string }) => one.email);
  console.log(`${stage}: emails the lead reads in the team: ${emails.length}`);
  same("emails the lead reads in the team", `${emails.length}`);
}

/** On the release: one conversation hidden, one booked to go, one asked for. */
async function hide() {
  const mate = (await signIn("mate")).client;
  const admin2 = (await signIn("admin2")).client;
  const made: Record<string, string> = {};
  for (const name of ["hidden", "booked", "asked"]) {
    await session(name, mate, "support", { scope: "workspace" });
    made[name] = state.sessions[name] ?? "";
    delete state.sessions[name];
  }
  state.hidden = made;
  save();
  const list = "/v1/workspace/hidden-conversations";
  for (const name of ["hidden", "booked"]) {
    const row = await admin2.must(201, "POST", list, {
      conversation: made[name],
      reason: "sensitive",
    });
    if (name === "hidden") continue;
    await admin2.must(204, "POST", `${list}/${row.id}/deletion`, {
      reason: "requested",
      session_count: row.conversation?.sessions.length ?? 0,
      current_password: state.people.admin2?.password,
    });
  }
  await mate.must(201, "POST", "/v1/conversation-hide-requests", {
    conversation_id: made.asked,
    reason: "sensitive",
  });
}

async function hidden() {
  const ids = state.hidden ?? {};
  const named = `CASE session_id::text ${Object.entries(ids)
    .map(([name, id]) => `WHEN '${id}' THEN '${name}'`)
    .join(" ")} ELSE 'other' END`;
  same(
    "hidden and booked conversations",
    sql(
      `SELECT string_agg(${named} || ' ' || state || ' hidden ' || hidden_at || ' by ' || coalesce(hidden_by_user_id::text, '-') || ' delete ' || coalesce(delete_after::text, '-') || ' ' || coalesce(delete_reason, '-'), '; ' ORDER BY hidden_at) FROM hidden_conversations h WHERE to_jsonb(h) ->> 'only_session_id' IS NULL`,
    ),
  );
  check(
    `${stage}: states`,
    sql(
      `SELECT string_agg(${named} || '=' || state, ',' ORDER BY hidden_at) FROM hidden_conversations h WHERE to_jsonb(h) ->> 'only_session_id' IS NULL`,
    ),
    "hidden=hidden,booked=delete_scheduled",
  );
  check(
    `${stage}: days from hiding to the booked deletion`,
    sql(
      "SELECT round(extract(epoch FROM delete_after - hidden_at) / 86400) FROM hidden_conversations h WHERE state = 'delete_scheduled' AND to_jsonb(h) ->> 'only_session_id' IS NULL",
    ),
    "7",
  );
  same(
    "the request that waits",
    sql(
      `SELECT string_agg(${named} || ' ' || state || ' ' || requested_at, '; ') FROM conversation_hide_requests`,
    ),
  );
  const mate = (await signIn("mate")).client;
  const admin2 = (await signIn("admin2")).client;
  for (const [name, id] of Object.entries(ids)) {
    const answers: number[] = [];
    for (const client of [mate, admin2, owner]) {
      answers.push((await client.ask("GET", `/v1/sessions/${id}`)).status);
    }
    same(
      `who reads the ${name} session (its person, two owners)`,
      answers.join("/"),
    );
    check(
      `${stage}: its person reads the ${name} session`,
      `${answers[0]}`,
      name === "asked" ? "200" : "404",
    );
  }
  const listed = await admin2.must(
    200,
    "GET",
    "/v1/workspace/hidden-conversations?limit=100",
  );
  same(
    "the owner's list of hidden ones",
    listed.items
      .filter((row: any) => Date.now() - Date.parse(row.hidden_at) < 86_400_000)
      .map((row: any) => `${row.state} ${row.hidden_at} ${row.delete_after}`)
      .sort()
      .join("; "),
  );
  const asked = await admin2.ask(
    "GET",
    "/v1/workspace/conversation-hide-requests",
  );
  check(
    `${stage}: the list of requests to hide`,
    asked.status === 200
      ? `200 with ${asked.body.items.length}`
      : `${asked.status}`,
    stage === "upgraded" || stage === "again" ? "404" : "200 with 1",
  );
}

if (command === "people") await people();
else if (command === "hide") await hide();
else if (command === "hidden") await hidden();
else if (command === "sessions") await sessions();
else if (command === "check") await verify();
else if (command === "later") await later();
else throw new Error(`no command ${command}`);
if (problems > 0) {
  console.log(`${problems} role checks did not hold`);
  process.exit(1);
}
