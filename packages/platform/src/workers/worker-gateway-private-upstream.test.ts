import { describe, expect, test } from "bun:test";
import type { ConnectionNetwork, SessionCatalog } from "../catalog/catalog.ts";
import type { EgressUpstream } from "../catalog/egress-upstreams.ts";
import { conversationCallGates } from "../conversations/conversation-call-gates.ts";
import {
  CONVERSATION_CALL_TOKEN_PREFIX,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
} from "../conversations/conversation-calls.ts";
import type {
  ConversationCallAuthorization,
  ConversationCallStore,
} from "../conversations/ports/conversation-call-store.ts";
import type { JudgmentEgressStore } from "../sessions/achievements/achievement-judgment-store.ts";
import { JUDGMENT_TOKEN_PREFIX } from "../sessions/achievements/judgment-token.ts";
import type { SessionTitleStore } from "../sessions/ports/session-title-store.ts";
import {
  type SessionTitler,
  TITLE_TOKEN_PREFIX,
} from "../sessions/session-titler.ts";
import { testConnection } from "../testing/catalog-fakes.ts";
import { acceptAllCheckpoints } from "../testing/checkpoints.ts";
import type {
  EgressAuthorization,
  WorkerUnitOfWork,
} from "./ports/worker-unit-of-work.ts";
import type { PublicUpstreamRefusal } from "./private-upstream.ts";
import { createWorkerGateway } from "./worker-gateway.ts";

const SESSION = "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const EXCHANGE = "5d0c9a8b-7e6f-4a3b-9c2d-1e0f9a8b7c6d";
const CALL = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
const INSIDE = "http://llm.corp:4000";
const JUDGE: EgressUpstream = { url: "http://judge.corp:4100", headers: [] };
const OWN = ["api", "postgres", "172.20.0.3"];

const sessionAuthorized: EgressAuthorization = {
  outcome: "ok",
  sessionId: SESSION,
  attemptId: "att_1",
  binding: "b",
  connectionId: "conn-1",
  model: "claude-sonnet-5",
  repository: null,
  githubPolicySource: "none",
  costUsd: 0,
  providerTokens: 0,
};
const callAuthorized: ConversationCallAuthorization = {
  outcome: "ok",
  callId: CALL as never,
  connectionId: "conn-1",
  path: "/v1/messages",
  model: "claude-sonnet-5",
  maxTokens: 1_000,
  maxRequestBytes: 100_000,
};

