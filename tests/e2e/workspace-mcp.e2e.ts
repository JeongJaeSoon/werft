import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { docker, serviceContainer } from "../conformance/docker.ts";
import {
  Api,
  type ApiResponse,
  bash,
  deleteAtEnd,
  deleteMadeAgents,
  E2E_BUDGET_USD,
  type ErrorBody,
  e2eEnv,
  e2eOwnerCookie,
  poll,
  question,
  REPOSITORY_ID,
  type SseEvent,
  type Step,
  scripted,
} from "./client.ts";
import { settle } from "./settle.ts";

/**
 * A workspace owner registers the stack's fake MCP server
 * (packages/testkit/src/fake-mcp.ts) twice: `/oauth/mcp` signed in to with
 * OAuth (discovery, DCR, PKCE; the suite plays the browser on the fake's
 * control port) and `/static/mcp` with a static token. An agent with both
 * turned on calls them through the egress proxy, and the remote side sees
 * the owner's account. Then the owner disconnects, and the running
 * session's next call is refused with a receipt.
 *
 * What the fake issued carries a prefix (`fmo_` access, `fmr_` refresh,
 * `fmc_` code, `fms_` the static token), so the worker, every container's
 * log, the API's answers and a dump of the database are shown to hold none
 * without the suite ever reading one.
 */
const env = e2eEnv();
const fakeMcpUrl = process.env.E2E_FAKE_MCP_URL ?? "";
const installation = process.env.EXECUTION_INSTALLATION_ID ?? "";
const project = process.env.E2E_COMPOSE_PROJECT ?? "";
if (!fakeMcpUrl || !installation || !project) {
  throw new Error(
    "E2E_FAKE_MCP_URL, EXECUTION_INSTALLATION_ID and E2E_COMPOSE_PROJECT are unset: run tests/e2e/run.sh",
  );
}
const TIMEOUT = 600_000;
const ISSUED = /fm[ocrs]_[A-Za-z0-9_-]{16,}/g;
const MCP = "http://fake-mcp:4020";
// tests/e2e/compose.yml sets the API's CONSOLE_ORIGIN to this.
const CONSOLE = "http://127.0.0.1:3000";
const REFUSED = /mcp_account_unavailable.*"id\\*":\\*"e_([0-9a-f]{8})/;
// Names are the workspace's own: a suite run again on a kept stack
// (E2E_UP_ONLY) registers its servers and agent beside the last run's.
const tag = randomBytes(3).toString("hex");
const PROBE = `wsmcp${tag}`;
const TRACKER = `tracker${tag}`;
const WIKI = `wiki${tag}`;
const WHOAMI: Step = { tool: `mcp__${TRACKER}__whoami`, input: {} };
// call_mcp receipt lines (callReceipts). The first connection is
// generation 1; the disconnect makes it 2, which the refusal names.
const ACCEPTED = `accepted ${TRACKER} whoami 1 -`;
const REFUSED_AFTER_CUT = `failed ${TRACKER} whoami 2 credential_unavailable`;

const card = {
  role: "workspace MCP probe",
  instructions: "Call the workspace's MCP servers.",
  language: "en",
  model: "claude-sonnet-5",
  // No catalog server: the workspace's servers are turned on per agent.
  capabilities: { mcp: null },
  rules: [],
};

type Person = { user_id: string; display_name: string };
type Server = {
  id: string;
  name: string;
  auth_kind: "oauth" | "bearer";
  redirect_uri: string | null;
  bearer: { last4: string } | null;
  connection: {
    state: string;
    connected_by: Person | null;
    granted_scope: string | null;
  };
  tool_default: string;
  tools: { name: string; read_only: boolean; allowed: boolean }[];
};
type Calls = { calls: number; authorization_sha256: string[] };
type WorkspaceCalls = {
  oauth: Calls & {
    registrations: number;
    authorizations: number;
    code_grants: number;
    refresh_grants: number;
    token_refusals: number;
    revocations: number;
  };
  static: Calls;
};

let cookie = "";
let api: Api;
let approver: Api;
let agentId = "";
let oauthServer: Server;
let staticServer: Server;
const staticToken = `fms_${randomBytes(18).toString("base64url")}`;
// Every API answer the suite read, with the request it answered, scanned at
// the end.
const answers: { to: string; text: string }[] = [];
const started: string[] = [];

