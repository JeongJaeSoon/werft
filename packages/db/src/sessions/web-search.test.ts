import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  egressDenials,
  providerConnections,
  sessions,
  workerCredentials,
  workspaces,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { sessionClaim } from "../testing/sessions.ts";
import {
  TEST_CONNECTION_ID,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { recordEgressDenial } from "./egress-denials.ts";

const OWNER = testCaller(crypto.randomUUID());
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

/** A session claimed in a workspace of these settings. */
async function claimedIn(
  settings: Record<string, unknown>,
  capabilities: Record<string, true> = {
    permission_rules: true,
    egress_start_bind: true,
  },
) {
  const workspaceId = crypto.randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: workspaceId, name: "w", settings });
  const claimed = await sessionClaim(db, gateway, OWNER, {
    capabilities,
    before: (sessionId) =>
      db
        .update(sessions)
        .set({ workspaceId })
        .where(eq(sessions.id, sessionId)),
  });
  if (!("runtime_config" in claimed.claimed)) {
    throw new Error("not claimed");
  }
  const config = claimed.claimed.runtime_config;
  const auth = config.provider.auth as { token?: string };
  if (auth.token === undefined) throw new Error("no provider token");
  return { ...claimed, workspaceId, config, providerToken: auth.token };
}

const grantOf = (token: string) =>
  gateway.authorizeEgress({ token, purpose: "provider" });

describe("[보안] a session's web search", () => {
  test("off in its workspace: the engine is told to leave the tool out and each model call's grant refuses it", async () => {
    const off = await claimedIn({ web_search: false });
    expect(off.config.disallowed_tools).toEqual(["WebSearch"]);
    expect((await grantOf(off.providerToken)).web_search).toEqual({
      off: true,
    });
  });

  test("a workspace with no web_search key, as one made from this release on, has it off", async () => {
    const fresh = await claimedIn({ web_fetch_preflight: true });
    expect(fresh.config.disallowed_tools).toEqual(["WebSearch"]);
    expect((await grantOf(fresh.providerToken)).web_search).toEqual({
      off: true,
    });
  });

  test("an older worker that cannot take tool rules is not sent them; each model call's grant still refuses the tool", async () => {
    const older = await claimedIn({ web_search: false }, {});
    expect(older.config.disallowed_tools).toBeUndefined();
    expect((await grantOf(older.providerToken)).web_search).toEqual({
      off: true,
    });
  });

  test("a session of no workspace keeps the tool, on the claim and on each grant", async () => {
    // Its agent is in a workspace: the session's own column decides.
    const claimed = await sessionClaim(db, gateway, OWNER, {
      capabilities: { permission_rules: true },
    });
    if (!("runtime_config" in claimed.claimed)) throw new Error("not claimed");
    const config = claimed.claimed.runtime_config;
    expect(config.disallowed_tools).toBeUndefined();
    const auth = config.provider.auth as { token?: string };
    expect((await grantOf(auth.token ?? "")).web_search).toBeUndefined();
  });

  test("on with no list: nothing is held", async () => {
    const on = await claimedIn({ web_search: true });
    expect(on.config.disallowed_tools).toBeUndefined();
    expect((await grantOf(on.providerToken)).web_search).toBeUndefined();
  });

  test("on with a list: the grant carries it; a list that does not read is none", async () => {
    const listed = await claimedIn({
      web_search: true,
      web_search_domains: { kind: "block", domains: ["spam.example.com"] },
    });
    expect((await grantOf(listed.providerToken)).web_search).toEqual({
      blocked_domains: ["spam.example.com"],
    });
    const unread = await claimedIn({
      web_search: true,
      web_search_domains: { kind: "both", domains: ["x.example.com"] },
    });
    expect((await grantOf(unread.providerToken)).web_search).toBeUndefined();
  });

  test("turned off after the claim: the next model call's grant refuses the tool", async () => {
    const running = await claimedIn({ web_search: true });
    await db
      .update(workspaces)
      .set({ settings: { web_search: false } })
      .where(eq(workspaces.id, running.workspaceId));
    expect((await grantOf(running.providerToken)).web_search).toEqual({
      off: true,
    });
  });
});

