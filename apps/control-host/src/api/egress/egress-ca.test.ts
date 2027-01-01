import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  type EgressCaStatus,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import type * as schema from "@werft-ai/db";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresEgressCaStore,
  memberships,
  users,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createEgressCaService,
  SecretKey,
  SessionServiceError,
  signEgressLeaf,
} from "@werft-ai/platform";
import { openTools } from "@werft-ai/platform/testing/session-tools";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { errorOf } from "../../testing/api-error.ts";
import { recordingLogger } from "../../testing/listener-refusal.ts";
import { fakeWebSessions } from "../../testing/web-session.ts";
import { MasterKeyError } from "../../wiring/secret-box.ts";
import { createApiApp } from "../app.ts";
import { egressDestinationRoutes } from "./egress-destination-routes.ts";
import { routeEgressReports } from "./egress-forward.ts";
import { createEgressLeafHandler, EGRESS_LEAF_PATH } from "./egress-leaf.ts";

// The certificate authority over the real policy and store. Every test
// hands the master key in: none reads this process's settings.

const BEARER = randomBytes(24).toString("hex");
const PATH = "/v1/workspace/egress-ca";

let pool: PGlite;
let db: schema.Database;
let key: SecretKey;
let authorization: AuthorizationPolicy;
let ws: string;
const people = { owner: "", member: "" };

const egressCaStoreOf = (on: schema.Database, box: SecretKey) =>
  createPostgresEgressCaStore(on, () => box);

const noKey = (): SecretKey => {
  throw new MasterKeyError("master_key_missing", "the master key is required");
};

function caller(role: WorkspaceRole, surface: "web" | "api" = "web"): Caller {
  return callerFor(
    {
      kind: "user",
      id: role === "member" ? people.member : people.owner,
      workspace_id: ws,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: surface },
    crypto.randomUUID(),
  );
}

async function refusal(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return {
      code: error.code,
      reason: (error.details as { reason_code?: string } | null)?.reason_code,
    };
  }
  throw new Error("not refused");
}