/** An Api whose every answer (turns, pending requests, receipts) joins `answers`. */
class RecordingApi extends Api {
  override async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string | null,
  ): Promise<ApiResponse<T>> {
    const response = await super.request<T>(method, path, body, idempotencyKey);
    answers.push({
      to: `${method} ${path}`,
      text: JSON.stringify(response.body),
    });
    return response;
  }
}

async function web<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {
    "x-requested-with": "werft-web",
  };
  if (cookie !== "") headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${env.apiUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await response.text();
  answers.push({ to: `${method} ${path}`, text });
  return {
    status: response.status,
    body: (text === "" ? null : JSON.parse(text)) as T,
  };
}

async function workspaceCalls(): Promise<WorkspaceCalls> {
  return (await fetch(`${fakeMcpUrl}/workspace-calls`)).json() as never;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function startSession(steps: Step[], id: string) {
  const response = await api.request<
    { session_id: string; turn_id: string } & ErrorBody
  >("POST", "/v1/sessions", {
    repository_id: REPOSITORY_ID,
    message: scripted(id, steps, `${id} done`),
    agent_id: agentId,
  });
  expect(response.status).toBe(201);
  started.push(response.body.session_id);
  return response.body.session_id;
}

afterAll(async () => {
  for (const sessionId of started) {
    const { revision } = await api.session(sessionId);
    await api.control(sessionId, "terminate", {
      expected_revision: revision,
      reason: "e2e",
    });
  }
}, TIMEOUT);
afterAll(deleteMadeAgents);

/** A question that stops the turn for a person. */
const GATE: Step = question("Go on?");

async function streamOf(sessionId: string, turnId: string) {
  return api.events(
    sessionId,
    (event) => event.event === "result" && event.data.turn_id === turnId,
  );
}

async function toolResults(
  sessionId: string,
  turnId = "1",
): Promise<SseEvent[]> {
  const events = await streamOf(sessionId, turnId);
  answers.push({
    to: `events of ${sessionId}, turn ${turnId}`,
    text: JSON.stringify(events),
  });
  return events.filter(
    (event) => event.event === "tool_result" && event.data.turn_id === turnId,
  );
}

function textOf(event: SseEvent | undefined): string {
  const content = event?.data.data.content;
  return typeof content === "string" ? content : JSON.stringify(content);
}

/** psql in the stack's postgres container, as the container's own user. */
async function sql(query: string): Promise<string[]> {
  const out = await docker([
    "exec",
    await serviceContainer("postgres"),
    "sh",
    "-c",
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"',
    "sh",
    query,
  ]);
  return out.split("\n").filter((line) => line.trim() !== "");
}

/** The session's `call_mcp` receipts: status, server, tool, generation, reason. */
async function callReceipts(sessionId: string): Promise<string[]> {
  return sql(
    `select status || ' ' || (result->>'server_id') || ' ' || coalesce(result->>'tool', '-') || ' ' || coalesce(result->>'connection_generation', '-') || ' ' || coalesce(result->>'reason', '-') from receipts where operation = 'call_mcp' and target_ref->>'session_id' = '${sessionId}' order by created_at`,
  );
}

/**
 * The engine cannot read the worker process, which is non-dumpable, so the
 * in-session scan sees only the engine's side. Root with CAP_SYS_PTRACE
 * (`docker exec --privileged -u 0`, as the isolation docs say) reads every
 * process's environment in each running worker container; the worker's own
 * user, which cannot read the worker process, is the control.
 */
async function workerEnvironments(): Promise<string[]> {
  const ids = (
    await docker([
      "ps",
      "-q",
      "--filter",
      `label=werft.installation=${installation}`,
    ])
  )
    .split("\n")
    .filter((id) => id.trim() !== "");
  // A process gone before its read is not a miss.
  const loop = [
    "pattern='fm[ocrs]_[A-Za-z0-9_-]{16,}'",
    "read=0; missed=0; found=0",
    "for p in /proc/[0-9]*; do",
    '  if cat "$p/environ" >/dev/null 2>&1; then',
    "    read=$((read + 1))",
    '    found=$((found + $(cat "$p/environ" 2>/dev/null | grep -aoE "$pattern" | wc -l)))',
    '  elif [ -d "$p" ]; then missed=$((missed + 1)); fi',
    "done",
    'echo "read=$read missed=$missed found=$found"',
  ].join("\n");
  const lines: string[] = [];
  for (const id of ids) {
    const privileged = await docker([
      "exec",
      "--privileged",
      "-u",
      "0",
      id,
      "sh",
      "-c",
      loop,
    ]);
    const own = await docker(["exec", id, "sh", "-c", loop]);
    lines.push(`privileged ${privileged.trim()} worker-user ${own.trim()}`);
  }
  return lines;
}

const count = (text: string) => text.match(ISSUED)?.length ?? 0;

// Werft's own random values in an authorization URL may hold an issued
// value's prefix by chance. One that begins with it is still counted.
const OWN_RANDOM = /([?&](?:state|code_challenge)=)(?!fm[ocrs]_)[\w-]+/g;

// The components whose processes report their own addresses
// (packages/db REPORTING_COMPONENTS).
const REPORTING = ["api", "egress-proxy", "scheduler", "reconciler", "slack"];

/**
 * This stack's running reporting containers as Docker sees them now: the
 * service, when the container started, and every address it has.
 */
async function reportingContainers() {
  const ids = (
    await docker([
      "ps",
      "-q",
      "--filter",
      `label=com.docker.compose.project=${project}`,
      // Not a `compose run` one-off: a single pass reports nothing.
      "--filter",
      "label=com.docker.compose.oneoff=False",
    ])
  )
    .split("\n")
    .map((line) => line.trim())
    .filter((id) => id !== "");
  if (ids.length === 0) return [];
  return (
    await docker([
      "inspect",
      "--format",
      '{{index .Config.Labels "com.docker.compose.service"}} {{.State.StartedAt}}{{range .NetworkSettings.Networks}} {{.IPAddress}} {{.GlobalIPv6Address}}{{end}}',
      ...ids,
    ])
  )
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([service]) => REPORTING.includes(service ?? ""))
    .map(([service, startedAt, ...addresses]) => ({
      service,
      // Docker gives nanoseconds; Date reads milliseconds.
      started: Date.parse((startedAt ?? "").replace(/(\.\d{3})\d*/, "$1")),
      // An unset IPv6 address prints as "invalid IP" (Docker 29), or nothing.
      addresses: addresses.filter(
        (address) => address.includes(".") || address.includes(":"),
      ),
    }));
}