function harness(
  options: {
    network?: ConnectionNetwork;
    judgeNetwork?: ConnectionNetwork;
    /** null: the installation's hosts cannot all be told. */
    deny?: readonly string[] | null;
    operatorListed?: boolean;
    gate?: boolean;
    /** What a judgment at use answers, for each URL asked. */
    publicJudge?: (url: string) => "public" | PublicUpstreamRefusal;
    /** What the gate says of the installation's hosts being untold. */
    stuck?: { cause: string | null } | null;
    /** Run as a token is consumed, after its upstream was judged ahead. */
    onConsume?: (catalog: SessionCatalog) => void;
    /** The connection's endpoint; INSIDE when left out. */
    endpoint?: string;
  } = {},
) {
  // Each token a grant consumed: a title's claim, a call's bind, a turn
  // call's row and reservation.
  const consumed: string[] = [];
  const consume = (what: string) => {
    consumed.push(what);
    options.onConsume?.(catalog);
  };
  const denyAsked: number[] = [];
  const judged: string[] = [];
  const held: unknown[] = [];
  const catalog: SessionCatalog = {
    connections: {
      "conn-1": testConnection({
        provider: {
          kind: "anthropic",
          endpoint: options.endpoint ?? INSIDE,
          auth: {
            kind: "api_key",
            value: "provider-key",
            ref: { stored: "connection:conn-1" },
          },
        },
        ...(options.network === undefined ? {} : { network: options.network }),
      }),
    },
    repositories: {},
  };
  const work = {
    authorizeEgressAtomic: async () => sessionAuthorized,
    recordModelCutAtomic: async () => {},
  } as unknown as WorkerUnitOfWork;
  const titles: SessionTitleStore = {
    issueAtomic: async () => {
      throw new Error("not reached");
    },
    peekAuthorize: async () => ({
      connectionId: "conn-1",
      model: "claude-sonnet-5",
    }),
    authorizeAtomic: async () => {
      consume("title");
      return {
        outcome: "ok",
        sessionId: SESSION,
        attemptId: "att_first",
        connectionId: "conn-1",
        model: "claude-sonnet-5",
        costUsd: 0,
        providerTokens: 0,
      };
    },
    settleAtomic: async () => {
      throw new Error("not reached");
    },
  };
  const titler: SessionTitler = { afterFirstTurn: () => new Promise(() => {}) };
  const calls = {
    peekAuthorize: async () => ({ connectionId: "conn-1" }),
    peekTurnCall: async () => ({ connectionId: "conn-1" }),
    authorizeAtomic: async () => {
      consume("call");
      return callAuthorized;
    },
    async authorizeTurnCallAtomic(input: {
      reserveFor: (permit: {
        connectionId: string;
        model: string;
        maxTokens: number;
        maxRequestBytes: number;
      }) => unknown;
    }) {
      const held = input.reserveFor({
        connectionId: "conn-1",
        model: "claude-sonnet-5",
        maxTokens: 1_000,
        maxRequestBytes: 100_000,
      });
      if (held === null) return { outcome: "unavailable" };
      consume("turn call");
      return { ...callAuthorized, outcome: "ok" };
    },
  } as unknown as ConversationCallStore;
  const judgments = {
    authorizeToken: async () => ({
      outcome: "ok",
      judgmentId: "j",
      connectionId: "judge-1",
      dailyBudgetUsd: 1,
      spentUsd: 0,
    }),
  } as unknown as JudgmentEgressStore;
  const gateway = createWorkerGateway({
    work,
    catalog,
    checkpoints: acceptAllCheckpoints,
    titles: { store: titles, titler },
    meteredCalls: conversationCallGates(calls),
    judgments: {
      store: judgments,
      upstream: async () => JUDGE,
      network: () => options.judgeNetwork,
    },
    ...(options.gate === false
      ? {}
      : {
          privateUpstream: {
            deny: async () => {
              denyAsked.push(1);
              return options.deny === undefined ? OWN : options.deny;
            },
            operatorListed: () => options.operatorListed === true,
          },
        }),
    ...(options.publicJudge === undefined
      ? {}
      : {
          publicUpstream: {
            judge: async (url: string) => {
              judged.push(url);
              return options.publicJudge?.(url) ?? "public";
            },
            stuck: () => options.stuck ?? null,
          },
          onInstallationHostsHeld: async (call: unknown) => {
            held.push(call);
          },
        }),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 30_000,
    },
  });
  return { gateway, denyAsked, judged, held, consumed };
}

type Gateway = ReturnType<typeof harness>["gateway"];
// What the proxy says it reads: the private mark, or that and a deny list
// on a public grant too, or those and the marks on every route.
type Reads = boolean | "public-deny" | "routes";
const readsOf = (reads: Reads | undefined) =>
  reads === undefined
    ? {}
    : reads === "public-deny" || reads === "routes"
      ? {
          registeredPrivateUpstream: true,
          registeredPublicDeny: true,
          ...(reads === "routes" ? { registeredUpstreamRoutes: true } : {}),
        }
      : { registeredPrivateUpstream: reads };
const session = (gateway: Gateway, reads?: Reads) =>
  gateway.authorizeEgress({
    token: "session-token",
    purpose: "provider",
    ...readsOf(reads),
  });
const title = (gateway: Gateway, reads?: Reads) =>
  gateway.authorizeEgress({
    token: `${TITLE_TOKEN_PREFIX}x`,
    purpose: "provider",
    ...readsOf(reads),
  });
const conversationCall = (prefix: string, gateway: Gateway, reads?: Reads) =>
  gateway.authorizeMeteredCallEgress({
    token: `${prefix}${"c".repeat(40)}`,
    exchange_id: EXCHANGE,
    ...readsOf(reads),
  }) as Promise<{ call_id: string; upstream: EgressUpstream }>;
const call = (gateway: Gateway, reads?: Reads) =>
  conversationCall(CONVERSATION_CALL_TOKEN_PREFIX, gateway, reads);
const turnCall = (gateway: Gateway, reads?: Reads) =>
  conversationCall(CONVERSATION_TURN_PERMIT_TOKEN_PREFIX, gateway, reads);
const judgment = (gateway: Gateway, reads?: Reads) =>
  gateway.authorizeJudgmentEgress({
    token: `${JUDGMENT_TOKEN_PREFIX}x`,
    ...readsOf(reads),
  });

const UNMARKED: EgressUpstream = {
  url: INSIDE,
  headers: [["x-api-key", "provider-key"]],
};
const MARK: Pick<EgressUpstream, "allow" | "deny"> = {
  allow: "private",
  deny: OWN,
};

