import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { ALLOWED_BY_PUBLIC_WEB_READ } from "@werft-ai/contracts";
import {
  createEgressForwardService,
  egressClientAddressOf,
  egressHostOf,
  egressWildcardOf,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { entryRulesOf, judgeEntryRequest } from "@werft-ai/system/entry-rules";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { agentIdOfRelease } from "../agents/index.ts";
import * as schema from "../schema.ts";
import { agents, sessions, workerCredentials, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "./egress-destinations.ts";
import { createPostgresEgressForwardRead } from "./egress-forward.ts";
import { createPostgresEgressForwardBinding } from "./egress-token-address.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";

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

const HOST = "docs.example.com";
const READ_ONLY = {
  kind: "allow" as const,
  methods: ["GET", "HEAD", "OPTIONS"],
  pathPatterns: [],
};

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

/** A claimed attempt of its agent's workspace, and its `egress_report` token. */
async function asking() {
  const worker = await claimedSession(db, gateway, OWNER, {});
  const [agent] = await db
    .select({ id: agents.id, workspaceId: agents.workspaceId })
    .from(sessions)
    .innerJoin(agents, eq(agents.id, agentIdOfRelease(sessions.agentReleaseId)))
    .where(eq(sessions.id, worker.sessionId));
  if (!agent) throw new Error("the session has no agent");
  await db
    .update(sessions)
    .set({ workspaceId: agent.workspaceId })
    .where(eq(sessions.id, worker.sessionId));
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, worker.scope.attempt_id),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  if (!credential) throw new Error("no egress_report credential");
  const { tokenHash } = credential;
  const read = createPostgresEgressForwardRead(db);
  return {
    workspaceId: agent.workspaceId,
    agentId: agent.id,
    tokenHash,
    find: (host = HOST, port = 443, entryRules = true) =>
      read.find({ tokenHash, host, port, entryRules }),
  };
}

const workspaceOn = (workspaceId: string, on = true) =>
  db
    .update(workspaces)
    .set({ settings: { public_web_read: on } as never })
    .where(eq(workspaces.id, workspaceId));

const agentOn = (agentId: string) =>
  db.update(agents).set({ publicWebRead: true }).where(eq(agents.id, agentId));

async function entry(
  workspaceId: string,
  values: {
    kind?: "allow" | "block";
    methods?: ("GET" | "HEAD" | "POST" | "OPTIONS")[];
    pathPatterns?: string[];
  },
) {
  await insertEgressBundleEntries(db, [
    {
      id: crypto.randomUUID(),
      bundleId: await placedBundle(db, workspaceId, null),
      workspaceId,
      host: HOST,
      port: 443,
      network: values.kind === "block" ? null : "public",
      ...values,
    },
  ]);
}

const opened = {
  outcome: "listed" as const,
  network: "public" as const,
  allowedBy: ALLOWED_BY_PUBLIC_WEB_READ,
};

describe("public web read of an address no allowed address lists", () => {
  test.each([
    ["agent", (ids: { agentId: string }) => agentOn(ids.agentId)],
    [
      "workspace",
      (ids: { workspaceId: string }) => workspaceOn(ids.workspaceId),
    ],
  ])(
    "off it is unlisted, turned on for the %s it opens read-only",
    async (_unit, on) => {
      const asked = await asking();
      expect(await asked.find()).toEqual({ outcome: "unlisted" });
      await on(asked);
      expect(await asked.find()).toEqual({
        ...opened,
        workspaceId: asked.workspaceId,
        rules: [READ_ONLY],
      });
    },
  );

  test("the workspace's switch stored as off opens nothing", async () => {
    const { workspaceId, find } = await asking();
    await workspaceOn(workspaceId, false);
    expect(await find()).toEqual({ outcome: "unlisted" });
  });

  test("another agent's or workspace's switch opens nothing here", async () => {
    const mine = await asking();
    const [row] = await db
      .select()
      .from(agents)
      .where(eq(agents.id, mine.agentId));
    if (!row) throw new Error("the agent is gone");
    const otherAgent = await fixtureAgent(db, {
      id: crypto.randomUUID(),
      workspaceId: row.workspaceId,
      slug: "another",
      name: "another",
      managingTeamId: row.managingTeamId,
    });
    const elsewhere = crypto.randomUUID();
    await db.insert(workspaces).values({
      id: elsewhere,
      slug: `other-${elsewhere.slice(0, 8)}`,
      name: "other",
    });
    await workspaceOn(elsewhere);
    await agentOn(otherAgent);
    expect(await mine.find()).toEqual({ outcome: "unlisted" });
  });

  test("a proxy that holds no methods is told the address is unlisted", async () => {
    const { workspaceId, find } = await asking();
    await workspaceOn(workspaceId);
    expect(await find(HOST, 443, false)).toEqual({ outcome: "unlisted" });
  });

  test.each(["93.184.216.34", "2606:4700::1111"])(
    "an address written as the IP %s stays unlisted",
    async (host) => {
      const { workspaceId, find } = await asking();
      await workspaceOn(workspaceId);
      expect(await find(host)).toEqual({ outcome: "unlisted" });
    },
  );

  test("a block of the whole address still shuts it", async () => {
    const { workspaceId, find } = await asking();
    await workspaceOn(workspaceId);
    await entry(workspaceId, { kind: "block" });
    expect(await find()).toEqual({ outcome: "unlisted", blocked: true });
  });

  test("a block of some methods or paths holds beside the read-only opening", async () => {
    const { workspaceId, find } = await asking();
    await workspaceOn(workspaceId);
    // Past the store's one way in, as a later image would write it.
    await db.insert(schema.egressBundleEntries).values({
      id: crypto.randomUUID(),
      bundleId: await placedBundle(db, workspaceId, null),
      workspaceId,
      host: HOST,
      port: 443,
      network: null,
      kind: "block",
      pathPatterns: ["^/admin"],
    });
    expect(await find()).toEqual({
      ...opened,
      workspaceId,
      rules: [
        READ_ONLY,
        { kind: "block", methods: null, pathPatterns: ["^/admin"] },
      ],
    });
  });

  test("an address with an allow of its own is judged by its entries alone", async () => {
    const { workspaceId, find } = await asking();
    await workspaceOn(workspaceId);
    await entry(workspaceId, { methods: ["POST"] });
    expect(await find()).toEqual({
      outcome: "listed",
      workspaceId,
      network: "public",
      rules: [{ kind: "allow", methods: ["POST"], pathPatterns: [] }],
    });
  });
});

describe("the proxy's question while public web read is on", () => {
  async function answering(options: { credentialRoute?: boolean } = {}) {
    const asked = await asking();
    await workspaceOn(asked.workspaceId);
    const recorded: unknown[] = [];
    const service = createEgressForwardService({
      read: createPostgresEgressForwardRead(db),
      binding: createPostgresEgressForwardBinding(db),
      mark: createPostgresEgressForwardMark(db),
      recordAccess: async (access) => {
        recorded.push(access);
      },
      shownElsewhere: () => {},
      credentialRoute: async () => options.credentialRoute === true,
      modelEndpoint: async () => false,
      credentialHosts: async () => [],
      installationHosts: async () => ["db.internal"],
      recordDenial: async () => {},
      recordFailed: () => {},
    });
    const client = egressClientAddressOf("10.0.3.2");
    if (client === null) throw new Error("no peer");
    await service.start({ tokenHash: asked.tokenHash, client });
    const answer = async (host: string) => {
      const outcome = await service.answer({
        tokenHash: asked.tokenHash,
        host,
        port: 443,
        client,
        entryRules: true,
      });
      if (outcome.kind !== "answer") throw new Error("not judged");
      return outcome.answer;
    };
    return { answer, recorded };
  }

  test("an allow is public, read-only and recorded as public web read's", async () => {
    const { answer, recorded } = await answering();
    expect(await answer(HOST)).toEqual({
      decision: "allow",
      network: "public",
      deny: ["db.internal"],
      credential_hosts: [],
      web_read: true,
      rules: [
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          path_patterns: [],
        },
      ],
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        host: HOST,
        allowedBy: ALLOWED_BY_PUBLIC_WEB_READ,
      }),
    ]);
  });

  // No package age check sits on this path; the switch's warning says so.
  test("a package redirect host opens for GET and not for POST", async () => {
    await db.insert(schema.installationConfig).values({
      key: "packages_redirect_hosts",
      value: [`${HOST}:443`],
    });
    const { answer } = await answering();
    const granted = await answer(HOST);
    if (granted.decision !== "allow") throw new Error("not opened");
    const rules = entryRulesOf(granted.rules);
    if (rules === null) throw new Error("no rules");
    const judged = (method: string) =>
      judgeEntryRequest(rules, {
        methods: [method],
        path: "/pkg.tgz",
        rawPath: "/pkg.tgz",
      });
    expect(judged("GET")).toEqual({ pass: true });
    expect(judged("POST")).toEqual({ pass: false, reason: "method" });
  });

  test("a credential route's address stays shut", async () => {
    const { answer } = await answering({ credentialRoute: true });
    expect(await answer(HOST)).toEqual({
      decision: "deny",
      reason: "credential_route",
    });
  });

  test.each([
    "93.184.216.34",
    "93.184.216.34.",
    "1572395042",
    "0x5db8d822",
    "93.184.55330",
    "0135.0270.0330.042",
    "2606:4700::1111",
    "[2606:4700::1111]",
    "::ffff:93.184.216.34",
  ])("the IP address spelled %s is not opened", async (host) => {
    const { answer } = await answering();
    expect(await answer(host)).toEqual({
      decision: "deny",
      reason: "not_listed",
    });
  });

  test("no allowed address can be saved under the mark's value", () => {
    expect(egressHostOf(ALLOWED_BY_PUBLIC_WEB_READ)).toBeNull();
    expect(egressWildcardOf(ALLOWED_BY_PUBLIC_WEB_READ)).toBeNull();
  });
});
