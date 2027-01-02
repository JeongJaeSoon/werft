import { afterAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import { reportComponentAddresses } from "@werft-ai/db/component-addresses";
import {
  createPostgresEnvironmentBuildStore,
  createPostgresEnvironmentRunStore,
} from "@werft-ai/db/environments";
import * as schema from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { mint } from "@werft-ai/system";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret, unsaid } from "@werft-ai/testkit/secret-shapes";
import { drizzle } from "drizzle-orm/pglite";
import { createApiApp } from "../../app.ts";
import { routeEnvironmentWitnesses } from "../../egress/environment-witnesses.ts";
import {
  createComponentAddressHandler,
  routeComponentAddresses,
} from "../../installation/index.ts";
import { registerEnvironmentBuildRoutes } from "./environment-builds.ts";

const COMMIT = "c".repeat(40);
const PROXY = crypto.randomUUID();
const PROXY_TOKEN = crypto.randomUUID();
const WORKER = "10.0.0.9";
const MADE = {
  log: "ok",
  arch: "arm64",
  made: { sha256: "a".repeat(64), size: 9 },
};

let client: PGlite | undefined;
let db: Database;
let app: ReturnType<typeof createApiApp>;
let proxy: (path: string, body: object, token?: string) => Promise<Response>;

beforeEach(async () => {
  await client?.close();
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema });
  const runs = createPostgresEnvironmentRunStore(db);
  const logger = createLogger({ sinks: [] });
  app = createApiApp({
    registerInternalRoutes: (router) =>
      registerEnvironmentBuildRoutes(router, {
        runs,
        catalog: {
          repositories: {
            web: {
              url: "https://github.com/acme/web.git",
              branch: "main",
              auth: { kind: "github_app", registered: true },
            },
          },
        },
      }),
  });
  const listener = routeComponentAddresses(
    createComponentAddressHandler({
      record: (report) =>
        reportComponentAddresses(db, { component: "egress-proxy", ...report }),
      asked: runs.asked,
      logger,
      token: PROXY_TOKEN,
    }),
    routeEnvironmentWitnesses(
      { witnessed: runs.witnessed, logger, token: PROXY_TOKEN },
      async () => new Response(null, { status: 404 }),
    ),
  );
  proxy = (path, body, token = PROXY_TOKEN) =>
    listener(
      new Request(`http://api${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
});
afterAll(() => client?.close());

const reported = () =>
  proxy("/component-addresses", { instance: PROXY, addresses: [] });

const post = (path: string, token: string, body: object = {}) =>
  app.request(`/internal/worker/environment-build/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

async function started() {
  await reported();
  const builds = createPostgresEnvironmentBuildStore(db);
  const build = await builds.start(
    {
      workspaceId: crypto.randomUUID(),
      repositoryId: "web",
      plan: {
        commands: ["bun install"],
        env: { CI: "1" },
        tools: [],
        hash: "h",
      },
      commitSha: COMMIT,
      baseHash: "base",
      askedAt: null,
      wantedAt: new Date(),
      latest: null,
      secretNames: [],
    },
    { image: "worker", stops: 0 },
  );
  if (build === null) throw new Error("another one stands");
  return { id: build.id, nonce: await builds.issueNonce(build.id) };
}

const stateOf = async () =>
  (await db.select().from(schema.environmentBuilds))[0]?.state;

test("a preparation is kept once its worker is done and its proxy answered the question", async () => {
  const { id, nonce } = await started();
  const claim = await (await post("claim", nonce)).json();
  expect(claim).toMatchObject({
    object_key: `environments/${id}/files.tar.zst`,
    repository: { id: "web", branch: "main", commit: COMMIT },
    commands: ["bun install"],
    env: { CI: "1" },
  });
  const runs = createPostgresEnvironmentRunStore(db);
  await runs.bind(hashToken(claim.egress_trace_id), WORKER);
  expect((await post("fetched", claim.token)).status).toBe(200);
  expect((await reported()).status).toBe(204);
  expect((await post("finish", claim.token, MADE)).status).toBe(200);
  expect(await stateOf()).toBe("running");

  // Nobody is asked before every proxy has said that it runs.
  expect((await reported()).status).toBe(204);
  await db
    .update(schema.environmentBuilds)
    .set({ reportedAt: new Date(Date.now() - 20_000) });
  const question = await (await reported()).json();
  expect(question).toMatchObject({ environment: { id, client: WORKER } });
  const witness = {
    id,
    instance: PROXY,
    complete: true,
    hosts: [],
    refused: false,
  };
  const at = "/environment-witnesses";
  expect((await proxy(at, witness, claim.token)).status).toBe(401);
  expect((await proxy(at, { ...witness, hosts: "x" })).status).toBe(400);
  expect(await stateOf()).toBe("running");
  expect((await proxy(at, witness)).status).toBe(204);
  expect(await stateOf()).toBe("ready");
});

test("what its commands printed is kept without what looks like a secret", async () => {
  const { nonce } = await started();
  const claim = await (await post("claim", nonce)).json();
  const runs = createPostgresEnvironmentRunStore(db);
  await runs.bind(hashToken(claim.egress_trace_id), WORKER);
  await post("fetched", claim.token);
  const secret = fakeSecret("github-pat");
  const log = `signed in with ${secret}`;
  expect((await post("finish", claim.token, { ...MADE, log })).status).toBe(
    200,
  );
  const [build] = await db.select().from(schema.environmentBuilds);
  const kept = unsaid(build?.log ?? "", secret);
  expect(kept).toStartWith("signed in with ");
  expect(kept).not.toContain("still there");
});

test("the launch nonce claims once, and a session's token opens nothing here", async () => {
  const { nonce } = await started();
  const session = mint("runToken");
  for (const path of ["claim", "fetched"]) {
    expect((await post(path, session)).status).toBe(401);
  }
  expect((await post("finish", session, MADE)).status).toBe(401);
  expect((await post("claim", nonce)).status).toBe(200);
  expect((await post("claim", nonce)).status).toBe(401);
});
