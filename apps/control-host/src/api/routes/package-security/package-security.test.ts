import { describe, expect, test } from "bun:test";
import {
  type PackageSecurityService,
  SessionServiceError,
} from "@werft-ai/platform";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerPackageSecurityRoutes } from "./package-security.ts";

const createApiApp = recordRouteErrors(
  "routes/package-security/package-security.test.ts",
);

const BASE = "/v1/workspace/package-security";
const headers = { Authorization: bearerFor(crypto.randomUUID()) };
const VERSION = { registry: "npm", name: "@example/lib", version: "1.0.7" };
const REFUSED = { ...VERSION, reason: "known_malware" };
const named = (fields: Record<string, string>) => new URLSearchParams(fields);

const refused =
  (code: ConstructorParameters<typeof SessionServiceError>[0]) =>
  async (): Promise<never> => {
    throw new SessionServiceError(code, "refused");
  };

const app = (service: Partial<PackageSecurityService>) =>
  createApiApp({
    registerRoutes: (router) =>
      registerPackageSecurityRoutes(router, service as PackageSecurityService),
  });

describe("the package security lists", () => {
  test("ask for the page and the filter named", async () => {
    const asked: unknown[] = [];
    const list = async (_caller: unknown, query: unknown) => {
      asked.push(query);
      return { items: [], next_cursor: null };
    };
    const api = app({ blocks: list, installs: list });
    for (const path of ["blocks?filter=allowed&limit=10", "installs?q=lib"]) {
      const response = await api.request(`${BASE}/${path}`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ items: [], next_cursor: null });
    }
    expect(asked).toEqual([
      { filter: "allowed", limit: 10 },
      { q: "lib", limit: 50 },
    ]);
  });

  test("refuse a filter they do not have, and a caller who is no owner", async () => {
    const api = app({
      blocks: refused("FORBIDDEN"),
      installs: refused("FORBIDDEN"),
    });
    for (const [path, status] of [
      ["blocks?filter=hidden", 400],
      ["installs?limit=0", 400],
      ["blocks", 403],
      ["installs", 403],
    ] as const) {
      const response = await api.request(`${BASE}/${path}`, { headers });
      expect(response.status, path).toBe(status);
    }
  });
});

const UPDATE = {
  repository_id: "app",
  name: "acme/app",
  state: "none" as const,
  last_checked_at: null,
  lockfiles_unread: false,
  packages: [],
  session: null,
  pull_request: null,
  automatic: null,
};

