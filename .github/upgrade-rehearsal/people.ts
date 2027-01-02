// People, teams, roles and who sees what, on a release and the one after it.
//   seed | connect <label> | agents | leave <label> | shares <label>
//   roles <label> <phase> | state <label> <phase> | departed <label> <phase>
//   change <label> | tighten <label> | disable-leaver <label>
// phase: old (the release before), up (just upgraded), changed (after
// `change`), back (after going back), again (upgraded once more).
// Prints made-up nicknames, roles, status codes and counts; never a credential.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  as,
  call,
  check,
  keep,
  login,
  makeAgent,
  must,
  publish,
  quiet,
  read,
  root,
  setBudget,
} from "./data.ts";

const project = process.env.PROJECT ?? "werft-test-ops";
type Phase = "old" | "up" | "changed" | "back" | "again";
type Lists = Record<string, string[]>;
type Names = Record<string, string>;
type Person = { id: string; login: object };

const people = (): Record<string, Person> =>
  existsSync(`${root}/people.json`) ? read(`${root}/people.json`) : {};
const idOf = (name: string) => people()[name]?.id;
const teams = (): Names => read(`${root}/teams.json`);
const agents = (): Names => read(`${root}/agents.json`);
const HELD = "Unassigned agents";
const LEAVERS = ["gone", "lapsed", "leaver"];

async function sql(query: string): Promise<string[]> {
  const id = (
    await Bun.$`docker ps -q --filter label=com.docker.compose.project=${project} --filter label=com.docker.compose.service=postgres`.text()
  ).trim();
  const inner =
    'psql -v ON_ERROR_STOP=1 -X -q -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"';
  return (await Bun.$`docker exec ${id} sh -c ${inner} sh ${query}`.text())
    .split("\n")
    .filter(Boolean);
}

const madeUp = () => randomBytes(18).toString("base64url");

async function join(name: string, role: string) {
  const email = `${name}@example.com`;
  await login();
  const made = await must("POST", "/v1/invites", { email, role });
  const account = { email, password: madeUp() };
  const accepted = await must("POST", "/v1/invites/accept", {
    token: made.invite_token,
    password: account.password,
    display_name: name,
  });
  keep("people.json", {
    ...people(),
    [name]: { id: accepted.user_id, login: account },
  });
  await login();
}

async function seed() {
  await login();
  const me = await must("GET", "/v1/auth/me");
  keep("people.json", { owner: { id: me.user.id, login: {} } });
  check(
    "the first account is the primary owner",
    me.user.primary_owner ?? false,
    true,
  );
  await join("admin2", "owner");
  for (const name of [
    ...["lead", "mate", "solo", "pair", "unl", "unm", "xadm", "out"],
    ...LEAVERS,
  ])
    await join(name, "member");
  const made: Names = {};
  for (const [key, name, members] of [
    ["alpha", "alpha", ["lead", "mate", "gone"]],
    ["beta", "beta", ["solo", "pair"]],
    ["held", HELD, ["unl", "unm"]],
  ] as const) {
    const { team } = await must("POST", "/v1/teams", { name });
    made[key] = team.id;
    for (const member of members)
      await must("POST", `/v1/teams/${team.id}/members`, {
        user_id: idOf(member),
        role: member === "unm" ? "member" : "manager",
      });
  }
  keep("teams.json", made);
}

/** After `talks make`, which made the runner in team alpha. */
async function moreAgents() {
  await login();
  const team = teams();
  const all: Names = { runner: read(`${root}/talks.json`).agent };
  for (const [slug, managed] of [
    ["orphan", "held"],
    ["extra", "beta"],
  ] as const) {
    const made = await makeAgent(slug, team[managed] as string);
    all[slug] = made.agent.id;
    await setBudget(made.agent.id, 500);
    await publish(made);
  }
  keep("agents.json", all);
  for (const [agent, path, body] of [
    ["runner", "additional-teams", { team_id: team.beta }],
    ["orphan", "additional-teams", { team_id: team.beta }],
    ["orphan", "managers", { user_id: idOf("xadm") }],
    ["extra", "additional-teams", { team_id: team.held }],
    ["extra", "managers", { user_id: idOf("unm") }],
  ] as const)
    await must("POST", `/v1/agents/${all[agent]}/${path}`, body);
  await giveRole("a role for a team", "readers", {
    kind: "team",
    id: team.beta,
  });
  const keys: Names = {};
  for (const name of ["owner", "solo"]) {
    await as(name);
    const made = await must("POST", "/v1/api-keys", {
      kind: "personal",
      name: `${name} key`,
      scopes: ["sessions:read", "sessions:write"],
    });
    keys[name] = made.secret;
  }
  keep("keys.json", keys);
  await login();
  // An invite nobody took yet, for an owner of the workspace.
  await must("POST", "/v1/invites", {
    email: "later@example.com",
    role: "owner",
  });
}

