// What this release moves or adds, looked at through the API on both releases.
//   config <label> save|up|back|again | unused <label> make|old|new
//   packages <label> make|gone | pushes <label> make|up
//   views <label> make|back|again | called <label>
//   shared <label> make|unlink | retention <label> <days>
//   stop <label> | reenable <label> | shut <label> <name>
// Prints states, status codes and counts; never a row or a credential.
import { randomBytes } from "node:crypto";
import {
  as,
  call,
  check,
  keep,
  login,
  makeAgent,
  makeTeam,
  must,
  quiet,
  read,
  root,
} from "./data.ts";

const project = process.env.PROJECT ?? "werft-test-ops";
async function sql(query: string): Promise<string> {
  const id = (
    await Bun.$`docker ps -q --filter label=com.docker.compose.project=${project} --filter label=com.docker.compose.service=postgres`.text()
  ).trim();
  const inner =
    'psql -v ON_ERROR_STOP=1 -X -q -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"';
  return (await Bun.$`docker exec ${id} sh -c ${inner} sh ${query}`.text()).trim();
}
const people = () => read(`${root}/people.json`) as Record<string, { id: string }>;
const talksFile = () => read(`${root}/talks.json`);
const workspaceId = () => sql("SELECT id FROM workspaces LIMIT 1");
const [verb, label = "", how = "", extra = ""] = process.argv.slice(2);

const CONFIG = "/v1/installation-config";
async function config() {
  await login();
  if (how === "save") {
    const put = await call("PATCH", CONFIG, {
      queue_slot_hold_sec: 240,
      workspace_gc_min_age_sec: 7200,
      task_proposals_closed_per_pass: 70,
      session_archive_after_days: 200,
      session_archive_dry_run: false,
    });
    check(`${label}: settings saved`, put.status, 200);
    return;
  }
  const { status, json } = await call("GET", CONFIG);
  check(`${label}: settings read`, status, 200);
  if (how === "back") {
    check(
      `${label}: the nine as saved, archiving at its start`,
      [
        json.queue_slot_hold_sec?.value,
        json.workspace_gc_min_age_sec?.value,
        json.session_archive_after_days?.value,
        json.session_archive_dry_run?.value,
      ],
      [240, 7200, 180, true],
    );
    const put = await call("PATCH", CONFIG, { pending_request_ttl_sec: 1700 });
    check(`${label}: a setting is saved`, put.status, 200);
    return;
  }
  check(`${label}: archiving`, json.session_archiving?.value, {
    mode: "move",
    after_days: 200,
  });
  check(
    `${label}: retired settings still shown`,
    ["queue_slot_hold_sec", "session_archive_after_days", "task_proposals_closed_per_pass"].filter(
      (key) => key in json,
    ),
    [],
  );
  const put = await call("PATCH", CONFIG, { pending_request_ttl_sec: 1750 });
  check(`${label}: a setting is saved`, put.status, 200);
}

/** One the cleanup hid, one that was only told of it. */
async function unused() {
  const file = `${root}/unused.json`;
  if (how === "make") {
    const talks = talksFile();
    const hid = talks.talks.unused.id;
    const told = talks.talks.told.id;
    delete talks.talks.unused;
    delete talks.talks.told;
    keep("talks.json", talks);
    for (const [id, state] of [
      [hid, "deleted"],
      [told, "notified"],
    ])
      await sql(`INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id, period_days, last_used_at,
          notified_at, slack_notice, notice_settled_at, delete_after, deleted_at, purge_after)
        SELECT id, workspace_id, '${state}', gen_random_uuid(), 90, now() - interval '100 days',
          now() - interval '7 days', 'no_thread', now() - interval '7 days', now() + interval '20 days',
          ${state === "deleted" ? "now() - interval '1 day', now() + interval '29 days'" : "NULL, NULL"}
        FROM sessions WHERE id = '${id}'`);
    keep("unused.json", {
      hid,
      told,
      until: await sql(`SELECT purge_after FROM session_cleanups WHERE session_id = '${hid}'`),
    });
    return;
  }
  const held = read(file);
  await login();
  check(
    `${label}: [the hidden unused session, the one told of it] open`,
    [
      (await quiet("GET", `/v1/sessions/${held.hid}`)).status,
      (await quiet("GET", `/v1/sessions/${held.told}`)).status,
    ],
    [404, 200],
  );
  check(
    `${label}: its day is as it was`,
    await sql(`SELECT state || ' ' || purge_after FROM session_cleanups WHERE session_id = '${held.hid}'`),
    `deleted ${held.until}`,
  );
  if (how !== "new") return;
  const list = await call("GET", "/v1/workspace/hidden-conversations?limit=100");
  const own = (list.json.items ?? []).filter((item: unknown) =>
    JSON.stringify(item).includes(held.hid),
  );
  check(
    `${label}: in the list of hidden conversations [times, state, unused, same day]`,
    [
      own.length,
      own[0]?.state,
      own[0]?.unused,
      Math.abs(Date.parse(own[0]?.delete_after) - Date.parse(held.until.replace(" ", "T").replace(/\+00$/, "Z"))) < 1000,
    ],
    [1, "delete_scheduled", true, true],
  );
  const counted = await call("GET", "/v1/workspace/unused-sessions?after_days=90");
  check(`${label}: unused sessions booked`, [counted.status, counted.json.booked], [200, 1]);
  check(
    `${label}: rows of sessions alone [all, for the one only told]`,
    await sql(`SELECT count(*) || ' ' || count(*) FILTER (WHERE only_session_id = '${held.told}') FROM hidden_conversations WHERE only_session_id IS NOT NULL`),
    "1 0",
  );
}