/**
 * Waits until every address of every reporting container this stack runs
 * is in one live report of its own component (not stopped, under 45
 * seconds old), as the API asks before it opens anything private: until
 * then a discover answers 503. The egress proxy is often up before the API
 * and reports only after it is. A report from before the container started
 * is another process's, at the same addresses or not, and does not count.
 */
async function firstAddressReports(): Promise<void> {
  const since = Date.now();
  const services = await poll(
    "a live address report of every reporting container, the egress proxy's among them",
    60_000,
    async () => {
      // Read again on every try: a container replaced meanwhile is waited
      // for as the one running now.
      const containers = await reportingContainers().catch(() => null);
      if (
        containers === null ||
        !containers.some((container) => container.service === "egress-proxy") ||
        containers.some(
          (container) =>
            container.addresses.length === 0 ||
            !Number.isFinite(container.started),
        )
      ) {
        return null;
      }
      // Through Docker too: a failed read is tried again like a failed look.
      const rows = await sql(
        "select array_to_string(addresses, ',') || ' ' || component || ' ' || floor(extract(epoch from reported_at) * 1000) from installation_component_addresses where stopped_at is null and reported_at > clock_timestamp() - interval '45 seconds'",
      ).catch(() => null);
      if (rows === null) return null;
      const live = rows.map((row) => {
        const [addresses, component, at] = row.split(" ");
        return {
          component,
          at: Number(at),
          addresses: new Set((addresses ?? "").split(",")),
        };
      });
      return containers.every((container) =>
        live.some(
          (row) =>
            row.component === container.service &&
            row.at >= container.started &&
            container.addresses.every((address) => row.addresses.has(address)),
        ),
      )
        ? containers.map((container) => container.service).join(", ")
        : null;
    },
    100,
  );
  console.log(
    `e2e: address reports of ${services} live after ${Date.now() - since} ms`,
  );
}

