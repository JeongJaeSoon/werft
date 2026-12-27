import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  appendEventsRequestSchema,
  EGRESS_DENIAL_REASONS,
  type EgressDenialReason,
  type RegisterPendingRequest,
  TOOL_AUDIT_BASIS_VALUES,
  type ToolAuditBasis,
  type ToolDecisionReport,
} from "@werft-ai/contracts";
import {
  SESSION_SIGNALS,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresApiConnectionRequests,
  createPostgresWorkerPendingStore,
  recordEgressDenial,
} from "./index.ts";
import * as schema from "./schema.ts";
import { events, sessionSignalWindows, workerCredentials } from "./schema.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * What adds to a session's count, by the path that keeps it: each refusal of
 * the egress proxy, a call auto mode blocked or that was not permitted, and
 * what the worker says it masked. A retry of any of them adds nothing.
 */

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

const NONE = { egress: 0, refused: 0, masked: 0 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
/** Whether the gateway finds no one to answer an approval. */
let noOne: boolean;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  noOne = false;
  gateway = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    noApprover: async () => (noOne ? { place: "scheduled" } : null),
  });
});

afterEach(async () => {
  await client.close();
});

type Running = Awaited<ReturnType<typeof running>>;

async function running() {
  const worker = await claimedSession(db, gateway, await newWorkspaceAdmin(db));
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return {
    ...worker,
    scope: { ...worker.scope, turn_id: next.input.turn_id },
  };
}

const counts = async ({ sessionId }: Running) => {
  const [row] = await db
    .select({
      egress: sessionSignalWindows.egress,
      refused: sessionSignalWindows.refused,
      masked: sessionSignalWindows.masked,
    })
    .from(sessionSignalWindows)
    .where(eq(sessionSignalWindows.sessionId, sessionId));
  return row ?? NONE;
};

const append = (
  run: Running,
  sequences: number[],
  options: { masked?: number; decisions?: ToolDecisionReport[] } = {},
) =>
  gateway.appendEvents(
    run.principal,
    appendEventsRequestSchema.parse({
      ...run.scope,
      batch_key: `${run.scope.attempt_id}:${sequences[0]}-${sequences.at(-1)}`,
      events: sequences.map((source_sequence) => ({
        event: "status",
        data: { phase: "running" },
        occurred_at: "2026-01-01T00:00:00.000Z",
        source_sequence,
        ...(options.masked === undefined
          ? {}
          : { masked_secrets: options.masked }),
      })),
      ...(options.decisions === undefined
        ? {}
        : { tool_decisions: options.decisions }),
    }),
  );

const decided = (key: string, basis: ToolAuditBasis): ToolDecisionReport =>
  ({
    call_key: `t:${key}`,
    tool_name: "WebFetch",
    tool_use_id: key,
    input_sha256: "a".repeat(64),
    input_bytes: 2,
    decision: "deny",
    basis,
  }) as ToolDecisionReport;