async function packages() {
  const count = () =>
    sql("SELECT count(*) FROM secret_values WHERE purpose = 'github_packages_token'");
  const workspace = await workspaceId();
  if (how === "make") {
    const hex = (n: number) => randomBytes(n).toString("hex");
    await sql(`INSERT INTO secret_values (id, workspace_id, owner_ref, purpose, secret_version, key_version, nonce, ciphertext, last4)
      VALUES (gen_random_uuid(), '${workspace}', 'rehearsal-packages', 'github_packages_token', 1, 1, '\\x${hex(12)}', '\\x${hex(48)}', 'zzzz')`);
    await sql(`INSERT INTO github_packages_settings (workspace_id, allowlist, token_login)
      VALUES ('${workspace}', '[]', 'someone')`);
    check(`${label}: a token is kept`, await count(), "1");
    return;
  }
  check(
    `${label}: [tokens, rows of their settings]`,
    [await count(), await sql("SELECT count(*) FROM github_packages_settings")],
    ["0", "1"],
  );
}

/** Two asks of an old release, left without a receipt. */
async function pushes() {
  if (how === "make") {
    const { id } = talksFile().talks.done;
    const intent = crypto.randomUUID();
    const request = crypto.randomUUID();
    await sql(`INSERT INTO push_intents (id, owner_id, session_id, turn_id, attempt_id, repository_id, target_branch, actor)
      SELECT '${intent}', s.owner_id, s.id, t.id, 'old', 'sample-app', 'agent/' || s.id, '{}'::jsonb
      FROM sessions s JOIN turns t ON t.session_id = s.id AND t.sequence = 1 WHERE s.id = '${id}'`);
    await sql(`INSERT INTO push_requests (id, owner_id, session_id, repository_id, checkpoint_revision, git_commit, target_branch, requested_by, request_receipt_id)
      SELECT '${request}', s.owner_id, s.id, 'sample-app', 1, repeat('a', 40), 'agent/' || s.id, '{}'::jsonb, (SELECT id FROM receipts LIMIT 1)
      FROM sessions s WHERE s.id = '${id}'`);
    keep("pushes.json", { intent, request });
    return;
  }
  const { intent, request } = read(`${root}/pushes.json`);
  check(
    `${label}: receipts of the two old pushes`,
    await sql(`SELECT string_agg(operation || ' ' || status || ' ' || (result->>'refusal'), ', ' ORDER BY operation) FROM receipts WHERE id IN ('${intent}', '${request}')`),
    "request_push failed server_updated, resolve_push failed push_approval_removed",
  );
}