describe("a connection registered as private", () => {
  test("its session, title and judgment grants carry the private mark and the installation's hosts, for a proxy that reads the mark", async () => {
    const { gateway, denyAsked } = harness({
      network: "private",
      judgeNetwork: "private",
    });
    expect((await session(gateway, true)).upstream).toEqual({
      ...UNMARKED,
      ...MARK,
    });
    expect((await title(gateway, true)).upstream).toMatchObject(MARK);
    expect((await judgment(gateway, true)).upstream).toEqual({
      ...JUDGE,
      ...MARK,
    });
    // Collected for each grant by the process that answers it.
    expect(denyAsked).toHaveLength(3);
  });

  test("a proxy that does not say it reads the mark is refused the grant, before the hosts are even collected", async () => {
    const { gateway, denyAsked } = harness({
      network: "private",
      judgeNetwork: "private",
    });
    for (const reads of [false, undefined]) {
      for (const ask of [session, title, judgment, call, turnCall]) {
        await expect(ask(gateway, reads)).rejects.toMatchObject({
          status: 403,
          code: "FORBIDDEN",
          reasonCode: "egress_proxy_outdated",
          retryable: false,
        });
      }
    }
    expect(denyAsked).toEqual([]);
  });

  test("on the operator's private allowlist, that proxy is granted as before the mark: unmarked, its own lists deciding", async () => {
    const { gateway } = harness({
      network: "private",
      judgeNetwork: "private",
      operatorListed: true,
    });
    const granted = await session(gateway, false);
    expect(granted.upstream).toEqual({
      url: INSIDE,
      headers: [["x-api-key", "provider-key"]],
    });
    expect((await judgment(gateway, false)).upstream).toEqual(JUDGE);
    for (const ask of [call, turnCall]) {
      expect((await ask(gateway, false)).upstream).toEqual(UNMARKED);
    }
  });

  test("hosts that cannot all be told leave no private grant: a retryable refusal, never a mark with a shorter list", async () => {
    for (const operatorListed of [false, true]) {
      const { gateway } = harness({
        network: "private",
        judgeNetwork: "private",
        deny: null,
        operatorListed,
      });
      for (const ask of [session, title, judgment, call, turnCall]) {
        await expect(ask(gateway, true)).rejects.toMatchObject({
          status: 503,
          code: "BACKEND_UNAVAILABLE",
          reasonCode: "private_deny_unavailable",
          retryable: true,
        });
      }
    }
  });

  test("held past a restart's window, a session's call is told on its session under the private reason; no other grant is, and none is a provider's failure", async () => {
    const { gateway, held } = harness({
      network: "private",
      judgeNetwork: "private",
      deny: null,
      publicJudge: () => "public",
      stuck: { cause: "database_function_refused" },
    });
    for (const ask of [session, title, judgment, call, turnCall]) {
      const refused = await ask(gateway, true).catch((error: unknown) => error);
      expect(refused).toMatchObject({
        status: 503,
        reasonCode: "private_deny_unavailable",
      });
      expect(["provider_unreachable", "server_error"]).not.toContain(
        (refused as { reasonCode?: string }).reasonCode,
      );
    }
    await Bun.sleep(0);
    expect(held).toEqual([
      {
        sessionId: SESSION,
        attemptId: "att_1",
        cause: "database_function_refused",
        reason: "installation_hosts_unavailable",
      },
    ]);
  });

  test("within the window, a private call held for the hosts is told nowhere", async () => {
    const { gateway, held } = harness({
      network: "private",
      deny: null,
      publicJudge: () => "public",
      stuck: null,
    });
    await expect(session(gateway, true)).rejects.toMatchObject({
      reasonCode: "private_deny_unavailable",
    });
    await Bun.sleep(0);
    expect(held).toEqual([]);
  });

  test("a conversation call's and a turn call's grants carry the mark and the installation's hosts too, collected for each", async () => {
    const { gateway, denyAsked } = harness({ network: "private" });
    for (const ask of [call, turnCall]) {
      const granted = await ask(gateway, true);
      expect(granted.call_id).toBe(CALL);
      expect(granted.upstream).toEqual({ ...UNMARKED, ...MARK });
    }
    expect(denyAsked).toHaveLength(2);
  });
});

