import { describe, expect, test } from "bun:test";
import { runtimeConfigSchema } from "@werft-ai/contracts";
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
  capabilities?: {
    response_language?: true;
    follow_user_language?: true;
    web_fetch_preflight?: true;
  },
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

describe("the answer language in the claim, across worker versions", () => {
  const configOf = async (
    releaseLanguage: "ko" | "en" | "ja" | null | undefined,
    capabilities?: { response_language: true },
  ) => {
    const { claim } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          ...(releaseLanguage === undefined ? {} : { releaseLanguage }),
        },
      },
      capabilities,
    );
    return ((await claim) as { runtime_config: Record<string, unknown> })
      .runtime_config;
  };

  test.each(["ko", "en", "ja"] as const)(
    "a worker that announced response_language gets %s in runtime_config",
    async (language) => {
      const config = await configOf(language, { response_language: true });
      expect(config.response_language).toBe(language);
      expect(runtimeConfigSchema.safeParse(config).success).toBe(true);
    },
  );

  test("a worker that did not announce it gets no key, so its strict schema still parses the claim", async () => {
    const config = await configOf("ja");
    expect(Object.keys(config)).not.toContain("response_language");
    expect(
      runtimeConfigSchema.omit({ response_language: true }).safeParse(config)
        .success,
    ).toBe(true);
  });

  test("follow-user, a release before the field and a session without a release send no key to either kind of worker", async () => {
    for (const capabilities of [
      undefined,
      { response_language: true as const },
    ]) {
      for (const language of [null, undefined]) {
        const config = await configOf(language, capabilities);
        expect(Object.keys(config)).not.toContain("response_language");
      }
    }
  });
});
describe("following the person's language in the claim, across worker versions", () => {
  const configOf = async (
    followsUserLanguage: boolean | undefined,
    capabilities?: { follow_user_language: true },
  ) => {
    const { claim } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          ...(followsUserLanguage === undefined ? {} : { followsUserLanguage }),
        },
      },
      capabilities,
    );
    return ((await claim) as { runtime_config: Record<string, unknown> })
      .runtime_config;
  };

  test("a worker that announced follow_user_language is told when the release follows the person", async () => {
    const config = await configOf(true, { follow_user_language: true });
    expect(config.follow_user_language).toBe(true);
    expect(runtimeConfigSchema.safeParse(config).success).toBe(true);
  });

  test("a worker that did not announce it gets no key, and neither does any other release", async () => {
    expect(Object.keys(await configOf(true))).not.toContain(
      "follow_user_language",
    );
    for (const follows of [false, undefined]) {
      const config = await configOf(follows, { follow_user_language: true });
      expect(Object.keys(config)).not.toContain("follow_user_language");
    }
  });
});
describe("the WebFetch host check in the claim, across worker versions", () => {
  const configOf = async (
    skipWebFetchPreflight: boolean | undefined,
    capabilities?: { web_fetch_preflight: true },
  ) => {
    const { claim } = claimWith(
      {
        outcome: "claimed",
        binding: {
          ...binding,
          ...(skipWebFetchPreflight === undefined
            ? {}
            : { skipWebFetchPreflight }),
        },
      },
      capabilities,
    );
    return ((await claim) as { runtime_config: Record<string, unknown> })
      .runtime_config;
  };

  test("a worker that announced web_fetch_preflight is told to skip the check when the workspace turned it off", async () => {
    const config = await configOf(true, { web_fetch_preflight: true });
    expect(config.skip_web_fetch_preflight).toBe(true);
    expect(runtimeConfigSchema.safeParse(config).success).toBe(true);
  });

  test("a worker that did not announce it gets no key and runs with the check on", async () => {
    const config = await configOf(true);
    expect(Object.keys(config)).not.toContain("skip_web_fetch_preflight");
    expect(
      runtimeConfigSchema
        .omit({ skip_web_fetch_preflight: true })
        .safeParse(config).success,
    ).toBe(true);
  });

  test("with the check on, neither kind of worker gets the key", async () => {
    for (const capabilities of [
      undefined,
      { web_fetch_preflight: true as const },
    ]) {
      for (const skip of [false, undefined]) {
        const config = await configOf(skip, capabilities);
        expect(Object.keys(config)).not.toContain("skip_web_fetch_preflight");
      }
    }
  });
});
