import { describe, expect, test } from "bun:test";
import {
  calledModel,
  conversationCallKeySchema,
  conversationIdSchema,
} from "@werft-ai/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
import {
  createConversationCalls,
  judgmentCallOf,
} from "./conversation-calls.ts";
import type { ConversationCallStore } from "./ports/conversation-call-store.ts";

const MODEL = "claude-haiku-4-5";
const provider = (kind: string) => ({
  kind,
  endpoint: "https://api.example.invalid",
  auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
});
// The installation's connections as the catalog holds them: enabled, with a
// credential that resolves. A disabled or removed one is not here.
const catalog = {
  connections: {
    "conn-anthropic": { provider: provider("anthropic"), models: [MODEL] },
    "conn-litellm": { provider: provider("litellm"), models: [MODEL] },
  },
} as unknown as Pick<SessionCatalog, "connections">;

function issueWith(
  connectionId: string,
  model = MODEL,
  held = catalog,
  unmetered: boolean[] = [],
) {
  const reached: string[] = [];
  const store = {
    providerRefused: async () => false,
    issueAtomic: async (input: {
      connectionId: string;
      unmetered: boolean;
    }) => {
      reached.push(input.connectionId);
      unmetered.push(input.unmetered);
      return { outcome: "issued", expiresAt: new Date() };
    },
  } as unknown as ConversationCallStore;
  return createConversationCalls({ store, catalog: held })
    .issue({
      workspaceId: "00000000-0000-4000-8000-0000000000c2",
      agentId: "00000000-0000-4000-8000-0000000000a1",
      conversationId: conversationIdSchema.parse(
        "00000000-0000-4000-8000-0000000000b1",
      ),
      topicId: null,
      callClass: "m1",
      releaseId: null,
      callKey: conversationCallKeySchema.parse("input-1:m1"),
      attempt: 1,
      root: { kind: "none" },
      connectionId,
      model,
      maxTokens: 256,
      maxRequestBytes: 4_096,
    })
    .then((result) => ({
      outcome: result.outcome,
      ...("reason" in result ? { reason: result.reason } : {}),
      reached,
    }));
}

