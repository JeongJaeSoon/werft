import { describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  type AutoModeAllowRuleService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerAutoModeAllowRuleRoutes } from "./auto-mode-allow-rules.ts";

const createApiApp = recordRouteErrors(
  "routes/agents/auto-mode-allow-rules.test.ts",
);

const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const RULE_ID = crypto.randomUUID();
const RECEIPT = crypto.randomUUID();
const TEXT = "  Deploys to staging are allowed.\n";
const owner = { Authorization: bearerFor(WORKSPACE) };

const PLACES = [
  {
    path: `/v1/workspaces/${WORKSPACE}/auto-mode-allow-rules`,
    place: { workspaceId: WORKSPACE, agentId: null },
  },
  {
    path: `/v1/agents/${AGENT}/auto-mode-allow-rules`,
    place: { workspaceId: WORKSPACE, agentId: AGENT },
  },
];
const CHANGES = `/v1/agents/${AGENT}/auto-mode-allow-rules/changes`;

const app = (service: Partial<AutoModeAllowRuleService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerAutoModeAllowRuleRoutes(
        router,
        service as AutoModeAllowRuleService,
      ),
  });

const sent = (method: string, body?: unknown) => ({
  method,
  headers: { ...owner, "Content-Type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const ruleOf = (id: string, text: string) => ({
  id,
  text,
  updated_by: WORKSPACE,
  updated_at: "2027-01-01T00:00:00.000Z",
});

/** A service that saves what it is handed, and the places it was handed. */
function saving() {
  const places: unknown[] = [];
  const service: Partial<AutoModeAllowRuleService> = {
    async add(_caller, place, body) {
      places.push(["add", place]);
      const { text } = await body();
      return { rule: ruleOf(RULE_ID, text), receipt_id: RECEIPT };
    },
    async edit(_caller, place, ruleId, body) {
      places.push(["edit", place]);
      const { text } = await body();
      return { rule: ruleOf(ruleId, text), receipt_id: RECEIPT };
    },
    async remove(_caller, place, ruleId) {
      places.push(["remove", place, ruleId]);
      return { receipt_id: RECEIPT };
    },
  };
  return { places, service };
}

describe("auto mode's allow rules", () => {
  test.each(PLACES)(
    "$path: a rule is added, edited and deleted in the place asked, its text as sent",
    async ({ path, place }) => {
      const { places, service } = saving();
      const served = app(service);
      const answers = [
        await served.request(path, sent("POST", { text: TEXT })),
        await served.request(
          `${path}/${RULE_ID}`,
          sent("PATCH", { text: TEXT }),
        ),
        await served.request(`${path}/${RULE_ID}`, sent("DELETE")),
      ];
      expect(answers.map((answer) => answer.status)).toEqual([201, 200, 200]);
      const saved = { rule: ruleOf(RULE_ID, TEXT), receipt_id: RECEIPT };
      expect(await Promise.all(answers.map((answer) => answer.json()))).toEqual(
        [saved, saved, { receipt_id: RECEIPT }],
      );
      expect(places).toEqual([
        ["add", place],
        ["edit", place],
        ["remove", place, RULE_ID],
      ]);
    },
  );

  test("the lists and an agent's changes are answered as the service gives them", async () => {
    const rules = [ruleOf(RULE_ID, TEXT)];
    const ofWorkspace = { rules, people: [] };
    const ofAgent = {
      rules,
      workspace_rules: [],
      in_auto_mode: false,
      people: [],
    };
    const changesOfAgent = { items: [], people: [] };
    const served = app({
      ofWorkspace: async () => ofWorkspace,
      ofAgent: async () => ofAgent,
      changesOfAgent: async () => changesOfAgent,
    });
    const read = async (path: string) =>
      (await served.request(path, { headers: owner })).json();
    expect([
      await read(PLACES[0]?.path as string),
      await read(PLACES[1]?.path as string),
      await read(CHANGES),
    ]).toEqual([ofWorkspace, ofAgent, changesOfAgent]);
  });

  test.each(PLACES)(
    "$path: a text of no sentence, another field or none is 400; a body too large 413",
    async ({ path }) => {
      const served = app(saving().service);
      for (const [method, at] of [
        ["POST", path],
        ["PATCH", `${path}/${RULE_ID}`],
      ] as const) {
        const statuses: number[] = [];
        for (const body of [
          { text: " " },
          { text: TEXT, scope: "all" },
          {},
          { text: "x".repeat(REQUEST_BODY_MAX_BYTES) },
        ]) {
          statuses.push((await served.request(at, sent(method, body))).status);
        }
        expect(statuses).toEqual([400, 400, 400, 413]);
      }
    },
  );

  test.each(PLACES)(
    "$path: past a limit the answer says which one and how much has to go",
    async ({ path }) => {
      const details = { reason_code: "too_many_allow_rules", max: 50, over: 1 };
      const full = async () => {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "full",
          undefined,
          details,
        );
      };
      const answer = await app({ add: full }).request(
        path,
        sent("POST", { text: TEXT }),
      );
      expect(answer.status).toBe(400);
      expect(await answer.json()).toMatchObject({ error: { details } });
    },
  );

  describe("a broken body", () => {
    // Not JSON, then JSON of another shape, to all four routes that take one.
    const statuses = async (service: Partial<AutoModeAllowRuleService>) => {
      const served = app(service);
      const seen: number[] = [];
      for (const { path } of PLACES) {
        for (const [method, at] of [
          ["POST", path],
          ["PATCH", `${path}/${RULE_ID}`],
        ] as const) {
          for (const body of ["{", JSON.stringify({ text: 1 })]) {
            const request = { ...sent(method), body };
            seen.push((await served.request(at, request)).status);
          }
        }
      }
      return [seen.length, [...new Set(seen)]];
    };

    test("is 403 from a person who may not write here", async () => {
      const refuse = async () => {
        throw new SessionServiceError("FORBIDDEN", "refused");
      };
      expect(await statuses({ add: refuse, edit: refuse })).toEqual([8, [403]]);
    });

    test("is 400 from a person who may", async () => {
      expect(await statuses(saving().service)).toEqual([8, [400]]);
    });
  });

  test("the service's refusals keep their status", async () => {
    const seen: number[][] = [];
    for (const code of ["FORBIDDEN", "NOT_FOUND"] as const) {
      const refuse = async () => {
        throw new SessionServiceError(code, "refused");
      };
      const refused = app({
        ofWorkspace: refuse,
        ofAgent: refuse,
        changesOfAgent: refuse,
        add: refuse,
        edit: refuse,
        remove: refuse,
      });
      const statuses = [(await refused.request(CHANGES, sent("GET"))).status];
      for (const { path } of PLACES) {
        for (const [method, at, body] of [
          ["GET", path],
          ["POST", path, { text: TEXT }],
          ["PATCH", `${path}/${RULE_ID}`, { text: TEXT }],
          ["DELETE", `${path}/${RULE_ID}`],
        ] as const) {
          statuses.push((await refused.request(at, sent(method, body))).status);
        }
      }
      seen.push([...new Set(statuses)]);
    }
    expect(seen).toEqual([[403], [404]]);
  });
});