describe("any other connection", () => {
  test("a public one, or one from before the network column, is granted unmarked whatever the proxy reads", async () => {
    for (const network of ["public", undefined] as const) {
      const { gateway, denyAsked } = harness({
        ...(network === undefined ? {} : { network, judgeNetwork: network }),
      });
      for (const reads of [true, false, undefined]) {
        expect((await session(gateway, reads)).upstream).toEqual({
          url: INSIDE,
          headers: [["x-api-key", "provider-key"]],
        });
        expect((await title(gateway, reads)).upstream).not.toHaveProperty(
          "allow",
        );
        expect((await judgment(gateway, reads)).upstream).toEqual(JUDGE);
        for (const ask of [call, turnCall]) {
          expect((await ask(gateway, reads)).upstream).toEqual(UNMARKED);
        }
      }
      expect(denyAsked).toEqual([]);
    }
  });

  test("a gateway given no way to tell the installation's hosts marks nothing", async () => {
    const { gateway } = harness({ network: "private", gate: false });
    expect((await session(gateway, true)).upstream).not.toHaveProperty("allow");
    for (const ask of [call, turnCall]) {
      expect((await ask(gateway, true)).upstream).toEqual(UNMARKED);
    }
  });
});

describe("a connection that is not private, judged again at every grant", () => {
  const every = [session, title, judgment, call, turnCall];

  test("held past a restart's window, a session's call is told on its session with the cause; a title, a judgment or a conversation call is not", async () => {
    const { gateway, held } = harness({
      network: "public",
      judgeNetwork: "public",
      publicJudge: () => "installation_hosts_pending",
      stuck: { cause: "egress_proxy_silent" },
    });
    for (const ask of every) {
      await expect(ask(gateway, true)).rejects.toMatchObject({ status: 503 });
    }
    await Bun.sleep(0);
    expect(held).toEqual([
      {
        sessionId: SESSION,
        attemptId: "att_1",
        cause: "egress_proxy_silent",
        reason: "installation_hosts_pending",
      },
    ]);
  });

  test("within the window, or refused for good, nothing is told on the session", async () => {
    for (const [refusal, stuck] of [
      ["installation_hosts_pending", null],
      ["address_not_allowed", { cause: null }],
      ["unreachable", { cause: null }],
    ] as const) {
      const { gateway, held } = harness({
        network: "public",
        publicJudge: () => refusal,
        stuck,
      });
      await expect(session(gateway, true)).rejects.toBeDefined();
      await Bun.sleep(0);
      expect([refusal, held]).toEqual([refusal, []]);
    }
  });

  test("one that answers with an address of the installation's own is refused for good, on every route that calls it", async () => {
    for (const network of ["public", undefined] as const) {
      const { gateway, judged } = harness({
        ...(network === undefined ? {} : { network, judgeNetwork: network }),
        publicJudge: () => "address_not_allowed",
      });
      for (const ask of every) {
        await expect(ask(gateway, true)).rejects.toMatchObject({
          status: 403,
          code: "FORBIDDEN",
          reasonCode: "address_not_allowed",
          retryable: false,
        });
      }
      // The judge's own URL for the judgment, the connection's for the rest.
      expect(judged).toEqual([INSIDE, INSIDE, JUDGE.url, INSIDE, INSIDE]);
    }
  });

  test("while the installation's own addresses cannot be told it waits, named apart from a private one's wait; a name that does not resolve waits too", async () => {
    for (const refusal of [
      "installation_hosts_pending",
      "unreachable",
    ] as const) {
      const { gateway, denyAsked } = harness({
        network: "public",
        judgeNetwork: "public",
        publicJudge: () => refusal,
      });
      for (const ask of every) {
        await expect(ask(gateway, true)).rejects.toMatchObject({
          status: 503,
          code: "BACKEND_UNAVAILABLE",
          reasonCode: refusal,
          retryable: true,
        });
      }
      expect(denyAsked).toEqual([]);
    }
  });

  test("a public answer is granted as before, judged once for each grant", async () => {
    const { gateway, judged } = harness({
      network: "public",
      judgeNetwork: "public",
      publicJudge: () => "public",
    });
    expect((await session(gateway, true)).upstream).toEqual(UNMARKED);
    expect((await session(gateway, true)).upstream).toEqual(UNMARKED);
    expect((await judgment(gateway, true)).upstream).toEqual(JUDGE);
    expect(judged).toEqual([INSIDE, INSIDE, JUDGE.url]);
  });

  test("a row from before the network column whose host only the operator's private list names keeps to the private rules, unjudged", async () => {
    const { gateway, judged } = harness({
      operatorListed: true,
      publicJudge: () => "address_not_allowed",
    });
    for (const ask of every) {
      expect((await ask(gateway, false)).upstream).not.toHaveProperty("allow");
    }
    expect(judged).toEqual([]);
  });

  test("a private one is never judged as public", async () => {
    const { gateway, judged } = harness({
      network: "private",
      judgeNetwork: "private",
      publicJudge: () => "address_not_allowed",
    });
    expect((await session(gateway, true)).upstream).toMatchObject(MARK);
    expect((await judgment(gateway, true)).upstream).toMatchObject(MARK);
    expect(judged).toEqual([]);
  });

  test("with no way to tell which hosts the operator listed as private, a row from before the network column goes as it did", async () => {
    const { gateway, judged } = harness({
      gate: false,
      publicJudge: () => "address_not_allowed",
    });
    expect((await session(gateway, true)).upstream).toEqual(UNMARKED);
    expect(judged).toEqual([]);
  });
});