describe("[보안] a web_search_off refusal", () => {
  const hashOf = async (
    attemptId: string,
    purpose: "provider" | "egress_report",
  ) => {
    const [row] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, purpose),
        ),
      );
    if (!row) throw new Error(`no ${purpose} credential`);
    return row.tokenHash;
  };

  /** The session's provider connection, as the installation registered it. */
  const registerConnection = (endpoint: string) =>
    db
      .insert(providerConnections)
      .values({
        id: TEST_CONNECTION_ID,
        definition: {
          kind: "litellm",
          endpoint,
          auth: { kind: "api_key", stored: `connection:${TEST_CONNECTION_ID}` },
        },
        credentialSource: "stored",
        origin: "import",
      })
      .onConflictDoNothing();

  test("is kept on the session of the provider token that carried it, and on no other, under the connection's host whatever host was reported", async () => {
    await registerConnection("https://LiteLLM.invalid:8443/v1");
    const one = await claimedIn({ web_search: false });
    const other = await claimedIn({ web_search: false });
    const answer = await recordEgressDenial(db, {
      tokenHash: await hashOf(one.scope.attempt_id, "provider"),
      host: "attacker.example.com",
      port: 443,
      reason: "web_search_off",
    });
    expect(answer).toMatchObject({
      outcome: "recorded",
      sessionId: one.sessionId,
    });
    const rows = await db
      .select({
        sessionId: egressDenials.sessionId,
        host: egressDenials.host,
        port: egressDenials.port,
        reason: egressDenials.reason,
      })
      .from(egressDenials);
    expect(rows).toEqual([
      {
        sessionId: one.sessionId,
        host: "litellm.invalid",
        port: 8443,
        reason: "web_search_off",
      },
    ]);
    expect(rows.some((row) => row.sessionId === other.sessionId)).toBe(false);
  });

  test("a connection written as an IPv6 address over plain http is kept bare, on port 80", async () => {
    await registerConnection("http://[FD00::1]/v1");
    const one = await claimedIn({ web_search: false });
    await recordEgressDenial(db, {
      tokenHash: await hashOf(one.scope.attempt_id, "provider"),
      host: "attacker.example.com",
      port: 443,
      reason: "web_search_off",
    });
    expect(
      await db
        .select({ host: egressDenials.host, port: egressDenials.port })
        .from(egressDenials),
    ).toEqual([{ host: "fd00::1", port: 80 }]);
  });

  test("a session whose provider connection is not registered keeps no row", async () => {
    const one = await claimedIn({ web_search: false });
    expect(
      await recordEgressDenial(db, {
        tokenHash: await hashOf(one.scope.attempt_id, "provider"),
        host: "litellm.invalid",
        port: 443,
        reason: "web_search_off",
      }),
    ).toEqual({ outcome: "unbound" });
    expect(await db.select().from(egressDenials)).toEqual([]);
  });

  test("a provider token keeps no other refusal, and a report token no web_search_off", async () => {
    const one = await claimedIn({ web_search: false });
    const provider = await hashOf(one.scope.attempt_id, "provider");
    const report = await hashOf(one.scope.attempt_id, "egress_report");
    for (const why of [{}, { reason: "blocked" as const }]) {
      expect(
        (
          await recordEgressDenial(db, {
            tokenHash: provider,
            host: "example.com",
            port: 443,
            ...why,
          })
        ).outcome,
      ).toBe("invalid_token");
    }
    expect(
      (
        await recordEgressDenial(db, {
          tokenHash: report,
          host: "litellm.invalid",
          port: 443,
          reason: "web_search_off",
        })
      ).outcome,
    ).toBe("invalid_token");
    expect(await db.select().from(egressDenials)).toEqual([]);
  });
});