beforeAll(async () => {
  await firstAddressReports();
  cookie = await e2eOwnerCookie(env.apiUrl);
  const key = await web<{ secret: string }>("POST", "/v1/api-keys", {
    kind: "personal",
    scopes: [
      "sessions:read",
      "sessions:write",
      "sessions:approve",
      "sessions:control",
    ],
  });
  expect(key.status).toBe(201);
  api = new RecordingApi({ ...env, apiKey: key.body.secret });
  // The owner, signed in, answers: no key does.
  approver = new RecordingApi({
    ...env,
    apiKey: key.body.secret,
    approveCookie: cookie,
  });

  const team = await web<{ team: { id: string } }>("POST", "/v1/teams", {
    name: PROBE,
  });
  expect(team.status).toBe(201);
  // The managing team's members administer the agent: it needs one.
  const me = await web<{ user: { id: string } }>("GET", "/v1/auth/me");
  expect(me.status).toBe(200);
  const joined = await web("POST", `/v1/teams/${team.body.team.id}/members`, {
    user_id: me.body.user.id,
  });
  expect(joined.status).toBe(200);
  const created = await web<{
    agent: { id: string };
    versions: { id: string }[];
  }>("POST", "/v1/agents", {
    slug: PROBE,
    name: PROBE,
    managing_team_id: team.body.team.id,
    monthly_budget_usd: E2E_BUDGET_USD,
    card,
  });
  expect(created.status).toBe(201);
  agentId = created.body.agent.id;
  deleteAtEnd(env.apiUrl, cookie, agentId);
  const saved = await web<{ settings: { id: string } }>(
    "POST",
    `/v1/agents/${agentId}/settings`,
    {
      version_id: created.body.versions[0]?.id,
      connection_id: "fake-messages",
      repository_id: REPOSITORY_ID,
    },
  );
  expect(saved.status).toBe(200);
  const activated = await web("POST", `/v1/agents/${agentId}/activate`, {
    settings_id: saved.body.settings.id,
    expected_revision: -1,
  });
  expect(activated.status).toBe(200);
}, TIMEOUT);