describe("a connection judged public, for a proxy that reads a deny list on it", () => {
  const every = [session, title, judgment, call, turnCall];

  test("every grant carries the installation's hosts, unmarked, collected for each", async () => {
    for (const network of ["public", undefined] as const) {
      const { gateway, denyAsked } = harness({
        ...(network === undefined ? {} : { network, judgeNetwork: network }),
        publicJudge: () => "public",
      });
      expect((await session(gateway, "public-deny")).upstream).toEqual({
        ...UNMARKED,
        deny: OWN,
      });
      expect((await title(gateway, "public-deny")).upstream).toEqual({
        ...UNMARKED,
        deny: OWN,
      });
      expect((await judgment(gateway, "public-deny")).upstream).toEqual({
        ...JUDGE,
        deny: OWN,
      });
      for (const ask of [call, turnCall]) {
        expect((await ask(gateway, "public-deny")).upstream).toEqual({
          ...UNMARKED,
          deny: OWN,
        });
      }
      expect(denyAsked).toHaveLength(5);
    }
  });

  test("the hosts are asked beside the judgment, not after it", async () => {
    const before: number[] = [];
    const made = harness({
      network: "public",
      judgeNetwork: "public",
      publicJudge: () => {
        before.push(made.denyAsked.length);
        return "public";
      },
    });
    for (const ask of every) await ask(made.gateway, "public-deny");
    expect(before).toEqual([1, 2, 3, 4, 5]);
  });

  test("a proxy that does not read it is granted as before, and the hosts are not collected", async () => {
    const { gateway, denyAsked } = harness({
      network: "public",
      judgeNetwork: "public",
      publicJudge: () => "public",
    });
    for (const reads of [true, false, undefined]) {
      expect((await session(gateway, reads)).upstream).toEqual(UNMARKED);
      expect((await judgment(gateway, reads)).upstream).toEqual(JUDGE);
    }
    expect(denyAsked).toEqual([]);
  });

  test("hosts untold after the judgment passed leave no grant: the public wait, told on the session past the window", async () => {
    for (const deny of [null, []]) {
      const { gateway, held } = harness({
        network: "public",
        judgeNetwork: "public",
        deny,
        publicJudge: () => "public",
        stuck: { cause: "egress_proxy_silent" },
      });
      for (const ask of every) {
        await expect(ask(gateway, "public-deny")).rejects.toMatchObject({
          status: 503,
          code: "BACKEND_UNAVAILABLE",
          reasonCode: "installation_hosts_pending",
          retryable: true,
        });
      }
      await Bun.sleep(0);
      expect(held).toEqual([
        {
          sessionId: SESSION,
          attemptId: "att_1",
          cause: "egress_proxy_silent",
          reason: "installation_hosts_pending",
        },
      ]);
    }
  });

  test("for a proxy that keeps to the marks on every route, an https one is marked public_https with the hosts; an older proxy is sent no mark", async () => {
    const OUTSIDE = "https://llm.example.com";
    const made = () =>
      harness({
        network: "public",
        endpoint: OUTSIDE,
        publicJudge: () => "public",
      });
    const marked = {
      url: OUTSIDE,
      headers: [["x-api-key", "provider-key"]] as Array<[string, string]>,
      allow: "public_https" as const,
      deny: OWN,
    };
    for (const ask of [session, title, call, turnCall]) {
      expect((await ask(made().gateway, "routes")).upstream).toEqual(marked);
      // Without the feature name the mark would be dropped and the
      // proxy's own lists decide, as before.
      const { allow: _, ...unmarked } = marked;
      expect((await ask(made().gateway, "public-deny")).upstream).toEqual(
        unmarked,
      );
    }
    // Plain http is never marked public: the proxy's lists keep it.
    const plain = harness({
      network: "public",
      judgeNetwork: "public",
      publicJudge: () => "public",
    });
    expect((await session(plain.gateway, "routes")).upstream).toEqual({
      ...UNMARKED,
      deny: OWN,
    });
    expect((await judgment(plain.gateway, "routes")).upstream).toEqual({
      ...JUDGE,
      deny: OWN,
    });
  });

  test("an unjudged row stays as it was, and a private one keeps its private mark", async () => {
    const listed = harness({
      operatorListed: true,
      publicJudge: () => "public",
    });
    for (const ask of every) {
      const { upstream } = await ask(listed.gateway, "public-deny");
      expect(upstream).not.toHaveProperty("deny");
      expect(upstream).not.toHaveProperty("allow");
    }
    expect(listed.denyAsked).toEqual([]);
    const lan = harness({
      network: "private",
      judgeNetwork: "private",
      publicJudge: () => "public",
    });
    expect((await session(lan.gateway, "public-deny")).upstream).toEqual({
      ...UNMARKED,
      ...MARK,
    });
    expect((await judgment(lan.gateway, "public-deny")).upstream).toEqual({
      ...JUDGE,
      ...MARK,
    });
    expect(lan.judged).toEqual([]);
  });
});