/** A role that reads the audit log, given to a team or a person. */
async function giveRole(label: string, name: string, target: object) {
  await login();
  const now = await must("GET", "/v1/workspace/permissions");
  const role = {
    id: crypto.randomUUID(),
    name,
    permissions: [{ action: "audit_log.read", effect: "allow" }],
  };
  const put = await call("PUT", "/v1/workspace/permissions", {
    revision: now.revision,
    policy: {
      ...now.policy,
      roles: [...now.policy.roles, role],
      assignments: [
        ...now.policy.assignments,
        { target, roles: [role.id], permissions: [] },
      ],
    },
  });
  check(label, put.status, 200);
}

/** A connection of their own to the fake MCP server, for each who leaves later. */
async function connect(label: string) {
  await login();
  let server = "";
  // An address a container of the installation had lately is refused.
  for (let i = 0; i < 22 && server === ""; i++) {
    const made = await call("POST", "/v1/workspace/mcp-servers", {
      name: "fake-notes",
      url: "http://fake-mcp:4020/static/mcp",
      acknowledge_private: true,
      auth_kind: "bearer",
      token: `fms_${madeUp()}`,
    });
    if (made.status < 300) server = made.json.id;
    else await Bun.sleep(20_000);
  }
  check(`${label}: the MCP server is registered`, server !== "", true);
  for (const name of LEAVERS) {
    await as(name);
    const put = await call(
      "PUT",
      `/v1/linked-accounts/mcp-servers/${server}/token`,
      { token: `fms_${madeUp()}` },
    );
    check(`${label}: ${name}'s own connection`, put.status, 200);
  }
  await login();
}

async function disable(label: string, name: string) {
  await login();
  const off = await call("POST", `/v1/members/${idOf(name)}/disable`, {
    reason: "rehearsal",
  });
  check(`${label}: ${name} is disabled`, off.status, 200);
}

/** One disabled with the button; one whose row says so and whose things stayed. */
async function leave(label: string) {
  await disable(label, "gone");
  await sql(
    `UPDATE memberships SET disabled_at = now() WHERE user_id = '${idOf("lapsed")}'`,
  );
}

/** What is there of those who left. */
async function departed(label: string, phase: Phase) {
  const connections = async (name: string) =>
    (
      await sql(
        `SELECT count(*) FROM workspace_mcp_connections WHERE subject = 'user:${idOf(name)}'`,
      )
    )[0] ?? "";
  // From v0.9.0 on a release cleans up by itself.
  const cleans = process.env.FROM !== "v0.8.0";
  if (cleans || phase !== "old") {
    const end = Date.now() + 900_000;
    while ((await connections("lapsed")) !== "0" && Date.now() < end)
      await Bun.sleep(10_000);
  }
  check(
    `${label}: lapsed's own connection`,
    await connections("lapsed"),
    phase === "old" && !cleans ? "1" : "0",
  );
  check(
    `${label}: leaver's own connection`,
    await connections("leaver"),
    after(phase) ? "0" : "1",
  );
  for (const name of LEAVERS) {
    const files = await sql(`SELECT count(*) FROM memory_documents d
      JOIN memory_folders f ON f.id = d.folder_id
      JOIN memory_revisions r ON r.document_id = d.id AND r.revision = d.current_revision
      WHERE f.kind = 'person' AND f.user_id = '${idOf(name)}'
        AND d.state = 'active' AND r.body LIKE '%fact: of-${name}%'`);
    check(`${label}: ${name}'s personal memory files`, files, ["1"]);
    const receipts =
      await sql(`SELECT operation || ' ' || count(*) FROM receipts
      WHERE target_ref->>'user_id' = '${idOf(name)}' AND operation LIKE '%disable%' GROUP BY operation ORDER BY 1`);
    console.log(
      `SEEN ${label}: ${name}: own connections ${await connections(name)}, receipts ${receipts.join(", ") || "none"}`,
    );
  }
}