describe("workspace MCP servers an owner connects", () => {
  test(
    "OAuth: discovery, DCR and the browser's consent connect the server as the owner, and an agent's call reaches it with a refreshed token",
    async () => {
      const discovered = await web<{
        oauth: { issuer: string; default_scope: string | null } | null;
      }>("POST", "/v1/workspace/mcp-servers/discover", {
        url: `${MCP}/oauth/mcp`,
        // fake-mcp answers from inside the stack's network.
        acknowledge_private: true,
      });
      expect(discovered.status).toBe(200);
      expect(discovered.body.oauth).toMatchObject({
        issuer: MCP,
        default_scope: "read",
      });

      const created = await web<Server>("POST", "/v1/workspace/mcp-servers", {
        name: TRACKER,
        url: `${MCP}/oauth/mcp`,
        auth_kind: "oauth",
        acknowledge_private: true,
      });
      expect(created.status).toBe(201);
      oauthServer = created.body;
      const callback = `${CONSOLE}/settings/workspace/mcp-servers/${oauthServer.id}/callback`;
      expect(oauthServer.redirect_uri).toBe(callback);
      expect(oauthServer.connection.state).toBe("none");

      const before = await workspaceCalls();
      const start = await web<{ authorization_url: string }>(
        "POST",
        `/v1/workspace/mcp-servers/${oauthServer.id}/oauth/start`,
      );
      expect(start.status).toBe(200);
      // The browser's step: the URL names the stack's own address for the
      // fake, so the suite opens it on the fake's published control port.
      const asked = new URL(start.body.authorization_url);
      expect(asked.origin).toBe(MCP);
      const consent = await fetch(
        `${fakeMcpUrl}${asked.pathname}${asked.search}`,
        { redirect: "manual" },
      );
      expect(consent.status).toBe(302);
      const back = new URL(consent.headers.get("location") ?? "");
      expect(`${back.origin}${back.pathname}`).toBe(callback);

      const completed = await web<Server>(
        "POST",
        `/v1/workspace/mcp-servers/${oauthServer.id}/oauth/complete`,
        {
          code: back.searchParams.get("code"),
          state: back.searchParams.get("state"),
          iss: back.searchParams.get("iss"),
        },
      );
      expect(completed.status).toBe(200);
      oauthServer = completed.body;
      expect(oauthServer.connection).toMatchObject({
        state: "active",
        granted_scope: "read",
      });
      expect(oauthServer.connection.connected_by?.user_id).toBeString();
      expect(oauthServer.tools.map((tool) => tool.name)).toEqual([
        "whoami",
        "other",
      ]);
      const signedIn = await workspaceCalls();
      expect(signedIn.oauth.registrations).toBe(before.oauth.registrations + 1);
      expect(signedIn.oauth.code_grants).toBe(before.oauth.code_grants + 1);
      // A replayed callback is refused: the flow is spent.
      const replayed = await web(
        "POST",
        `/v1/workspace/mcp-servers/${oauthServer.id}/oauth/complete`,
        {
          code: back.searchParams.get("code"),
          state: back.searchParams.get("state"),
          iss: back.searchParams.get("iss"),
        },
      );
      expect(replayed.status).toBe(400);

      const turnedOn = await web<{
        servers: {
          items: { name: string; on: boolean; connected_by: Person | null }[];
        };
      }>("PUT", `/v1/agents/${agentId}/mcp/workspace-servers`, {
        server_ids: [oauthServer.id],
      });
      expect(turnedOn.status).toBe(200);
      expect(turnedOn.body.servers.items).toContainEqual(
        expect.objectContaining({
          name: TRACKER,
          on: true,
          connected_by: oauthServer.connection.connected_by,
        }),
      );

      const sessionId = await startSession([WHOAMI], "wsmcp-oauth");
      expect((await settle(api, approver, sessionId, "1")).status).toBe(
        "completed",
      );
      const [result] = await toolResults(sessionId);
      expect(textOf(result)).toContain("ok:oauth:fake-account");
      const after = await workspaceCalls();
      expect(after.oauth.calls).toBe(signedIn.oauth.calls + 1);
      // A 30s access token is inside the refresh margin: the call refreshed.
      expect(after.oauth.refresh_grants).toBeGreaterThan(
        signedIn.oauth.refresh_grants,
      );
      expect(await callReceipts(sessionId)).toEqual([ACCEPTED]);
    },
    TIMEOUT,
  );

  test(
    "static token: the server takes the owner's token, both servers answer one session, and no issued value reaches the worker",
    async () => {
      // Before the registration, which reads the tools with the token.
      const before = await workspaceCalls();
      const created = await web<Server>("POST", "/v1/workspace/mcp-servers", {
        name: WIKI,
        url: `${MCP}/static/mcp`,
        auth_kind: "bearer",
        acknowledge_private: true,
        token: staticToken,
      });
      expect(created.status).toBe(201);
      staticServer = created.body;
      expect(staticServer.bearer?.last4).toBe(staticToken.slice(-4));
      expect(staticServer.connection.state).toBe("active");

      const turnedOn = await web(
        "PUT",
        `/v1/agents/${agentId}/mcp/workspace-servers`,
        {
          server_ids: [oauthServer.id, staticServer.id],
        },
      );
      expect(turnedOn.status).toBe(200);
      const sessionId = await startSession(
        [WHOAMI, { tool: `mcp__${WIKI}__whoami`, input: {} }],
        "wsmcp-both",
      );
      expect((await settle(api, approver, sessionId, "1")).status).toBe(
        "completed",
      );
      const [tracker, wiki] = await toolResults(sessionId);
      expect(textOf(tracker)).toContain("ok:oauth:fake-account");
      expect(textOf(wiki)).toContain("ok:static");
      const after = await workspaceCalls();
      expect(after.oauth.calls).toBe(before.oauth.calls + 1);
      expect(after.static.calls).toBe(before.static.calls + 1);
      // The one bearer this run's server was sent is the owner's token.
      expect(after.static.authorization_sha256).toEqual(
        [
          ...new Set([
            ...before.static.authorization_sha256,
            sha256Hex(staticToken),
          ]),
        ].sort(),
      );
      expect(before.static.authorization_sha256).not.toContain(
        sha256Hex(staticToken),
      );

      // The pattern does not match itself. The planted file is the control:
      // a scan that cannot see shows files=0 and fails.
      const scan = [
        "pattern='fm[ocrs]_[A-Za-z0-9_-]{16,}'",
        "printf 'fmo_%s\\n' plantedcontrolvalue > /tmp/scan-control",
        'n() { grep -aoE "$pattern" | wc -l | tr -d " "; }',
        'echo "env=$(env | n)"',
        'echo "proc=$(for p in /proc/[0-9]*; do cat $p/environ $p/cmdline 2>/dev/null; echo; done | n)"',
        'echo "files=$(grep -raoE "$pattern" /workspace "$HOME" /tmp 2>/dev/null | wc -l | tr -d " ")"',
      ].join("\n");
      await api.send(
        sessionId,
        scripted("wsmcp-scan", [bash(scan), GATE], "scanned"),
      );
      // While the gate waits for its answer the worker is running and has
      // made both calls.
      const worker: { seen?: string[] } = {};
      const scanned = await settle(api, approver, sessionId, "2", {
        0: async () => {
          worker.seen = await workerEnvironments();
        },
      });
      expect(scanned.status).toBe("completed");
      const [counts] = await toolResults(sessionId, "2");
      expect(textOf(counts)).toMatch(/env=0\s+proc=0\s+files=1/);
      expect(worker.seen?.length).toBeGreaterThan(0);
      for (const line of worker.seen ?? []) {
        expect(line).toMatch(
          /^privileged read=[1-9]\d* missed=0 found=0 worker-user read=\d+ missed=[1-9]\d* found=0$/,
        );
      }
    },
    TIMEOUT,
  );

  test(
    "disconnect revokes at the server, and the running session's next call is refused with a call_mcp receipt",
    async () => {
      const before = await workspaceCalls();
      const sessionId = await startSession([WHOAMI, GATE, WHOAMI], "wsmcp-cut");
      const disconnected: { revoked?: boolean | null } = {};
      const turn = await settle(api, approver, sessionId, "1", {
        // The first call has run; the gate waits for its answer.
        0: async () => {
          const cut = await web<{ server: Server; revoked: boolean | null }>(
            "POST",
            `/v1/workspace/mcp-servers/${oauthServer.id}/disconnect`,
          );
          expect(cut.status).toBe(200);
          expect(cut.body.server.connection.state).toBe("none");
          disconnected.revoked = cut.body.revoked;
        },
      });
      expect(turn.status).toBe("completed");
      expect(disconnected.revoked).toBe(true);
      const [first, , second] = await toolResults(sessionId);
      expect(textOf(first)).toContain("ok:oauth:fake-account");
      const told = REFUSED.exec(textOf(second))?.[1];
      expect(told).toBeDefined();
      const [receiptId] = await sql(
        `select id from receipts where id::text like '${told}%'`,
      );
      expect(second?.data.data.is_error).toBe(true);
      // Only the person who asked reads why, and never through a key;
      // the reason itself is in the row (REFUSED_AFTER_CUT below).
      const receipt = await api.receipt(receiptId ?? "");
      expect(receipt).toMatchObject({
        operation: "call_mcp",
        status: "failed",
        error: {
          code: "CREDENTIAL_UNBOUND",
          message: "The MCP call was refused",
        },
        result: { server_id: TRACKER, workspace_server_id: oauthServer.id },
      });
      expect(receipt.result).not.toHaveProperty("reason");
      const after = await workspaceCalls();
      expect(after.oauth.calls).toBe(before.oauth.calls + 1);
      expect(after.oauth.revocations).toBeGreaterThan(before.oauth.revocations);
      expect(await callReceipts(sessionId)).toEqual([
        ACCEPTED,
        REFUSED_AFTER_CUT,
      ]);

      const listed = await web<{ items: Server[] }>(
        "GET",
        "/v1/workspace/mcp-servers",
      );
      expect(listed.status).toBe(200);
      expect(
        listed.body.items.find((server) => server.id === oauthServer.id)
          ?.connection,
      ).toMatchObject({ state: "none", connected_by: null });
      expect(
        (await web("GET", `/v1/agents/${agentId}/mcp/workspace-servers`))
          .status,
      ).toBe(200);
    },
    TIMEOUT,
  );

  test(
    "no issued value is in an API answer, a container's log or the database",
    async () => {
      expect(answers.length).toBeGreaterThan(10);
      // A failure names the requests, never the value.
      expect(
        answers
          .filter(({ text }) => count(text.replace(OWN_RANDOM, "$1")) > 0)
          .map(({ to }) => to),
      ).toEqual([]);

      const containers = [
        ...(
          await docker([
            "ps",
            "-aq",
            "--filter",
            `label=com.docker.compose.project=${project}`,
          ])
        ).split("\n"),
        ...(
          await docker([
            "ps",
            "-aq",
            "--filter",
            `label=werft.installation=${installation}`,
          ])
        ).split("\n"),
      ].filter((id) => id.trim() !== "");
      expect(containers.length).toBeGreaterThan(5);
      const found: Record<string, number> = {};
      for (const id of containers) {
        const n = count(await docker(["logs", id]));
        if (n > 0) found[id] = n;
      }
      expect(found).toEqual({});

      const dump = await docker([
        "exec",
        await serviceContainer("postgres"),
        "sh",
        "-c",
        'pg_dump --data-only -U "$POSTGRES_USER" "$POSTGRES_DB"',
      ]);
      // The control: the dump does hold the servers' rows.
      expect(dump).toContain(`${MCP}/oauth/mcp`);
      expect(dump).toContain(`${MCP}/static/mcp`);
      expect(count(dump)).toBe(0);
    },
    TIMEOUT,
  );
});

