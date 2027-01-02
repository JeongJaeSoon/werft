// A hidden conversation, one whose deletion is booked and a request that waits.
//   make <label> | verify <label> <old|new> | settings <label> <n>
// Prints states, status codes and counts; never a row or a credential.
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

const HIDDEN = "/v1/workspace/hidden-conversations";
const idsOf = (held: Held["rows"]) =>
  Object.values(held)
    .map((row) => `'${row.id}'`)
    .join(",");
// Only what was there before: a release adds columns, and rows of sessions alone.
const ROWS = (
  held: Held["rows"],
) => `SELECT md5(string_agg(concat_ws('|', id, state, hidden_at, delete_after, delete_reason, delete_by_user_id,
  deletion_released_at, deleted_at), ',' ORDER BY id)) FROM hidden_conversations WHERE id IN (${idsOf(held)})`;
const SESSIONS = (held: Held["rows"]) =>
  `SELECT md5(string_agg(concat_ws('|', session_id, hidden_id, relation), ',' ORDER BY session_id, hidden_id)) FROM hidden_sessions WHERE hidden_id IN (${idsOf(held)})`;
type Held = {
  hid: string;
  dele: string;
  rows: Record<string, { id: string; after: string | null }>;
  md5: string[];
};

async function make(label: string) {
  const talks = read(`${root}/talks.json`);
  await login();
  const rows: Held["rows"] = {};
  const ids: Record<string, string> = {};
  for (const name of ["hid", "dele"]) {
    const id = talks.talks[name].id;
    ids[name] = id;
    const made =
      name === "hid"
        ? await call("POST", HIDDEN, { conversation: id })
        : await call("POST", "/v1/workspace/conversation-deletions", {
            conversation: id,
            reason: "personal_data",
          });
    check(
      `${label}: ${name} [status, state]`,
      [made.status, made.json.state],
      [201, name === "hid" ? "hidden" : "delete_scheduled"],
    );
    rows[name] = { id: made.json.id, after: made.json.delete_after ?? null };
    delete talks.talks[name];
  }
  keep("talks.json", talks);
  keep("hidden.json", {
    ...(ids as { hid: string; dele: string }),
    rows,
    md5: [await sql(ROWS(rows)), await sql(SESSIONS(rows))],
  } satisfies Held);
}

async function verify(label: string) {
  const held = read(`${root}/hidden.json`) as Held;
  check(
    `${label}: rows of hidden conversations and sessions are as they were`,
    [await sql(ROWS(held.rows)), await sql(SESSIONS(held.rows))],
    held.md5,
  );
  await login();
  for (const [name, state] of [
    ["hid", "hidden"],
    ["dele", "delete_scheduled"],
  ] as const) {
    const now = await call("GET", `${HIDDEN}/${held.rows[name]?.id}`);
    check(
      `${label}: ${name} [state, delete_after as booked, let go]`,
      [
        now.json.state,
        (now.json.delete_after ?? null) === held.rows[name]?.after,
        now.json.deletion_released_at ?? null,
      ],
      [state, true, null],
    );
  }
  for (const who of ["owner", "admin2", "mate", "lead"]) {
    await as(who);
    const opened = [];
    for (const id of [held.hid, held.dele])
      opened.push((await quiet("GET", `/v1/sessions/${id}`)).status);
    const list = await quiet("GET", "/v1/sessions?limit=100");
    const shown = JSON.stringify(list.json);
    check(
      `${label}: ${who} and the hidden ones [opened, opened, list, in the list]`,
      [...opened, list.status, shown.includes(held.hid) || shown.includes(held.dele)],
      [404, 404, 200, false],
    );
  }
}

/** Saves that write the tables which lost columns. */
async function settings(label: string, n: number) {
  await login();
  const days = await call("PATCH", "/v1/credential-lifetimes", {
    web_session_max_days: 80 + n,
    personal_key_max_days: 300 + n,
  });
  check(
    `${label}: how long sign-ins and keys live is saved`,
    [days.status, days.json.lifetimes?.web_session_max_days],
    [200, 80 + n],
  );
  const { team } = read(`${root}/seed.json`);
  let made = "no error";
  try {
    await publish(await makeAgent(`released-${n}`, team));
  } catch (error) {
    made = String((error as Error).message);
  }
  check(`${label}: an agent is made and published`, made, "no error");
}

const [verb, label = "", arg = ""] = process.argv.slice(2);
if (verb === "make") await make(label);
else if (verb === "verify") await verify(label);
else if (verb === "settings") await settings(label, Number(arg));
else throw new Error("make | verify | settings");