/** Shares that a session's start cannot give. */
async function shares(label: string) {
  const { talks } = read(`${root}/talks.json`);
  for (const [name, by, body] of [
    ["named", "mate", { scope: "people", user_ids: [idOf("out")] }],
    ["namedorph", "unm", { scope: "people", user_ids: [idOf("out")] }],
    ["pick", "mate", { scope: "team", team_ids: [teams().held] }],
  ] as const) {
    await as(by);
    const put = await call(
      "POST",
      `/v1/sessions/${talks[name].id}/share`,
      body,
    );
    check(`${label}: ${name} shared`, put.status, 200);
  }
}

/** A session shared with the team, taken back to its starter. */
async function tighten(label: string) {
  await as("mate");
  const { talks } = read(`${root}/talks.json`);
  const put = await call("POST", `/v1/sessions/${talks.tight.id}/share`, {
    scope: "private",
  });
  check(`${label}: tight taken back to its starter`, put.status, 200);
}

// ---- what should be ----

const OWNERS = ["owner", "admin2"];
/** Phases in which newbie is there, mate is a plain member and leaver is disabled. */
const after = (phase: Phase) => ["changed", "back", "again"].includes(phase);
const everyone = (phase: Phase) => [
  ...OWNERS,
  ...["lead", "mate", "solo", "pair", "unl", "unm", "xadm", "out"],
  after(phase) ? "newbie" : "leaver",
];

const teamRoles = (phase: Phase): Record<string, Names> => ({
  alpha: {
    gone: "manager",
    lead: "manager",
    mate: after(phase) ? "member" : "manager",
    ...(after(phase) ? { newbie: "member" } : {}),
  },
  beta: { pair: "manager", solo: "manager" },
  [HELD]: { unl: "manager", unm: "member" },
});

// Whoever makes an agent is named on it.
const NAMED: Lists = {
  extra: ["owner", "unm"],
  orphan: ["owner", "xadm"],
  runner: ["owner"],
};
const IN_CHARGE: Names = { runner: "alpha", orphan: HELD, extra: "beta" };

const tidy = (names: string[]) =>
  [...new Set(names)].filter((name) => name !== "gone").sort();

/** Who manages each agent, the workspace's owners aside. */
function managers(phase: Phase): Lists {
  const roles = teamRoles(phase);
  const of = (team: string) =>
    Object.entries(roles[team] ?? {})
      .filter(([, role]) => role === "manager")
      .map(([name]) => name);
  return {
    runner: tidy([...of("alpha"), ...of("beta")]),
    orphan: tidy([...of(HELD), ...of("beta"), "xadm"]),
    extra: tidy([...of("beta"), ...of(HELD), "unm"]),
  };
}

function seers(phase: Phase): Lists {
  const roles = teamRoles(phase);
  const inTeam = (team: string) => Object.keys(roles[team] ?? {});
  const runner = [...OWNERS, ...inTeam("alpha"), ...inTeam("beta")];
  const orphan = [...OWNERS, ...inTeam(HELD), ...inTeam("beta"), "xadm"];
  const list: Lists = {
    done: runner,
    teamrun: [...runner, "mate"],
    teamorph: [...orphan, "unm"],
    outorph: [...orphan, "out"],
    named: ["mate", "out"],
    namedorph: ["unm", "out"],
    pick: ["mate", ...inTeam(HELD)],
    priv: ["lead"],
    privorph: ["out"],
    taken: ["mate"],
    // Made on the target, and made on the release before after going back.
    newrun: runner,
    neworph: [...orphan, "out"],
    tight: ["mate"],
    oldorph: [...orphan, "out"],
  };
  return Object.fromEntries(
    Object.entries(list).map(([name, names]) => [name, tidy(names)]),
  );
}

// ---- what is there ----