describe("a call that was refused", () => {
  test("counts once when it was not permitted, and its resend and what else the audit holds do not", async () => {
    const run = await running();
    const batch = { decisions: [decided("toolu_a", "not_permitted")] };
    await append(run, [1], batch);
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
    await append(run, [1], batch);
    await append(run, [2], batch);
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
    await append(run, [3], {
      decisions: [
        decided("toolu_b", "hook_deny"),
        decided("toolu_c", "not_permitted"),
        decided("toolu_d", "not_permitted"),
      ],
    });
    expect(await counts(run)).toEqual({ ...NONE, refused: 3 });
  });

  // Every basis a call is audited under, and whether it counts. One added to
  // the list has to be weighed here too.
  const COUNTED = {
    trusted_tool: false,
    permission_mode: false,
    sandbox_boundary: false,
    memory_read: false,
    approval: false,
    session_approval: false,
    not_permitted: true,
    // An installation's own rule, and what a person or the clock refused. A
    // call auto mode blocked comes under the first too, marked as such.
    hook_deny: false,
    approval_denied: false,
    approval_expired: false,
    approval_cancelled: false,
    engine_internal: false,
    unreported: false,
    approval_unverified: false,
    // One auto mode blocked is counted as its request is registered.
    approval_asked: false,
  } as const satisfies Record<ToolAuditBasis, boolean>;

  test("only the not permitted basis counts, of every one there is", async () => {
    expect(Object.keys(COUNTED).sort()).toEqual(
      [...TOOL_AUDIT_BASIS_VALUES].sort(),
    );
    const run = await running();
    let sequence = 0;
    for (const [basis, counted] of Object.entries(COUNTED)) {
      const before = (await counts(run)).refused;
      sequence += 1;
      // The platform's own bases are ones no worker may report.
      const sent = await append(run, [sequence], {
        decisions: [decided(`toolu_${basis}`, basis as ToolAuditBasis)],
      }).then(
        () => true,
        () => false,
      );
      expect([basis, sent && (await counts(run)).refused > before]).toEqual([
        basis,
        counted,
      ]);
    }
  });

  const register = (
    run: Running,
    requestId: string,
    request: Partial<RegisterPendingRequest["request"]> = {},
  ) =>
    gateway
      .registerPending(run.principal, {
        ...run.scope,
        request_id: requestId,
        input_hash: "b".repeat(64),
        request: {
          kind: "permission",
          tool: "Bash",
          input: { command: "ls" },
          ...request,
        } as RegisterPendingRequest["request"],
      })
      .catch((error: unknown) => error);
  const blocked = {
    classifier: { verdict: "blocked" as const, reason: "Reads elsewhere" },
  };

  test("counts once when auto mode blocked it, asked again or not", async () => {
    const run = await running();
    await register(run, "toolu_a", blocked);
    await register(run, "toolu_a", blocked);
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
    // One the check gave no verdict on, and one no check refused.
    await register(run, "toolu_b", {
      classifier: { verdict: "unavailable", reason: "No answer" },
    });
    await register(run, "toolu_c");
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
  });

  /** As a worker reports a call auto mode blocked with no person asked. */
  const blockedReport = (key: string): ToolDecisionReport => ({
    ...decided(key, "hook_deny"),
    classifier_blocked: true,
  });

  test("counts once each when auto mode blocked it, whether no person was asked or one was, and whatever they answered", async () => {
    const run = await running();
    await append(run, [1], { decisions: [blockedReport("toolu_a")] });
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
    await append(run, [2], { decisions: [blockedReport("toolu_b")] });
    expect(await counts(run)).toEqual({ ...NONE, refused: 2 });
    // The third goes to a person, and then the audit says how it ended.
    await register(run, "toolu_c", blocked);
    expect(await counts(run)).toEqual({ ...NONE, refused: 3 });
    await append(run, [3], {
      decisions: [
        decided("toolu_c", "approval_denied"),
        decided("toolu_d", "approval_expired"),
        decided("toolu_e", "hook_deny"),
      ],
    });
    expect(await counts(run)).toEqual({ ...NONE, refused: 3 });
  });

  test("adds nothing when the report of a call auto mode blocked is sent again", async () => {
    const run = await running();
    const batch = {
      decisions: [blockedReport("toolu_a"), blockedReport("toolu_a")],
    };
    await append(run, [1], batch);
    await append(run, [1], batch);
    await append(run, [2], batch);
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
  });

  test("counts once when auto mode blocked it and no one can answer", async () => {
    const run = await running();
    noOne = true;
    await register(run, "toolu_a", blocked);
    await register(run, "toolu_a", blocked);
    await register(run, "toolu_b");
    expect(await counts(run)).toEqual({ ...NONE, refused: 1 });
  });
});

