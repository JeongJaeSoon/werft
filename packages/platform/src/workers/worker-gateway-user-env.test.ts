import { describe, expect, test } from "bun:test";
import { bootstrapClaimResponseSchema } from "@werft-ai/contracts";
import type { WorkerPendingStore } from "../sessions/ports/pending-requests.ts";
import { testBinding, testCatalog } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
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

// User variables are retired. A worker in the support window still announces
// `user_env` and still parses `env`; this is what it is answered.
describe("the claim across worker versions, now that no session takes variables", () => {
  test("no claim carries env, whether or not the worker announced user_env", async () => {
    for (const capabilities of [undefined, { user_env: true as const }]) {
      const { claim } = claimWith(
        { outcome: "claimed", binding },
        capabilities,
      );
      const response = bootstrapClaimResponseSchema.parse(await claim);
      expect(Object.keys(response.runtime_config)).not.toContain("env");
      for (const restore of response.restore_runtime_configs ?? []) {
        expect(Object.keys(restore)).not.toContain("env");
      }
    }
  });

  test("announcing user_env is taken and asks nothing of the claim", async () => {
    const announced = claimWith(
      { outcome: "claimed", binding },
      { user_env: true },
    );
    const silent = claimWith({ outcome: "claimed", binding });
    await announced.claim;
    await silent.claim;
    expect(announced.asked).toHaveLength(1);
    // The tokens each claim issues differ; what it asks for does not.
    const asks = (input: ClaimInput | undefined) =>
      Object.keys(input ?? {}).sort();
    expect(asks(announced.asked[0])).toEqual(asks(silent.asked[0]));
    expect(asks(announced.asked[0])).not.toContain("userEnv");
  });
});