const sorted = (o: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

async function rolesInDatabase(label: string, phase: Phase) {
  const names = new Map(
    Object.entries(people()).map(([name, { id }]) => [id, name]),
  );
  const nameOf = (id: string) => names.get(id) ?? "someone";
  const teamNames = new Map([
    [teams().alpha, "alpha"],
    [teams().beta, "beta"],
    [teams().held, HELD],
  ]);
  const agentNames = new Map(
    Object.entries(agents()).map(([name, id]) => [id, name]),
  );
  const workspace: Names = {};
  for (const row of await sql(
    "SELECT user_id || ' ' || role FROM memberships",
  )) {
    const [id, role] = row.split(" ") as [string, string];
    workspace[nameOf(id)] = role;
  }
  const wantedRoles: Names = {};
  for (const name of [...everyone(phase), ...LEAVERS])
    wantedRoles[name] = OWNERS.includes(name) ? "owner" : "member";
  check(`${label}: workspace roles`, sorted(workspace), sorted(wantedRoles));
  const seen: Record<string, Names> = {};
  for (const row of await sql(
    "SELECT team_id || ' ' || user_id || ' ' || role FROM member_team_members WHERE removed_at IS NULL",
  )) {
    const [team, user, role] = row.split(" ") as [string, string, string];
    const name = teamNames.get(team);
    if (name === undefined) continue;
    seen[name] = { ...seen[name], [nameOf(user)]: role };
  }
  for (const [team, wanted] of Object.entries(teamRoles(phase)))
    check(`${label}: team ${team}`, sorted(seen[team] ?? {}), sorted(wanted));
  const direct: Lists = {};
  for (const row of await sql(
    "SELECT agent_id || ' ' || user_id FROM agent_admins ORDER BY 1",
  )) {
    const [agent, user] = row.split(" ") as [string, string];
    const name = agentNames.get(agent);
    if (name === undefined) continue;
    direct[name] = [...(direct[name] ?? []), nameOf(user)].sort();
  }
  check(`${label}: people named on an agent`, sorted(direct), NAMED);
  const primary = await sql(
    "SELECT coalesce(primary_owner_user_id::text, 'none') FROM workspaces",
  );
  check(`${label}: primary owner`, primary.map(nameOf), ["owner"]);
  check(
    `${label}: pending invite's role`,
    await sql("SELECT role FROM invites WHERE email = 'later@example.com'"),
    ["owner"],
  );
}

const aStranger = (name: string) => ({
  email: `${name}-${randomBytes(4).toString("hex")}@example.com`,
  role: "member",
});

/** To the name it has: judged as any rename, and nothing is written. */
async function rename() {
  const { workspace } = (await quiet("GET", "/v1/auth/me")).json;
  return quiet("PATCH", `/v1/workspaces/${workspace?.id}`, {
    name: workspace?.name,
    expected_name: workspace?.name,
  });
}

async function state(label: string, phase: Phase) {
  await rolesInDatabase(label, phase);
  const who = everyone(phase);
  const shutOut: string[] = [];
  for (const name of who) {
    const status = await as(name, true);
    if (status !== 200) shutOut.push(`${name} ${status}`);
  }
  check(`${label}: people who cannot log in`, shutOut, []);
  for (const name of LEAVERS.filter((n) => !who.includes(n)))
    check(
      `${label}: the disabled ${name}'s login is refused`,
      [401, 403].includes(await as(name, true)),
      true,
    );

  const ids = agents();
  const manage = managers(phase);
  const assigned: Lists = {};
  const edits: Lists = {};
  const odd: string[] = [];
  const add = (to: Lists, key: string, name: string) => {
    to[key] = [...(to[key] ?? []), name].sort();
  };
  for (const name of who) {
    await as(name);
    const got = await quiet("GET", "/v1/assigned-agents");
    if (got.status !== 200) odd.push(`${name} list ${got.status}`);
    for (const [agent, id] of Object.entries(ids)) {
      if (got.json.items?.some((a: { id: string }) => a.id === id))
        add(assigned, agent, name);
      const put = await quiet("PATCH", `/v1/agents/${id}`, {
        description: `by ${name}`,
      });
      if (put.status < 300) add(edits, agent, name);
      else if (![403, 404].includes(put.status))
        odd.push(`${name} ${agent} ${put.status}`);
    }
  }
  check(`${label}: unexpected answers`, odd, []);
  for (const agent of Object.keys(ids)) {
    const held = manage[agent] ?? [];
    const inCharge = Object.keys(
      teamRoles(phase)[IN_CHARGE[agent] ?? ""] ?? {},
    );
    // The list also has what one's team is in charge of.
    check(
      `${label}: ${agent} is assigned to (owners aside)`,
      (assigned[agent] ?? []).filter((n) => !OWNERS.includes(n)),
      tidy([...held, ...inCharge]),
    );
    check(
      `${label}: ${agent} is edited by`,
      edits[agent] ?? [],
      tidy([...OWNERS, ...held]),
    );
  }

  // Managing the workspace.
  const workspace = (await sql("SELECT id FROM workspaces"))[0];
  const does: Lists = {};
  for (const name of who) {
    await as(name);
    const invite = await quiet("POST", "/v1/invites", aStranger(name));
    if (invite.status === 201) add(does, "invite", name);
    const saved = await quiet(
      "POST",
      `/v1/workspaces/${workspace}/audit-retention`,
      { audit_retention_days: 123 },
    );
    if (saved.status < 300) add(does, "retention", name);
    if ((await rename()).status < 300) add(does, "save", name);
    const log = await quiet("GET", "/v1/audit/events?limit=1");
    if (log.status === 200) add(does, "log", name);
  }
  check(`${label}: who invites people`, does.invite ?? [], tidy(OWNERS));
  check(
    `${label}: who saves a workspace setting`,
    does.save ?? [],
    tidy(OWNERS),
  );
  check(
    `${label}: who saves what is the primary owner's`,
    does.retention ?? [],
    ["owner"],
  );
  check(
    `${label}: who reads the audit log (given to team beta${after(phase) ? " and to out" : ""})`,
    does.log ?? [],
    tidy([...OWNERS, "solo", "pair", ...(after(phase) ? ["out"] : [])]),
  );

  // Who sees each session.
  const talks = read(`${root}/talks.json`).talks as Record<
    string,
    { id: string }
  >;
  const wanted = seers(phase);
  const matrix: Lists = {};
  const other: string[] = [];
  for (const name of who) {
    await as(name);
    for (const session of Object.keys(wanted)) {
      const id = talks[session]?.id;
      if (id === undefined) continue;
      const got = await quiet("GET", `/v1/sessions/${id}`);
      if (got.status === 200) add(matrix, session, name);
      else if (got.status !== 404)
        other.push(`${name} ${session} ${got.status}`);
    }
  }
  check(`${label}: session reads that are neither 200 nor 404`, other, []);
  for (const session of Object.keys(wanted))
    if (talks[session] !== undefined)
      check(
        `${label}: ${session} is seen by`,
        matrix[session] ?? [],
        wanted[session],
      );
  const earlier = { up: "old", changed: "", back: "changed", again: "back" }[
    phase as string
  ];
  if (earlier && existsSync(`${root}/matrix-${earlier}.json`)) {
    const was: Lists = read(`${root}/matrix-${earlier}.json`);
    check(
      `${label}: sessions newly open to someone`,
      Object.keys(was).flatMap((s) =>
        (matrix[s] ?? [])
          .filter((n) => !was[s]?.includes(n))
          .map((n) => `${s} to ${n}`),
      ),
      [],
    );
  }
  keep(`matrix-${phase}.json`, matrix);

  for (const [name, key] of Object.entries(
    read(`${root}/keys.json`) as Names,
  )) {
    const get = async (session: string) => {
      const path = `/v1/sessions/${talks[session]?.id}`;
      return (await quiet("GET", path, undefined, key)).status;
    };
    check(
      `${label}: ${name}'s API key reads (a team's session, a private one)`,
      [await get("teamrun"), await get("priv")],
      [200, 404],
    );
  }
  await login();
}

/** What people do on the target after the upgrade. */
async function change(label: string) {
  const team = teams();
  await join("newbie", "member");
  await as("lead");
  const added = await call("POST", `/v1/teams/${team.alpha}/members`, {
    user_id: idOf("newbie"),
  });
  check(`${label}: a team manager adds a person`, added.status, 200);
  await as("solo");
  const refused = await call("POST", `/v1/teams/${team.beta}/members`, {
    user_id: idOf("out"),
  });
  check(
    `${label}: a manager of a team that was given a role adds nobody`,
    [refused.status, refused.json?.error?.details?.reason_code],
    [403, "team_has_assignment"],
  );
  await login();
  const lowered = await call(
    "PATCH",
    `/v1/teams/${team.alpha}/members/${idOf("mate")}`,
    { role: "member" },
  );
  check(`${label}: a manager made a member`, lowered.status, 200);
  await giveRole(
    `${label}: a role made and given to a person`,
    "made on the target",
    { kind: "user", id: idOf("out") },
  );
  await disable(label, "leaver");
}

const [verb, label = "", phase] = process.argv.slice(2);
if (verb === "seed") await seed();
else if (verb === "connect") await connect(label);
else if (verb === "agents") await moreAgents();
else if (verb === "leave") await leave(label);
else if (verb === "shares") await shares(label);
else if (verb === "tighten") await tighten(label);
else if (verb === "roles") await rolesInDatabase(label, phase as Phase);
else if (verb === "state") await state(label, phase as Phase);
else if (verb === "departed") await departed(label, phase as Phase);
else if (verb === "change") await change(label);
else throw new Error("unknown verb");
