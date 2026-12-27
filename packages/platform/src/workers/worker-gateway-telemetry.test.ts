import { describe, expect, test } from "bun:test";
import {
  bootstrapClaimResponseSchema,
  type ClaimTelemetry,
  nextInputResponseSchema,
  type TraceContentMode,
} from "@werft-ai/contracts";
import type { WorkerPendingStore } from "../sessions/ports/pending-requests.ts";
import { testBinding, testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type { ClaimTelemetrySource } from "./claim-telemetry.ts";
import type { WorkerUnitOfWork } from "./ports/worker-unit-of-work.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const catalog = testCatalog();

const binding = testBinding({
  sessionId: SESSION,
  attemptId: "att_1",
  costUsd: 0,
  providerTokens: 0,
  repository: null,
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
  leaseExpiresAt: new Date("2026-09-22T00:00:30Z"),
  leaseRemainingMs: 29_950,
  unmetered: false,
  ownerScope: "owner-a",
  restore: null,
  grants: [],
});

const scope = {
  session_id: SESSION,
  turn_id: null,
  attempt_id: "att_1",
  lease_epoch: 1,
  execution_generation: 1,
  auth_revision: 0,
};
const principal = {
  kind: "session",
  attemptId: "att_1",
  sessionId: SESSION,
  leaseEpoch: 1,
  executionGeneration: 1,
  authRevision: 0,
} as const;

type Attribution = Parameters<typeof createWorkerGateway>[0]["attribution"];

function build(
  telemetry: ClaimTelemetrySource | undefined,
  bound = binding,
  attribution?: Attribution,
  hideAsk?: Parameters<typeof createWorkerGateway>[0]["hideAsk"],
) {
  const work = {
    claimAtomic: async () => ({ outcome: "claimed", binding: bound }),
    recordLaunch: async () => {},
    nextInputAtomic: async (input: { now: Date }) => ({
      outcome: "ok",
      leaseExpiresAt: new Date(input.now.getTime() + 30_000),
      input: {
        turnId: "1",
        inputId: "7",
        message: "go",
        deliveryStartedAt: input.now,
        actorId: null,
        traceContext: null,
        memoryAccess: "off",
      },
    }),
  } as unknown as WorkerUnitOfWork;
  return createWorkerGateway({
    work,
    catalog,
    pending: {} as unknown as WorkerPendingStore,
    checkpoints: acceptAllCheckpoints,
    ...(telemetry === undefined ? {} : { telemetry }),
    ...(attribution === undefined ? {} : { attribution }),
    ...(hideAsk === undefined ? {} : { hideAsk }),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
      maxWaitMs: 0,
    },
  });
}

function claim(
  telemetry: ClaimTelemetrySource | undefined,
  bound = binding,
  attribution?: Attribution,
  hideAsk?: Parameters<typeof build>[3],
) {
  return build(telemetry, bound, attribution, hideAsk).bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce", nonce: "n" },
    },
  );
}

function source(mode: TraceContentMode | undefined): ClaimTelemetrySource {
  const on: ClaimTelemetry = {
    enabled: true,
    ingest_url: "http://api.internal:4319",
    content_mode: mode ?? "full",
    content_max_bytes: 32768,
    sampler: "traceidratio",
    sampler_arg: 0.5,
  };
  return {
    claim: async () => (mode === undefined ? { enabled: false } : on),
    contentMode: async () => mode,
  };
}

describe("claim telemetry", () => {
  test("a source that is off puts `enabled: false` in the claim", async () => {
    const response = await claim(source(undefined));
    expect(response.telemetry).toEqual({ enabled: false });
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("an enabled source puts its address, limits and sampler in the claim", async () => {
    const response = await claim(source("metadata"));
    expect(response.telemetry).toEqual({
      enabled: true,
      ingest_url: "http://api.internal:4319",
      content_mode: "metadata",
      content_max_bytes: 32768,
      sampler: "traceidratio",
      sampler_arg: 0.5,
    });
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("without a source the claim has no telemetry key, as before", async () => {
    expect("telemetry" in (await claim(undefined))).toBe(false);
  });
});

describe("claim engine_telemetry", () => {
  const sends = {
    ingest_url: "http://api.internal:4319",
    signals: ["logs" as const],
    include_content: false,
    metrics: null,
  };

  test("says what the session's engine is to send, and nothing while it is to send none", async () => {
    const asked: (string | undefined)[] = [];
    const from = (engine: ClaimTelemetrySource["engine"]) =>
      claim({ ...source(undefined), ...(engine && { engine }) });
    const response = await from((kind) => {
      asked.push(kind);
      return sends;
    });
    expect(asked).toEqual([binding.spec.runtime.kind]);
    expect(
      bootstrapClaimResponseSchema.parse(response).engine_telemetry,
    ).toEqual(sends);
    for (const without of [await from(() => undefined), await from(undefined)])
      expect("engine_telemetry" in without).toBe(false);
  });
});

describe("claim hide_ask", () => {
  test("says how the session's person asks for a hide, and is left out when that cannot be read", async () => {
    const hide = { locale: "ja", page: true, mention: true } as const;
    const asked: string[] = [];
    const response = await claim(
      undefined,
      binding,
      undefined,
      async (sessionId) => {
        asked.push(sessionId);
        return hide;
      },
    );
    expect(asked).toEqual([binding.sessionId]);
    expect(bootstrapClaimResponseSchema.parse(response).hide_ask).toEqual(hide);
    const unread = await claim(undefined, binding, undefined, async () => {
      throw new Error("the database is away");
    });
    expect("hide_ask" in unread).toBe(false);
  });
});

describe("claim launched_at", () => {
  test("carries when the launch was reserved and when it was claimed", async () => {
    const launchedAt = new Date("2026-09-22T00:00:01Z");
    const claimedAt = new Date("2026-09-22T00:00:02Z");
    const response = await claim(source("full"), {
      ...binding,
      launchedAt,
      claimedAt,
    });
    expect(response.launched_at).toBe(launchedAt.toISOString());
    expect(response.claimed_at).toBe(claimedAt.toISOString());
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });

  test("a binding without them sends no key on the wire, as before", async () => {
    const wire = JSON.parse(JSON.stringify(await claim(source("full"))));
    expect("launched_at" in wire).toBe(false);
    expect("claimed_at" in wire).toBe(false);
    expect(bootstrapClaimResponseSchema.safeParse(wire).success).toBe(true);
  });
});

describe("claim git beside the launch times", () => {
  test("a session with no attribution record still names its page for the trailer", async () => {
    const response = await claim(source("full"), binding, {
      store: {
        attribution: async () => null,
        githubLinkOf: async () => null,
      },
      consoleOrigin: "https://console.example",
    });
    expect(response.git).toEqual({
      co_author: null,
      session_url: `https://console.example/sessions/${SESSION}`,
    });
    expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(true);
  });
});

describe("nextInput content_mode", () => {
  const ask = async (telemetry: ClaimTelemetrySource | undefined) =>
    build(telemetry).nextInput(principal, scope);

  test("carries the mode the source resolves, every turn", async () => {
    const response = await ask(source("metadata"));
    expect(response.input?.content_mode).toBe("metadata");
    expect(nextInputResponseSchema.safeParse(response).success).toBe(true);
  });

  test("is left out while tracing is off or without a source", async () => {
    expect("content_mode" in ((await ask(source(undefined))).input ?? {})).toBe(
      false,
    );
    expect("content_mode" in ((await ask(undefined)).input ?? {})).toBe(false);
  });
});
