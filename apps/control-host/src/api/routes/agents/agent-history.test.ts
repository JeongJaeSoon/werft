import { expect, test } from "bun:test";
import {
  type AgentHistoryStore,
  createAgentHistoryService,
  createAuthorizationPolicy,
  InvalidCursorError,
  SessionServiceError,
} from "@werft-ai/platform";
import { fakeWebSessions } from "../../../testing/web-session.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { registerAgentHistoryRoutes } from "./agent-history.ts";

const createApiApp = recordRouteErrors("routes/agents/agent-history.test.ts");

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const { cookieFor, identity, keyStore, key } = fakeWebSessions(WORKSPACE);

const asked: unknown[][] = [];
/** One empty page of the one agent; `down` and `bad` are its faults. */
const read =
  <Page>(page: Page) =>
  async (...of: Parameters<AgentHistoryStore["versions"]>) => {
    asked.push(of);
    const [workspaceId, agentId, { cursor }] = of;
    if (cursor === "bad") throw new InvalidCursorError();
    if (cursor === "down") {
      throw new SessionServiceError("BACKEND_UNAVAILABLE", "down");
    }
    return workspaceId === WORKSPACE && agentId === AGENT ? page : null;
  };
const PAGE = { items: [], next_cursor: "older" };

const app = createApiApp({
  identity,
  keyStore,
  registerRoutes: (router) =>
    registerAgentHistoryRoutes(
      router,
      createAgentHistoryService({
        authorization: createAuthorizationPolicy(),
        store: {
          versions: read(PAGE),
          settingsHistory: read({
            ...PAGE,
            versions: [],
            unreadable_settings: [],
            people: [],
          }),
        },
      }),
    ),
});

const get = (path: string, headers: Record<string, string>) =>
  app.request(`/v1/agents/${path}`, { headers });

test.each(["versions", "settings-history"])(
  "%s answers the page asked for, and refuses who may not read it",
  async (list) => {
    const owner = { Cookie: cookieFor("owner") };
    const answered = await get(`${AGENT}/${list}?limit=20&cursor=c1`, owner);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject(PAGE);
    expect(asked.at(-1)).toEqual([
      WORKSPACE,
      AGENT,
      { limit: 20, cursor: "c1" },
    ]);
    await get(`${AGENT}/${list}`, owner);
    expect(asked.at(-1)).toEqual([WORKSPACE, AGENT, { limit: 50 }]);

    const status = async (path: string, headers: Record<string, string>) =>
      (await get(path, headers)).status;
    expect(await status(`${AGENT}/${list}?cursor=bad`, owner)).toBe(400);
    expect(await status(`${AGENT}/${list}?cursor=down`, owner)).toBe(503);
    expect(await status(`${OTHER}/${list}`, owner)).toBe(404);
    const reads = asked.length;
    expect(await status(`${AGENT}/${list}?limit=101`, owner)).toBe(400);
    expect(await status(`${AGENT}/${list}`, {})).toBe(401);
    expect(
      await status(`${AGENT}/${list}`, {
        Authorization: `Bearer ${key.plaintext}`,
      }),
    ).toBe(403);
    // A member is outside the agent here, which hides it from them.
    expect(
      await status(`${AGENT}/${list}`, { Cookie: cookieFor("member") }),
    ).toBe(404);
    expect(asked).toHaveLength(reads);
  },
);
