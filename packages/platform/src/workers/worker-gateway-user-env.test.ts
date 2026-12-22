import { describe, expect, test } from "bun:test";
import { bootstrapClaimResponseSchema } from "@werft-ai/contracts";
import type { WorkerPendingStore } from "../sessions/ports/pending-requests.ts";
import { testBinding, testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import { storableLegacyConfig } from "./legacy-runtime-configs.ts";
import type {
  ClaimInput,
  ClaimResult,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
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

function claimWith(
  result: ClaimResult,
  capabilities?: { user_env: true },
): { claim: Promise<unknown>; asked: ClaimInput[] } {
  const asked: ClaimInput[] = [];
  const work = new Proxy(
    {
      claimAtomic: async (input: ClaimInput) => {
        asked.push(input);
        return result;
      },
      recordLaunch: async () => {},
    },
    {
      get(target, key) {
        if (key in target) return target[key as keyof typeof target];
        return () => {
          throw new Error(`not reached: ${String(key)}`);
        };
      },
    },
  ) as unknown as WorkerUnitOfWork;
  const gateway = createWorkerGateway({
    work,
    catalog,
    pending: {} as unknown as WorkerPendingStore,
    checkpoints: acceptAllCheckpoints,
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  const claim = gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(capabilities === undefined ? {} : { capabilities }),
      execution_id: "e",
      execution_generation: 1,
      credential: { kind: "launch_nonce", nonce: "n" },
    },
  );
  return { claim, asked };
}

describe("retired user variables in the claim, across worker versions", () => {
  test("user_env is taken and decides nothing: the store is not told of it", async () => {
    for (const capabilities of [undefined, { user_env: true as const }]) {
      const { claim, asked } = claimWith(
        { outcome: "claimed", binding },
        capabilities,
      );
      const response = await claim;
      expect(bootstrapClaimResponseSchema.safeParse(response).success).toBe(
        true,
      );
      expect(Object.keys(asked[0] ?? {})).not.toContain("userEnv");
    }
  });

  // The proof the worker protocol's ACCEPTED entries for `env` cite: the
  // baseline worker's checks on it have nothing to read.
  test("no run or restore config of a claim carries env", async () => {
    // A config the session ran before its model moved, as its row keeps it.
    const stored = storableLegacyConfig({
      model: "sonnet-5-0",
      tools: ["Read"],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "egress_token", token: "t" },
      },
    });
    for (const capabilities of [undefined, { user_env: true as const }]) {
      const { claim } = claimWith(
        {
          outcome: "claimed",
          binding: { ...binding, legacyRuntimeConfigs: [stored] },
        },
        capabilities,
      );
      const response = (await claim) as {
        runtime_config: Record<string, unknown>;
        restore_runtime_configs?: Record<string, unknown>[];
      };
      const configs = [
        response.runtime_config,
        ...(response.restore_runtime_configs ?? []),
      ];
      expect(configs.length).toBeGreaterThan(1);
      for (const config of configs) {
        expect(Object.keys(config)).not.toContain("env");
      }
    }
  });
});