/** Shared to look at only, on the target. */
async function views() {
  const solo = people().solo?.id;
  const say = async (id: string) => {
    await as("solo");
    const sent = await call("POST", `/v1/sessions/${id}/messages`, {
      message: "Write one more line about the harbour.",
    });
    return [sent.status < 300, sent.json?.error?.details?.reason_code ?? null];
  };
  if (how === "make") {
    const made: Record<string, string> = {};
    for (const name of ["viewa", "viewb"]) {
      await as("mate");
      const { session_id: id } = await must("POST", "/v1/sessions", {
        agent_id: talksFile().agent,
        message: "Write one line about the harbour.",
        share_scope: "workspace",
      });
      for (let i = 0; i < 100; i++) {
        const now = (await quiet("GET", `/v1/sessions/${id}`)).json;
        if (now.checkpoint_revision !== null && now.durability?.last_checkpointed_turn_id) break;
        await Bun.sleep(3000);
      }
      await must("POST", `/v1/sessions/${id}/share`, { scope: "people", user_ids: [solo] });
      check(`${label}: solo writes in ${name} while it is shared to go on`, await say(id), [true, null]);
      await as("mate");
      const put = await call("POST", `/v1/sessions/${id}/share`, {
        scope: "people",
        user_ids: [solo],
        view_only_user_ids: [solo],
      });
      check(`${label}: ${name} shared to look at`, put.status, 200);
      made[name] = id;
      await as("solo");
      check(`${label}: solo opens ${name}`, (await quiet("GET", `/v1/sessions/${id}`)).status, 200);
      check(`${label}: solo writes in ${name}`, await say(id), [false, "share_view_only"]);
    }
    keep("views.json", made);
    return;
  }
  const made = read(`${root}/views.json`);
  if (how === "back") {
    // The guide: that release does not know the column.
    check(`${label}: solo writes in viewa`, await say(made.viewa), [true, null]);
    await as("mate");
    const put = await call("POST", `/v1/sessions/${made.viewb}/share`, {
      scope: "people",
      user_ids: [solo, people().out?.id],
    });
    check(`${label}: viewb shared again`, put.status, 200);
    return;
  }
  check(`${label}: solo writes in viewa, as chosen before`, await say(made.viewa), [false, "share_view_only"]);
  check(`${label}: viewb's people who only look`, await sql(`SELECT count(*) FROM session_share_targets WHERE session_id = '${made.viewb}' AND view_only`), "0");
}

/** The running turn of `talks running`, as if GitHub had called for it. */
async function called() {
  const { id, turn } = read(`${root}/running.json`);
  await sql(`UPDATE turns SET requester_auth = coalesce(requester_auth, '{}'::jsonb) || jsonb_build_object('root',
      coalesce(requester_auth -> 'root', '{}'::jsonb) || jsonb_build_object('mention_id', gen_random_uuid()))
    WHERE session_id = '${id}' AND sequence = ${Number(turn)}`);
}

async function shared() {
  if (how === "make") {
    await login();
    const team = await makeTeam("twins");
    const workspace = await workspaceId();
    const made: string[][] = [];
    for (const slug of ["twina", "twinb"]) {
      const agent = (await makeAgent(slug, team)).agent.id;
      const install = crypto.randomUUID();
      const identity = crypto.randomUUID();
      await sql(`INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
        VALUES ('${install}', '${workspace}', 'A${slug.toUpperCase()}', 'TREHEARSAL')`);
      await sql(`INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
        VALUES ('${identity}', '${workspace}', '${agent}', 'slack_bot', '${install}', 'U${slug.toUpperCase()}', 'rehearsal-shared-bot')`);
      made.push([agent, identity]);
    }
    keep("shared.json", made);
    return;
  }
  await login();
  const [agent, identity] = read(`${root}/shared.json`)[1];
  const gone = await call("DELETE", `/v1/agents/${agent}/identities/${identity}`);
  check(`${label}: unlinked as the guide says`, gone.status < 300, true);
}

async function workspaceCall(path: string, body: object) {
  await login();
  return call("POST", `/v1/workspaces/${await workspaceId()}/${path}`, body);
}

if (verb === "config") await config();
else if (verb === "unused") await unused();
else if (verb === "packages") await packages();
else if (verb === "pushes") await pushes();
else if (verb === "views") await views();
else if (verb === "called") await called();
else if (verb === "shared") await shared();
else if (verb === "retention")
  check(
    `${label}: how long outputs are kept`,
    (await workspaceCall("output-retention", { output_retention_days: Number(how) })).status,
    200,
  );
else if (verb === "stop") {
  const done = await workspaceCall("emergency-stop", { reason: "rehearsal" });
  check(`${label}: every agent is stopped`, done.status, 200);
  console.log(`SEEN ${label}: stopped ${JSON.stringify(done.json.stopped)}`);
} else if (verb === "reenable")
  check(`${label}: the stop is lifted`, (await workspaceCall("reenable", { reason: "rehearsal" })).status, 200);
else if (verb === "shut") {
  // A message, and a resume, while the stop holds.
  await login();
  const id = talksFile().talks[how].id;
  const now = (await quiet("GET", `/v1/sessions/${id}`)).json;
  const sent = await call("POST", `/v1/sessions/${id}/messages`, { message: "Go on." });
  const resumed = await call("POST", `/v1/sessions/${id}/resume`, { expected_revision: now.revision });
  check(
    `${label}: ${how} [message, resume] taken`,
    [sent.status < 300, resumed.status < 300],
    [false, false],
  );
} else throw new Error(`unknown verb ${verb} ${extra}`);