describe("the stack's database on a network added to it", () => {
  // A range no Docker default pool gives out, and the same address
  // written three other ways.
  const SUBNET = "10.247.23.0/24";
  const ADDRESS = "10.247.23.5";
  const SPELLINGS = [
    ADDRESS,
    "183965445",
    "0x0af71705",
    "[::ffff:10.247.23.5]",
  ];
  const network = `${project}-added-${tag}`;

  const reason = async (
    path: string,
    body: Record<string, unknown>,
  ): Promise<[number, unknown]> => {
    const answer = await web<ErrorBody>("POST", path, body);
    return [answer.status, answer.body?.error?.details?.reason_code];
  };
  const discover = (host: string) =>
    reason("/v1/workspace/mcp-servers/discover", {
      url: `http://${host}:5432/mcp`,
      acknowledge_private: true,
    });

  afterAll(async () => {
    const postgres = await serviceContainer("postgres").catch(() => null);
    if (postgres !== null) {
      await docker(["network", "disconnect", "-f", network, postgres]).catch(
        () => {},
      );
    }
    await docker(["network", "rm", network]).catch(() => {});
  });

  test(
    "postgres's address there is refused as an internal-network MCP server from the request after it is attached, and is nobody's again once detached",
    async () => {
      // The control: nothing holds the address yet, so the API tries it
      // and reaches nothing.
      const [, before] = await discover(ADDRESS);
      expect(before).not.toBe("address_not_allowed");
      expect(before).not.toBe("installation_hosts_unavailable");

      const postgres = await serviceContainer("postgres");
      await docker(["network", "create", "--subnet", SUBNET, network]);
      // postgres alone: no name of the stack answers with this address, and
      // postgres reports none.
      await docker(["network", "connect", "--ip", ADDRESS, network, postgres]);

      for (const host of SPELLINGS) {
        expect([host, ...(await discover(host))]).toEqual([
          host,
          400,
          "address_not_allowed",
        ]);
      }
      expect(
        await reason("/v1/workspace/mcp-servers", {
          name: `added${tag}`,
          url: `http://${ADDRESS}:5432/mcp`,
          auth_kind: "none",
          acknowledge_private: true,
        }),
      ).toEqual([400, "address_not_allowed"]);
      // The stack's own private server is still reached.
      expect(
        (
          await web("POST", "/v1/workspace/mcp-servers/discover", {
            url: `${MCP}/oauth/mcp`,
            acknowledge_private: true,
          })
        ).status,
      ).toBe(200);

      await docker(["network", "disconnect", network, postgres]);
      // The database's own word of its addresses is of this request; what
      // the scheduler read of its container is a watch behind.
      const after = await poll(
        "the detached address to be nobody's",
        15_000,
        async () => {
          const [, code] = await discover(ADDRESS);
          return code === "address_not_allowed" ? null : { code };
        },
        250,
      );
      expect(after.code).not.toBe("installation_hosts_unavailable");
    },
    TIMEOUT,
  );
});