describe("the repositories with updates", () => {
  test("answer the list, one repository and the alerts", async () => {
    const page = {
      items: [UPDATE],
      next_cursor: null,
      pending_count: 0,
      hidden_session_count: 2,
      dependabot: {
        not_permitted_count: 1,
        failed_count: 0,
        unread_count: 2,
        reading: false,
      },
    };
    const one = { ...UPDATE, agents: [] };
    const api = app({
      updates: async () => page,
      update: async () => one,
      alerts: async () => ({ items: [] }),
    });
    for (const [path, answer] of [
      ["updates?filter=none", page],
      ["update?repository_id=app", one],
      ["alerts", { items: [] }],
    ] as const) {
      const response = await api.request(`${BASE}/${path}`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(answer);
    }
  });

  test("answer 400 for a query they cannot read, 403 for no owner and 404 for one not listed", async () => {
    const api = (code: "FORBIDDEN" | "NOT_FOUND") =>
      app({
        updates: refused(code),
        update: refused(code),
        alerts: refused(code),
      });
    for (const [path, code, status] of [
      ["updates?filter=hidden", "FORBIDDEN", 400],
      ["update", "FORBIDDEN", 400],
      ["updates", "FORBIDDEN", 403],
      ["update?repository_id=app", "FORBIDDEN", 403],
      ["alerts", "FORBIDDEN", 403],
      ["update?repository_id=app", "NOT_FOUND", 404],
    ] as const) {
      const response = await api(code).request(`${BASE}/${path}`, { headers });
      expect(response.status, path).toBe(status);
    }
  });
});

describe("having an agent update a repository", () => {
  const BODY = {
    repository_id: "app",
    agent_id: crypto.randomUUID(),
    locale: "ko",
  };
  const start = (
    service: Partial<PackageSecurityService>,
    body: unknown = BODY,
    key: Record<string, string> = { "Idempotency-Key": crypto.randomUUID() },
  ) =>
    app(service).request(`${BASE}/update-sessions`, {
      method: "POST",
      headers: { ...headers, ...key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("hands on the key and answers with the session", async () => {
    const answer = {
      started: true,
      session_id: crypto.randomUUID(),
      pull_request: null,
    };
    const asked: unknown[] = [];
    const key = crypto.randomUUID();
    const response = await start(
      {
        startUpdate: async (_caller, ...given) => {
          asked.push(...given);
          return answer;
        },
      },
      BODY,
      { "Idempotency-Key": key },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(answer);
    expect(asked).toEqual([key, BODY]);
  });

  test("refuses no key, a body it cannot read or that is too large, and what the session start refuses", async () => {
    expect((await start({}, BODY, {})).status).toBe(400);
    expect((await start({}, { ...BODY, locale: "xx" })).status).toBe(400);
    const large = { ...BODY, repository_id: "n".repeat(2 * 1024 * 1024) };
    expect((await start({}, large)).status).toBe(413);
    for (const [code, status] of [
      ["FORBIDDEN", 403],
      ["NOT_FOUND", 404],
      ["AGENT_NOT_RUNNABLE", 409],
      ["UNSUPPORTED_CAPABILITY", 422],
    ] as const) {
      const response = await start({ startUpdate: refused(code) });
      expect(response.status, code).toBe(status);
    }
  });
});

describe("resolving an alert", () => {
  const resolve = (
    service: Partial<PackageSecurityService>,
    id: string = crypto.randomUUID(),
  ) =>
    app(service).request(`${BASE}/alerts/${id}/resolution`, {
      method: "POST",
      headers,
    });

  test("answers with nothing, 403 for no owner and 404 for one that is not there", async () => {
    const id = crypto.randomUUID();
    const resolved: string[] = [];
    const response = await resolve(
      { resolveAlert: async (_caller, given) => void resolved.push(given) },
      id,
    );
    expect([response.status, resolved]).toEqual([204, [id]]);
    expect((await resolve({}, "not-an-id")).status).toBe(404);
    expect((await resolve({ resolveAlert: refused("FORBIDDEN") })).status).toBe(
      403,
    );
    expect((await resolve({ resolveAlert: refused("NOT_FOUND") })).status).toBe(
      404,
    );
  });
});

describe("one package version", () => {
  test("is asked for by registry, name and version", async () => {
    const asked: unknown[] = [];
    const sessions = {
      sessions: [],
      session_count: 0,
      hidden_session_count: 1,
    };
    const at = "2026-12-24T00:00:00.000Z";
    const api = app({
      block: async (_caller, query) => {
        asked.push(query);
        return {
          ...query,
          ...sessions,
          advisory_id: null,
          available_at: null,
          blocked_at: at,
          allowance: null,
        };
      },
      install: async (_caller, query) => {
        asked.push(query);
        return {
          ...query,
          ...sessions,
          installed_at: at,
          advisory_id: null,
        };
      },
    });
    for (const path of [
      `block?${named(REFUSED)}`,
      `install?${named(VERSION)}`,
    ]) {
      const response = await api.request(`${BASE}/${path}`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ...VERSION,
        hidden_session_count: 1,
      });
    }
    expect(asked).toEqual([REFUSED, VERSION]);
  });

  test("answers 400 for no version, 403 for no owner and 404 for one not listed", async () => {
    for (const [path, fields] of [
      ["block", REFUSED],
      ["install", VERSION],
    ] as const) {
      const at = `${BASE}/${path}`;
      const send = (code: "FORBIDDEN" | "NOT_FOUND", query: string) =>
        app({ block: refused(code), install: refused(code) }).request(
          `${at}?${query}`,
          { headers },
        );
      expect((await send("NOT_FOUND", "registry=npm")).status).toBe(400);
      expect((await send("FORBIDDEN", `${named(fields)}`)).status).toBe(403);
      expect((await send("NOT_FOUND", `${named(fields)}`)).status).toBe(404);
    }
  });
});

describe("letting a version in", () => {
  const allow = (service: Partial<PackageSecurityService>, body: unknown) =>
    app(service).request(`${BASE}/allowances`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("answers with what lets it in", async () => {
    const allowance = {
      id: crypto.randomUUID(),
      created_by: crypto.randomUUID(),
      created_at: "2026-12-24T00:00:00.000Z",
      expires_at: "2026-12-31T00:00:00.000Z",
    };
    const response = await allow({ allow: async () => allowance }, REFUSED);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(allowance);
  });

  test("refuses a body that names no reason or is too large, a caller who is no owner and a version not refused", async () => {
    expect((await allow({}, VERSION)).status).toBe(400);
    const large = { ...REFUSED, name: "n".repeat(2 * 1024 * 1024) };
    expect((await allow({}, large)).status).toBe(413);
    expect((await allow({ allow: refused("FORBIDDEN") }, REFUSED)).status).toBe(
      403,
    );
    expect((await allow({ allow: refused("NOT_FOUND") }, REFUSED)).status).toBe(
      404,
    );
  });
});

describe("refusing a version again", () => {
  const end = (
    service: Partial<PackageSecurityService>,
    id: string = crypto.randomUUID(),
  ) =>
    app(service).request(`${BASE}/allowances/${id}`, {
      method: "DELETE",
      headers,
    });

  test("answers with nothing", async () => {
    const ended: string[] = [];
    const id = crypto.randomUUID();
    const response = await end(
      { endAllowance: async (_caller, given) => void ended.push(given) },
      id,
    );
    expect(response.status).toBe(204);
    expect(ended).toEqual([id]);
  });

  test("refuses an id that is none, a caller who is no owner and one that lets nothing in", async () => {
    expect((await end({}, "not-an-id")).status).toBe(404);
    expect((await end({ endAllowance: refused("FORBIDDEN") })).status).toBe(
      403,
    );
    expect((await end({ endAllowance: refused("NOT_FOUND") })).status).toBe(
      404,
    );
  });
});