describe("what the worker masked", () => {
  test("is added up once, and is no part of the event kept", async () => {
    const run = await running();
    await append(run, [1, 2], { masked: 3 });
    await append(run, [1, 2], { masked: 3 });
    await append(run, [3]);
    expect(await counts(run)).toEqual({ ...NONE, masked: 6 });
    const kept = await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, run.sessionId));
    expect(JSON.stringify(kept)).toContain("running");
    expect(JSON.stringify(kept)).not.toContain("masked_secrets");
  });
});

describe("what the egress proxy refused", () => {
  test("counts each time, whatever the reason, and a report under no live token does not", async () => {
    const run = await running();
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, run.scope.attempt_id),
          eq(workerCredentials.purpose, "egress_report"),
        ),
      );
    if (!credential) throw new Error("no egress report credential");
    const report = (
      reason: Exclude<EgressDenialReason, "not_listed"> | undefined,
      tokenHash = credential.tokenHash,
    ) =>
      recordEgressDenial(db, {
        tokenHash,
        host: "example.com",
        port: 443,
        reason,
      });
    // An address on no list is reported with no reason.
    let reported = 0;
    for (const reason of EGRESS_DENIAL_REASONS) {
      // Kept under the model connection's host, and this session has none.
      if (reason === "web_search_off") continue;
      for (let time = 0; time < 2; time += 1) {
        await report(reason === "not_listed" ? undefined : reason);
        reported += 1;
        expect([reason, await counts(run)]).toEqual([
          reason,
          { ...NONE, egress: reported },
        ]);
      }
    }
    const before = await counts(run);
    await report(undefined, randomBytes(32));
    expect(await counts(run)).toEqual(before);
  });
});

describe("what the server refused on an API connection or at the GitHub API", () => {
  test("is one signal in each five seconds from an address's first, whatever the reason and method, though every call is counted on its row", async () => {
    const run = await running();
    const store = createPostgresApiConnectionRequests(db, () => {
      throw new Error("no key is read for a refusal");
    });
    const caller = {
      sessionId: run.sessionId,
      attemptId: run.scope.attempt_id,
      turnId: null,
    } as Parameters<typeof store.refused>[0];
    const refuse = (host: string, reason: string, method = "POST") =>
      store.refused(caller, {
        host,
        port: 443,
        reason,
        method,
      } as Parameters<typeof store.refused>[1]);
    /** Everything kept so far, `seconds` older. */
    const age = (seconds: number) =>
      client.query(
        "UPDATE egress_denials SET created_at = created_at - make_interval(secs => $1), first_at = first_at - make_interval(secs => $1), last_at = last_at - make_interval(secs => $1)",
        [seconds],
      );
    for (let time = 0; time < 10; time += 1) {
      await refuse("api.github.com", "github_api_only");
    }
    await refuse("api.github.com", "method", "DELETE");
    expect(await counts(run)).toEqual({ ...NONE, egress: 1 });
    await refuse("api.example.com", "method");
    expect(await counts(run)).toEqual({ ...NONE, egress: 2 });
    await age(5);
    await refuse("api.github.com", "github_api_only");
    await refuse("api.github.com", "github_api_only");
    expect(await counts(run)).toEqual({ ...NONE, egress: 3 });
    // Nothing that is refused is left off the session's own list.
    const kept = await client.query<{ host: string; count: number }>(
      "SELECT host, sum(count)::int AS count FROM egress_denials GROUP BY host ORDER BY host",
    );
    expect(kept.rows).toEqual([
      { host: "api.example.com", count: 1 },
      { host: "api.github.com", count: 13 },
    ]);
  });
});

test("the kinds counted are the columns of the window, each of them", () => {
  const {
    sessionId: _session,
    openedAt: _opened,
    ...kinds
  } = sessionSignalWindows;
  for (const signal of SESSION_SIGNALS) expect(kinds).toHaveProperty(signal);
  expect(Object.keys(NONE).sort()).toEqual([...SESSION_SIGNALS].sort());
});