describe("a conversation call runs only on a connection the installation holds", () => {
  test("a connection of the installation's list that serves Messages is issued", async () => {
    for (const id of ["conn-anthropic", "conn-litellm"]) {
      expect(await issueWith(id)).toEqual({ outcome: "issued", reached: [id] });
    }
  });

  test("a call asked for before the process has read the list waits for it", async () => {
    const connections: SessionCatalog["connections"] = {};
    const late = {
      connections,
      ready: async () => {
        Object.assign(connections, catalog.connections);
      },
    };
    expect(await issueWith("conn-anthropic", MODEL, late)).toEqual({
      outcome: "issued",
      reached: ["conn-anthropic"],
    });
  });

  test("a connection not in the list is unavailable before anything is reserved", async () => {
    // Inherited names too: a lookup must not reach the object's prototype.
    for (const id of [
      "conn-gone",
      "",
      "__proto__",
      "constructor",
      "toString",
      "hasOwnProperty",
    ]) {
      expect(await issueWith(id)).toEqual({
        outcome: "unavailable",
        reason: "connection_missing",
        reached: [],
      });
    }
  });

  test("a model off the connection's list is unavailable before anything is reserved", async () => {
    expect(await issueWith("conn-anthropic", "claude-haiku-3")).toEqual({
      outcome: "unavailable",
      reason: "model_removed",
      reached: [],
    });
  });

  test("a call is issued with its own model's word: the one model set to none costs nothing, the connection's others do not", async () => {
    const zeroed = {
      connections: {
        "conn-litellm": {
          provider: provider("litellm"),
          models: [MODEL, "claude-sonnet-5"],
          billingOverrides: { [MODEL]: "none" },
        },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    const told: boolean[] = [];
    for (const model of [MODEL, "claude-sonnet-5"]) {
      expect(
        await issueWith("conn-litellm", model, zeroed, told),
      ).toMatchObject({ outcome: "issued" });
    }
    expect(told).toEqual([true, false]);
  });

  test("a call is issued with the word kept for its model, and not with one kept for another name the list calls it by", async () => {
    const models = [calledModel("haiku"), calledModel("opus")];
    const long = `${calledModel("opus")}[1m]`;
    const held = {
      connections: {
        "conn-litellm": {
          provider: provider("litellm"),
          models: ["haiku", "opus", long],
          billingOverrides: {
            [calledModel("haiku")]: "none",
            opus: "none",
            [long]: "none",
          },
        },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    const told: boolean[] = [];
    for (const model of models) {
      expect(await issueWith("conn-litellm", model, held, told)).toMatchObject({
        outcome: "issued",
      });
    }
    expect(told).toEqual([true, false]);
  });
});

describe("while the provider refuses the connection", () => {
  const asked: unknown[] = [];
  const issued = async () => ({
    outcome: "issued",
    expiresAt: new Date(),
    place: "channel",
  });
  const calls = createConversationCalls({
    store: {
      providerRefused: async (call: {
        connectionId: string;
        model: string;
      }) => {
        asked.push([call.connectionId, call.model]);
        return true;
      },
      issueAtomic: issued,
      issueMentionTurnAtomic: issued,
      issueWebInputTurnAtomic: issued,
      issueUnsolicitedTurnAtomic: issued,
    } as unknown as ConversationCallStore,
    catalog,
  });
  const input = {
    workspaceId: "00000000-0000-4000-8000-0000000000c2",
    agentId: "00000000-0000-4000-8000-0000000000a1",
    turnId: "00000000-0000-4000-8000-0000000000d1",
    releaseId: null,
    callKey: conversationCallKeySchema.parse("input-1:m1"),
    callClass: "m1",
    attempt: 1,
    connectionId: "conn-anthropic",
    model: MODEL,
    maxTokens: 256,
    maxRequestBytes: 4_096,
    ttlMs: 60_000,
  } as never;

  test("a call or turn no one asked for is unavailable, with nothing written", async () => {
    const refused = { outcome: "unavailable", reason: "provider_refused" };
    expect(
      await calls.issue({
        ...(input as object),
        root: { kind: "none" },
      } as never),
    ).toEqual(refused as never);
    expect(await calls.issueUnsolicitedTurn(input)).toEqual(refused as never);
    expect(asked).toEqual([
      ["conn-anthropic", MODEL],
      ["conn-anthropic", MODEL],
    ]);
  });

  test("a person's call, mention and web message go out all the same", async () => {
    const outcomes = [
      await calls.issue({
        ...(input as object),
        root: { kind: "user", userId: "u" },
      } as never),
      await calls.issueMentionTurn(input),
      await calls.issueWebInputTurn(input),
    ].map(({ outcome }) => outcome);
    expect(outcomes).toEqual(["issued", "issued", "issued"]);
  });
});

describe("an agent's judgment calls use its release's judgment model", () => {
  const release = (
    snapshot: Record<string, unknown>,
    connection_id = "conn-anthropic",
  ) => ({
    id: "sha256:release",
    connection_id,
    runtime_config_snapshot: { model: MODEL, ...snapshot },
  });

  test("the judgment model when the card names one", () => {
    const catalogWith = {
      connections: {
        "conn-anthropic": {
          provider: provider("anthropic"),
          models: [MODEL, "claude-opus-4-5"],
        },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    expect(
      judgmentCallOf(
        catalogWith,
        release({ model: "claude-opus-4-5", judgment_model: MODEL }),
      ),
    ).toEqual({
      outcome: "ready",
      releaseId: "sha256:release",
      connectionId: "conn-anthropic",
      model: MODEL,
      jsonAnswers: true,
    });
  });

  test("a proxy in front of any model is not asked to hold an answer to a schema", () => {
    const behindProxy = {
      connections: {
        "conn-anthropic": { provider: provider("litellm"), models: [MODEL] },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    expect(judgmentCallOf(behindProxy, release({}))).toMatchObject({
      outcome: "ready",
      jsonAnswers: false,
    });
  });

  test("the card's model when it names none", () => {
    expect(judgmentCallOf(catalog, release({}))).toEqual({
      outcome: "ready",
      releaseId: "sha256:release",
      connectionId: "conn-anthropic",
      model: MODEL,
      jsonAnswers: true,
    });
  });

  test("a family's name goes out as the model the engine calls for it", () => {
    const families = {
      connections: {
        "conn-anthropic": {
          provider: provider("anthropic"),
          models: ["haiku"],
        },
      },
    } as unknown as Pick<SessionCatalog, "connections">;
    expect(judgmentCallOf(families, release({ model: "haiku" }))).toMatchObject(
      { outcome: "ready", model: calledModel("haiku") },
    );
  });

  test("a judgment model off the list or a connection gone is a reason, not a fallback", () => {
    expect(
      judgmentCallOf(catalog, release({ judgment_model: "claude-haiku-3" })),
    ).toEqual({ outcome: "unavailable", reason: "model_removed" });
    expect(judgmentCallOf(catalog, release({}, "conn-gone"))).toEqual({
      outcome: "unavailable",
      reason: "connection_missing",
    });
  });
});
