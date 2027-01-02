// Test fixtures only: calls every cell of docs/architecture/role-access.md as
// the role it is about, on an API as an installation runs it, and says where
// the answer is another.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ApiServer,
  type ServedDatabase,
  startApiServer,
} from "./api-server.ts";
import {
  personOf,
  type Role,
  type Row,
  requestOf,
  tableRows,
} from "./role-calls.ts";
import { PEOPLE, type RoleWorld, roleWorld } from "./role-world.ts";
import { OPERATIONS, type Operation } from "./sample-request.ts";

/** Who neither owns the workspace nor is in the unseen agent's team. */
const UNSEEING: readonly Role[] = ["teamMember", "member", "guest", "agentKey"];

/**
 * What comes after the permission and needs a service there is none of here:
 * the answer it ends in instead, which one who may not never gets.
 */
const NEEDS_A_SERVICE: Record<string, RegExp> = {
  connectWorkspaceMcpServer: /name did not resolve/,
  createEgressDestination: /name did not resolve/,
  createWorkspaceMcpServer: /name did not resolve/,
  discoverSettingsConnectionModels: /provider could not be reached/,
  dispatchWorkflow: /GitHub did not take the call/,
  finishLoginDirectoryConnect: /cannot ask for the consent now/,
  getWorkflowRun: /GitHub did not take the call/,
  openPullRequest: /no GitHub credential to open pull requests with/,
  putSkillRepositoryRef: /GitHub could not be read/,
  removeSlackBinding: /지금 Slack에서 채널 정보를 읽지 못했어요/,
  rerunWorkflow: /GitHub did not take the call/,
  startMyLoginMethodLink: /Sign-in with this provider is unavailable/,
  startProviderLogin: /Sign-in with this provider is unavailable/,
  submitPullRequestReview: /GitHub did not take the call/,
};
/** Not told from a refusal here; outputs.integration.test.ts reads one. */
const NOT_TOLD = ["downloadSessionOutput"];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** What ends the thing another call of the same role is about comes after it. */
const ENDS =
  /^(delete|remove|disable|disconnect|terminate|close|admin|hide|unlink|archive|revoke|erase|reject|resetPassword)/;
const ENDS_THE_WORLD = [
  "emergencyStopSlackBinding",
  "setAgentManagingTeam",
  "revokeAgentIdentity",
  "deleteSlackApp",
  "emergencyStopAgent",
  "emergencyStopWorkspace",
  "transferPrimaryOwner",
  "deleteAgent",
  "logout",
];
const orderOf = ({ id, method }: Operation) =>
  method === "GET"
    ? 0
    : ENDS_THE_WORLD.includes(id)
      ? 3 + ENDS_THE_WORLD.indexOf(id)
      : ENDS.test(id)
        ? 2
        : 1;

type Answer = { status: number; text: string };

/** Refused, or for a list of things every one of which is none of theirs. */
const refuses = ({ status, text }: Answer) =>
  [401, 403, 404].includes(status) ||
  (text.includes('"refused":"not_found"') && !text.includes('"refused":null'));

/** An answer as one that differs in its ids alone is too. */
const said = ({ status, text }: Answer) =>
  `${status} ${text.replace(UUID, "-")}`;