const rowCount = async () =>
  (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM egress_cas"))
    .rows[0]?.n ?? -1;

const leafQuestion = (host = "api.example.com") => ({
  host,
  public_key: generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64"),
});

const askLeaf = (body: unknown) =>
  new Request(`http://authorizer.internal${EGRESS_LEAF_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${BEARER}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  pool = await migratedPGlite();
  db = drizzle(pool, { schema: tables }) as unknown as schema.Database;
  key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
  ws = crypto.randomUUID();
  people.owner = crypto.randomUUID();
  people.member = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: "egress", name: "egress" });
  for (const role of ["owner", "member"] as const) {
    await db.insert(users).values({
      id: people[role],
      email: `${role}@example.com`,
      displayName: role,
    });
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId: people[role], role });
  }
  authorization = createAuthorizationPolicy({
    identity: createDatabaseIdentityReader(db),
    agents: createDatabaseAgentAuthority(db),
    decisions: createPostgresDecisionLog(db),
  });
});

afterEach(async () => {
  await pool.close();
});

describe("the master key behind the authority", () => {
  test("[보안] a key that cannot be loaded fails the first use closed: no authority, no leaf, no rotation, and the proxy reads 503", async () => {
    const store = createPostgresEgressCaStore(db, noKey);
    for (const use of [
      () => store.trusted(),
      () =>
        signEgressLeaf(store, {
          host: "api.example.com",
          publicKey: Buffer.from(leafQuestion().public_key, "base64"),
        }),
    ]) {
      expect(await use().catch((error: unknown) => error)).toBeInstanceOf(
        MasterKeyError,
      );
    }
    const service = createEgressCaService({ authorization, store });
    for (const mode of ["staged", "now"] as const) {
      expect(
        await service
          .rotate(caller("owner"), { mode })
          .catch((error: unknown) => error),
      ).toBeInstanceOf(MasterKeyError);
    }
    const { logger, records } = recordingLogger();
    const response = await createEgressLeafHandler({
      sign: (input) => signEgressLeaf(store, input),
      logger,
      token: BEARER,
    })(askLeaf(leafQuestion()));
    expect([response.status, response.headers.get("retry-after")]).toEqual([
      503,
      "1",
    ]);
    const said = records.find((record) => record.message === "Leaf not signed");
    expect([said?.fields, said?.error?.message]).toEqual([
      { host: "api.example.com" },
      "the master key is required",
    ]);
    expect(await rowCount()).toBe(0);
  });

  test("the authority opens under the key it was made with, and under no other", async () => {
    const store = egressCaStoreOf(db, key);
    expect((await store.trusted()).map((record) => record.state)).toEqual([
      "current",
    ]);
    const leaf = await signEgressLeaf(egressCaStoreOf(db, key), {
      host: "api.example.com",
      publicKey: Buffer.from(leafQuestion().public_key, "base64"),
    });
    expect(leaf).not.toBeNull();
    const other = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
    expect(
      await egressCaStoreOf(db, other)
        .signLeaf({
          host: "api.example.com",
          subjectSpki: Buffer.from(leafQuestion().public_key, "base64"),
        })
        .then(
          () => "signed",
          () => "refused",
        ),
    ).toBe("refused");
  });
});

describe("who reads and rotates the authority", () => {
  const service = () =>
    createEgressCaService({ authorization, store: egressCaStoreOf(db, key) });

  test("[보안] a member, and an owner outside a console session, are refused both ways and nothing is made", async () => {
    for (const [who, reason] of [
      // The policy's own refusal, then the service's: the policy allows an
      // owner on any surface, so only the console check stands in the way.
      [caller("member"), "role"],
      [caller("owner", "api"), "web_session_required"],
    ] as const) {
      expect(await refusal(service().status(who))).toEqual({
        code: "FORBIDDEN",
        reason,
      });
      for (const mode of ["staged", "now"] as const) {
        expect(await refusal(service().rotate(who, { mode }))).toEqual({
          code: "FORBIDDEN",
          reason,
        });
      }
    }
    expect(await rowCount()).toBe(0);
  });

  test("an owner reads an empty status before the first authority, and reading makes none", async () => {
    expect(await service().status(caller("owner"))).toEqual({
      items: [],
      waiting: false,
    });
    expect(await rowCount()).toBe(0);
  });

  test("[보안] the status holds public certificates only: nothing of it opens as a private key", async () => {
    const rotated = await service().rotate(caller("owner"), { mode: "staged" });
    const status = await service().status(caller("owner"));
    expect(status.items.map((item) => item.state)).toEqual(["current"]);
    const [item] = status.items;
    if (!item) throw new Error("no authority");
    const certificate = new X509Certificate(item.certificate);
    expect(certificate.ca).toBe(true);
    expect(certificate.fingerprint256.replaceAll(":", "").toLowerCase()).toBe(
      item.fingerprint,
    );
    expect(new Date(item.expires_at).getTime()).toBe(
      new Date(certificate.validTo).getTime(),
    );
    expect(Object.keys(item).sort()).toEqual([
      "certificate",
      "created_at",
      "expires_at",
      "fingerprint",
      "id",
      "state",
      "trusted_until",
    ]);
    expect(JSON.stringify([status, rotated])).not.toContain("PRIVATE KEY");
    const { rows } = await pool.query<{ operation: string; result: unknown }>(
      "SELECT operation, result FROM receipts WHERE id = $1",
      [rotated.receipt_id],
    );
    expect(rows).toEqual([
      {
        operation: "create_egress_ca",
        result: { current: { id: item.id, fingerprint: item.fingerprint } },
      },
    ]);
  });

  test("a staged rotation, then the status read with no run open: the new authority is in place and the old one retired", async () => {
    await service().rotate(caller("owner"), { mode: "staged" });
    const staged = await service().rotate(caller("owner"), { mode: "staged" });
    expect(staged.items.map((item) => item.state)).toEqual(["current", "next"]);
    expect(staged.waiting).toBe(false);
    const status = await service().status(caller("owner"));
    expect(
      status.items.map((item) => [item.state, item.trusted_until !== null]),
    ).toEqual([
      ["current", false],
      ["retired", true],
    ]);
    expect(status.items[0]?.id).toBe(staged.items[1]?.id);
  });

  test("what the store refuses keeps its code: a rotation already waiting is 409, a person who lost the role 403", async () => {
    const store = egressCaStoreOf(db, key);
    for (const [outcome, expected] of [
      [
        "rotation_pending",
        { code: "REVISION_CONFLICT", reason: "rotation_pending" },
      ],
      ["actor_inactive", { code: "FORBIDDEN", reason: undefined }],
    ] as const) {
      const refusing = createEgressCaService({
        authorization,
        store: { ...store, rotate: async () => ({ outcome }) },
      });
      expect(
        await refusal(refusing.rotate(caller("owner"), { mode: "staged" })),
      ).toEqual(expected);
    }
  });
});

describe("the routes as the server registers them", () => {
  const routes = () =>
    egressDestinationRoutes({
      db,
      authorization,
      network: async () => ({ network: "public" }),
      objectStoreUrl: null,
      redirectHosts: async () => [],
      secretKey: key,
    });

  function app() {
    const web = fakeWebSessions(ws);
    const api = createApiApp({
      identity: web.identity,
      keyStore: web.keyStore,
      registerRoutes: routes(),
    });
    return { web, api };
  }

  test("an owner's console session rotates and reads; a member's and an API key's are 403", async () => {
    const { web, api } = app();
    const asAdmin = {
      Cookie: web.cookieFor("owner", { userId: people.owner }),
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      "Content-Type": "application/json",
    };
    const rotated = await api.request(`${PATH}/rotate`, {
      method: "POST",
      headers: asAdmin,
      body: JSON.stringify({ mode: "staged" }),
    });
    expect(rotated.status).toBe(200);
    const read = await api.request(PATH, { headers: asAdmin });
    expect(read.status).toBe(200);
    const status = (await read.json()) as EgressCaStatus;
    expect(status.items.map((item) => item.state)).toEqual(["current"]);

    for (const headers of [
      {
        Cookie: web.cookieFor("member", { userId: people.member }),
        [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
      },
      { Authorization: `Bearer ${web.key.plaintext}` },
    ]) {
      const refused = await api.request(PATH, { headers });
      expect(refused.status).toBe(403);
      expect((await errorOf(refused)).code).toBe("FORBIDDEN");
      const write = await api.request(`${PATH}/rotate`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "now" }),
      });
      expect(write.status).toBe(403);
    }
    expect(await rowCount()).toBe(1);
  });

  test("the authorizer's listener answers /leaf with a leaf the authority signed, and passes every other path on", async () => {
    const { logger } = recordingLogger();
    const listener = routeEgressReports(
      {
        db,
        logger,
        token: BEARER,
        installationHosts: async () => [],
        objectStoreUrl: null,
        secretKey: key,
        tools: openTools,
        github: {},
      },
      async () => new Response("rest", { status: 418 }),
    );
    const question = leafQuestion();
    const response = await listener(askLeaf(question));
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      certificate: string;
      not_after: string;
    };
    expect(Object.keys(answer).sort()).toEqual(["certificate", "not_after"]);
    const leaf = new X509Certificate(Buffer.from(answer.certificate, "base64"));
    const [authority] = await egressCaStoreOf(db, key).trusted();
    if (!authority) throw new Error("no authority");
    expect(
      leaf.verify(new X509Certificate(authority.certificate).publicKey),
    ).toBe(true);
    expect(leaf.subjectAltName).toBe("DNS:api.example.com");
    expect(new Date(answer.not_after).getTime()).toBe(
      new Date(leaf.validTo).getTime(),
    );
    expect(
      Buffer.from(
        leaf.publicKey.export({ format: "der", type: "spki" }),
      ).toString("base64"),
    ).toBe(question.public_key);

    // A wildcard, an address and another spelling of the name sign nothing.
    for (const host of [
      "*.example.com",
      "10.0.0.5",
      "API.example.com",
      "a..b",
    ]) {
      expect([
        host,
        (await listener(askLeaf(leafQuestion(host)))).status,
      ]).toEqual([host, 400]);
    }
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" })
      .publicKey.export({ format: "der", type: "spki" })
      .toString("base64");
    expect(
      (await listener(askLeaf({ host: "api.example.com", public_key: p384 })))
        .status,
    ).toBe(400);

    const elsewhere = await listener(
      new Request("http://authorizer.internal/authorize", { method: "POST" }),
    );
    expect([elsewhere.status, await elsewhere.text()]).toEqual([418, "rest"]);
  });
});