describe("tool rules on a workspace MCP server", () => {
  test(
    "a server registered now lets a web session list and call only its read-only tool; an owner's allow reaches the next session, and a block during a session is refused at the egress",
    async () => {
      const NOTES = `notes${tag}`;
      const READ: Step = { tool: `mcp__${NOTES}__whoami`, input: {} };
      const WRITE: Step = { tool: `mcp__${NOTES}__other`, input: {} };
      const created = await web<Server>("POST", "/v1/workspace/mcp-servers", {
        name: NOTES,
        url: `${MCP}/static/mcp`,
        auth_kind: "bearer",
        acknowledge_private: true,
        token: staticToken,
      });
      expect(created.status).toBe(201);
      const notes = created.body;
      expect(notes.tool_default).toBe("read_only");
      expect(
        notes.tools.map((tool) => [tool.name, tool.read_only, tool.allowed]),
      ).toEqual([
        ["whoami", true, true],
        ["other", false, false],
      ]);

      // Started from the console, as a person signed in starts one.
      const startWebSession = async (steps: Step[], id: string) => {
        const response = await fetch(`${env.apiUrl}/v1/sessions`, {
          method: "POST",
          headers: {
            cookie,
            "x-requested-with": "werft-web",
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
          },
          body: JSON.stringify({
            repository_id: REPOSITORY_ID,
            message: scripted(id, steps, `${id} done`),
            agent_id: agentId,
          }),
        });
        const text = await response.text();
        answers.push({ to: "POST /v1/sessions", text });
        expect(response.status).toBe(201);
        const sessionId = (JSON.parse(text) as { session_id: string })
          .session_id;
        started.push(sessionId);
        return sessionId;
      };
      const startedTools = async (sessionId: string) =>
        sql(
          `select t from sessions s, jsonb_array_elements(s.workspace_mcp_start->'servers') v, jsonb_array_elements_text(v->'tools') t where s.id = '${sessionId}' and v->>'name' = '${NOTES}' order by t`,
        );
      const refusals = async (sessionId: string) =>
        sql(
          `select status || ' ' || coalesce(result->>'tool', '-') || ' ' || coalesce(result->>'reason', '-') || ' ' || coalesce(result->>'blocked_by', '-') from receipts where operation = 'call_mcp' and status = 'failed' and target_ref->>'session_id' = '${sessionId}' and result->>'server_id' = '${NOTES}' order by created_at`,
        );

      const before = await workspaceCalls();
      const first = await startWebSession([READ, WRITE], "wsmcp-rules-read");
      expect((await settle(api, approver, first, "1")).status).toBe(
        "completed",
      );
      expect(await startedTools(first)).toEqual([`mcp__${NOTES}__whoami`]);
      const [read, write] = await toolResults(first);
      expect(textOf(read)).toContain("ok:static");
      // Never listed, so the engine has no such tool and nothing is sent.
      expect(write?.data.data.is_error).toBe(true);
      expect((await workspaceCalls()).static.calls).toBe(
        before.static.calls + 1,
      );

      const allowed = await web<{
        server: { tools: { name: string; allowed: boolean }[] };
        receipt_id: string | null;
      }>("PUT", `/v1/workspace/mcp-servers/${notes.id}/tools`, {
        tool_default: "read_only",
        tool_choices: { other: "allow" },
        expected_tool_default: "read_only",
        expected_tool_choices: {},
      });
      expect(allowed.status).toBe(200);
      expect(allowed.body.receipt_id).not.toBeNull();
      expect(
        allowed.body.server.tools.map((tool) => [tool.name, tool.allowed]),
      ).toEqual([
        ["whoami", true],
        ["other", true],
      ]);

      const second = await startWebSession(
        [WRITE, GATE, WRITE],
        "wsmcp-rules-write",
      );
      const blocked: { status?: number } = {};
      const turn = await settle(api, approver, second, "1", {
        // The first call has run; the gate waits for its answer.
        0: async () => {
          const again = await web(
            "PUT",
            `/v1/workspace/mcp-servers/${notes.id}/tools`,
            {
              tool_default: "read_only",
              tool_choices: { other: "block" },
              expected_tool_default: "read_only",
              expected_tool_choices: { other: "allow" },
            },
          );
          blocked.status = again.status;
        },
      });
      expect(turn.status).toBe("completed");
      expect(blocked.status).toBe(200);
      expect(await startedTools(second)).toEqual([
        `mcp__${NOTES}__other`,
        `mcp__${NOTES}__whoami`,
      ]);
      const [called, , refused] = await toolResults(second);
      expect(textOf(called)).toContain("other");
      expect(called?.data.data.is_error).not.toBe(true);
      expect(refused?.data.data.is_error).toBe(true);
      expect(await refusals(second)).toEqual([
        "failed other tool_not_allowed admin",
      ]);
      expect((await workspaceCalls()).static.calls).toBe(
        before.static.calls + 2,
      );
    },
    TIMEOUT,
  );
});