async function differencesOf(server: ApiServer, role: Role, world: RoleWorld) {
  const ask = async ({
    path,
    init,
  }: ReturnType<typeof requestOf>): Promise<Answer> => {
    const stop = new AbortController();
    const answer = await fetch(server.url + path, {
      ...init,
      signal: stop.signal,
    });
    const streams = answer.headers
      .get("content-type")
      ?.includes("text/event-stream");
    const text = streams ? "" : await answer.text();
    stop.abort();
    return { status: answer.status, text };
  };
  /** What the same request answers of a thing there is none of. */
  const ofNone = async (request: ReturnType<typeof requestOf>) =>
    said(
      await ask({
        ...request,
        path: request.path.replace(UUID, () => randomUUID()),
      }),
    );

  const { unseen } = world;
  const differences: string[] = [];

  async function check({ what, target, cells }: Row, operation: Operation) {
    const { id } = operation;
    const request = requestOf(operation, target, world, role);
    const answer = await ask(request);
    const { status, text } = answer;
    const differs = (why: string) =>
      differences.push(
        `${role}: ${id} (${what}${target && `, ${target}`}) ${why}: ${status} ${text.slice(0, 300)}`,
      );

    if (
      UNSEEING.includes(role) &&
      [unseen.name, unseen.agentId].some((it) => text.includes(it))
    ) {
      differs("names an agent the role may not see");
    }
    if (cells[role] === "예") {
      if (status === 400 && /(is|are) invalid|If-Match/.test(text)) {
        differs("was sent what its schema refuses: say in REQUESTS what it is");
      } else if (status >= 500 || [401, 403].includes(status)) {
        if (!NEEDS_A_SERVICE[id]?.test(text)) differs("is not allowed");
      } else if (status === 404 && !NOT_TOLD.includes(id)) {
        // Past the permission, where one it refuses is told of that instead.
        const refused = PEOPLE.find((one) => cells[one] === "—");
        const theirs =
          refused && (await ask(requestOf(operation, target, world, refused)));
        if (theirs?.status !== 403) differs("is not there");
      }
      return;
    }
    if (!refuses(answer)) return differs("is not refused");
    if (operation.method !== "GET") return;
    if (status === 404) {
      const none = await ofNone(request);
      if (said(answer) !== none) differs(`is not as of one not there, ${none}`);
    }
    if (!operation.parameters.some(({ name }) => name === "cursor")) return;
    const first = requestOf(operation, target, world, "primary");
    const on = (query: string) =>
      `${first.path}${first.path.includes("?") ? "&" : "?"}${query}`;
    const page = await ask({ ...first, path: on("limit=1") });
    const cursor = /"next_cursor":"([^"]+)"/.exec(page.text)?.[1];
    if (!cursor) return;
    const path = on(`limit=1&cursor=${encodeURIComponent(cursor)}`);
    if (!refuses(await ask({ ...request, path }))) {
      differs("is refused, and its second page is not");
    }
  }

  const calls = tableRows()
    .flatMap((row) =>
      row.operations.flatMap((id) => {
        const operation = OPERATIONS.get(id);
        return operation && row.cells[role] ? [{ row, operation }] : [];
      }),
    )
    .sort((a, b) => orderOf(a.operation) - orderOf(b.operation));
  // The refused ones first and side by side, as they change nothing.
  const refusals = calls.filter(({ row }) => row.cells[role] === "—").values();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (const { row, operation } of refusals) await check(row, operation);
    }),
  );
  for (const { row, operation } of calls) {
    if (row.cells[role] === "예") await check(row, operation);
  }

  if (!UNSEEING.includes(role)) return differences;
  for (const operation of OPERATIONS.values()) {
    if (operation.method !== "GET" || !operation.path.includes("/agents/{id}"))
      continue;
    const of = { ...world, agentId: unseen.agentId };
    const request = requestOf(operation, "", of, role);
    const answer = await ask(request);
    const none = await ofNone(request);
    if (said(answer) !== none || answer.text.includes(unseen.name)) {
      differences.push(
        `${role}: ${operation.id} of an agent the role may not see is not as of one not there, ${none}: ${said(answer)}`,
      );
    }
  }
  return differences;
}

/**
 * One test for each role. They share an API, and the roles named together a
 * workspace: those none of whose calls ends what another's is about. The files
 * that call this deal the roles out so that they take as long.
 */
export function testRoles(
  serve: () => Promise<ServedDatabase>,
  ...groups: Role[][]
) {
  let server: ApiServer;
  beforeAll(async () => {
    server = await startApiServer(await serve());
  }, 60_000);
  afterAll(() => server.close());
  for (const roles of groups) {
    let world: RoleWorld | undefined;
    for (const role of roles) {
      test(`the API answers ${role} as docs/architecture/role-access.md says`, async () => {
        world ??= await roleWorld(server.db, personOf(role), server.url);
        expect(await differencesOf(server, role, world)).toEqual([]);
      }, 180_000);
    }
  }
}