describe("a judgment that refuses leaves the token as it was", () => {
  // The grants that consume a token: a title's claim, a call's bind, a turn
  // call's row and reservation.
  const consuming = [title, call, turnCall];

  test("while the installation's hosts are untold nothing is claimed, bound or reserved, and the same token's next grant passes", async () => {
    let answer: "public" | PublicUpstreamRefusal = "installation_hosts_pending";
    const { gateway, consumed } = harness({
      network: "public",
      publicJudge: () => answer,
    });
    for (const ask of consuming) {
      await expect(ask(gateway, true)).rejects.toMatchObject({
        status: 503,
        reasonCode: "installation_hosts_pending",
        retryable: true,
      });
    }
    expect(consumed).toEqual([]);
    // The proxy asks again while it holds the exchange.
    answer = "public";
    for (const ask of consuming) {
      expect((await ask(gateway, true)).upstream.url).toBe(INSIDE);
    }
    expect(consumed).toEqual(["title", "call", "turn call"]);
  });

  test("an upstream refused for good consumes nothing: an address of the installation's own, a proxy that reads no mark, hosts that cannot be told", async () => {
    const own = harness({
      network: "public",
      publicJudge: () => "address_not_allowed",
    });
    const outdated = harness({ network: "private" });
    const untold = harness({ network: "private", deny: null });
    for (const ask of consuming) {
      await expect(ask(own.gateway, true)).rejects.toMatchObject({
        status: 403,
        reasonCode: "address_not_allowed",
      });
      await expect(ask(outdated.gateway, false)).rejects.toMatchObject({
        status: 403,
        reasonCode: "egress_proxy_outdated",
      });
      await expect(ask(untold.gateway, true)).rejects.toMatchObject({
        status: 503,
        reasonCode: "private_deny_unavailable",
      });
    }
    expect([own.consumed, outdated.consumed, untold.consumed]).toEqual([
      [],
      [],
      [],
    ]);
  });

  test("a grant that passes judges its upstream once", async () => {
    const { gateway, judged, denyAsked, consumed } = harness({
      network: "public",
      publicJudge: () => "public",
    });
    for (const ask of consuming) await ask(gateway, "public-deny");
    expect(judged).toEqual([INSIDE, INSIDE, INSIDE]);
    expect(denyAsked).toHaveLength(3);
    expect(consumed).toHaveLength(3);
  });

  test("a connection saved between the judgment and the token is judged again: what goes out is never an upstream no judgment passed", async () => {
    for (const ask of consuming) {
      // Public and passed when judged ahead; private, its hosts untold, by
      // the time the token is consumed.
      const { gateway, consumed } = harness({
        network: "public",
        publicJudge: () => "public",
        deny: null,
        onConsume: (catalog) => {
          const connections = catalog.connections as Record<string, unknown>;
          connections["conn-1"] = {
            ...(connections["conn-1"] as object),
            network: "private",
          };
        },
      });
      await expect(ask(gateway, true)).rejects.toMatchObject({
        status: 503,
        reasonCode: "private_deny_unavailable",
      });
      expect(consumed).toHaveLength(1);
    }
  });
});
