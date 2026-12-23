import { describe, expect, test } from "bun:test";
import {
  createEgressForwardService,
  type EgressForwardMove,
  type EgressForwardOutcome,
  type EgressForwardServiceDeps,
  egressClientAddressOf,
  forwardHostOf,
} from "./egress-forward-service.ts";
import type {
  EgressBoundAttempt,
  EgressClientAddress,
  EgressForwardBindFinding,
  EgressForwardFinding,
  EgressForwardRevocation,
  EgressRevokeEntrance,
} from "./ports/egress-forward.ts";

const WORKSPACE = crypto.randomUUID();
const ATTEMPT = crypto.randomUUID();
const SESSION = crypto.randomUUID();
const AGENT = `agt_${crypto.randomUUID()}`;

const address = (text: string): EgressClientAddress => {
  const parsed = egressClientAddressOf(text);
  if (parsed === null) throw new Error(`${text} is no address`);
  return parsed;
};

function service(
  finding: EgressForwardFinding,
  over: Partial<EgressForwardServiceDeps> = {},
  bindFinding: EgressForwardBindFinding = { outcome: "held" },
  revocation: EgressForwardRevocation = {
    revoked: true,
    attemptId: ATTEMPT,
    sessionId: SESSION,
  },
) {
  const calls: string[] = [];
  const recorded: Array<{
    host: string;
    port: number;
    credentialRoute?: boolean;
  }> = [];
  const found: Array<{ host: string; port: number }> = [];
  const bound: string[] = [];
  const revokes: Array<{ first: string; entrance: EgressRevokeEntrance }> = [];
  const moves: EgressForwardMove[] = [];
  const marks: Array<{ sessionId: string; attemptId: string }> = [];
  const accesses: unknown[] = [];
  const deps: EgressForwardServiceDeps = {
    read: {
      async find({ host, port }) {
        calls.push("find");
        found.push({ host, port });
        return finding;
      },
      async identity() {
        calls.push("identity");
        return {
          workspaceId: WORKSPACE,
          sessionId: SESSION,
          attemptId: ATTEMPT,
          turnSequence: 7,
          agentId: AGENT,
          binding: "10.0.3.2",
        };
      },
      boundAt: async () => [],
    },
    mark: {
      async mark(turn) {
        calls.push("mark");
        marks.push(turn);
        return "marked";
      },
    },
    async recordAccess(access) {
      calls.push("recordAccess");
      accesses.push(access);
    },
    binding: {
      async bind({ client }) {
        calls.push("bind");
        bound.push(client);
        return bindFinding;
      },
      async start() {
        calls.push("start");
        return { outcome: "held" };
      },
      async revoke({ first, entrance }) {
        calls.push("revoke");
        revokes.push({ first, entrance });
        return revocation;
      },
    },
    revoked(move) {
      moves.push(move);
    },
    async credentialRoute() {
      calls.push("credentialRoute");
      return false;
    },
    async modelEndpoint() {
      return false;
    },
    async credentialHosts(_workspaceId, port) {
      calls.push("credentialHosts");
      return port === 8443 ? ["llm.corp"] : [];
    },
    async installationHosts() {
      calls.push("installationHosts");
      return ["db.internal", "10.9.9.9"];
    },
    async recordDenial({ host, port, credentialRoute }) {
      recorded.push({
        host,
        port,
        ...(credentialRoute ? { credentialRoute } : {}),
      });
    },
    recordFailed() {
      calls.push("recordFailed");
    },
    ...over,
  };
  const tokenHash = crypto.getRandomValues(new Uint8Array(32));
  const answer = (
    host = "api.example.com",
    port = 443,
    client = address("10.0.3.2"),
  ) =>
    createEgressForwardService(deps).answer({
      tokenHash,
      host,
      port,
      client,
      entryRules: false,
    });
  const mark = (host = "registry.example.com", client = address("10.0.3.2")) =>
    createEgressForwardService(deps).mark({
      tokenHash,
      host,
      port: 443,
      client,
    });
  return {
    answer,
    mark,
    calls,
    recorded,
    found,
    bound,
    revokes,
    moves,
    marks,
    accesses,
  };
}

const STALE = {
  kind: "answer",
  answer: { decision: "deny", reason: "stale" },
} as const;

const LISTED = (
  network: "public" | "private",
): Extract<EgressForwardFinding, { outcome: "listed" }> => ({
  outcome: "listed",
  workspaceId: WORKSPACE,
  network,
});

describe("the proxy's question about a destination", () => {
  test("an allowed answer carries the row's network and both host lists", async () => {
    const { answer } = service(LISTED("public"));
    expect(await answer()).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "public",
        deny: ["db.internal", "10.9.9.9"],
        credential_hosts: [],
      },
    });
  });

  test("an address's entry rules go out as the proxy reads them", async () => {
    const { answer } = service({
      ...LISTED("public"),
      rules: [
        {
          kind: "allow",
          methods: ["GET", "HEAD", "OPTIONS"],
          pathPatterns: [],
        },
        { kind: "block", methods: null, pathPatterns: ["^/admin"] },
      ],
    });
    expect(await answer()).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "public",
        deny: ["db.internal", "10.9.9.9"],
        credential_hosts: [],
        rules: [
          {
            kind: "allow",
            methods: ["GET", "HEAD", "OPTIONS"],
            path_patterns: [],
          },
          { kind: "block", methods: null, path_patterns: ["^/admin"] },
        ],
      },
    });
  });

  test("a private row is asked about again once connected, with the credential hosts at its port", async () => {
    const { answer } = service(LISTED("private"));
    expect(await answer("10.0.0.7", 8443)).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "private",
        deny: ["db.internal", "10.9.9.9"],
        credential_hosts: ["llm.corp"],
        recheck: true,
      },
    });
  });

  test("a destination with no row is refused and recorded once", async () => {
    const { answer, calls, recorded } = service({ outcome: "unlisted" });
    expect(await answer()).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "not_listed" },
    });
    expect(recorded).toEqual([{ host: "api.example.com", port: 443 }]);
    expect(calls).toEqual(["find", "bind"]);
  });

  test("a dead token or a lost session is answered stale and recorded nowhere", async () => {
    for (const outcome of ["invalid_token", "stale"] as const) {
      const { answer, recorded } = service({ outcome });
      expect(await answer()).toEqual({
        kind: "answer",
        answer: { decision: "deny", reason: "stale" },
      });
      expect(recorded).toEqual([]);
    }
  });

  test("a row for a model connection's endpoint opens it and leaves it off the proxy's refusal list", async () => {
    const { answer } = service(LISTED("public"), {
      credentialRoute: async () => true,
      modelEndpoint: async () => true,
      credentialHosts: async () => ["llm.corp", "mcp.corp"],
    });
    expect(await answer("llm.corp")).toMatchObject({
      answer: { decision: "allow", credential_hosts: ["mcp.corp"] },
    });
  });

  test("a wildcard or public web read names no model endpoint, so it stays with its route", async () => {
    const { answer } = service(
      {
        outcome: "listed",
        workspaceId: WORKSPACE,
        network: "public",
        allowedBy: "*.corp",
      },
      {
        credentialRoute: async () => true,
        modelEndpoint: async () => true,
      },
    );
    expect(await answer("llm.corp")).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    });
  });

  test("[보안] an API connection alone names no model endpoint, so it stays with its route", async () => {
    const { answer } = service(
      {
        outcome: "listed",
        workspaceId: WORKSPACE,
        network: "public",
        connectionOnly: true,
        connectionHeaders: ["authorization"],
      },
      {
        credentialRoute: async () => true,
        modelEndpoint: async () => true,
      },
    );
    expect(await answer("llm.corp")).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    });
  });

  test("[보안] an exact row beside a wildcard opens a model endpoint as far as the exact row says, and leaves other addresses as they were", async () => {
    const posts = [
      { kind: "allow" as const, methods: ["POST"], pathPatterns: ["^/v1/"] },
    ];
    const found = {
      outcome: "listed",
      workspaceId: WORKSPACE,
      network: "public",
      allowedBy: "*.corp",
      rules: [{ kind: "allow", methods: null, pathPatterns: [] }, ...posts],
      exact: { network: "public", rules: posts },
    } satisfies EgressForwardFinding;
    const model = service(found, {
      credentialRoute: async () => true,
      modelEndpoint: async (workspaceId, host, port) =>
        workspaceId === WORKSPACE && host === "llm.corp" && port === 443,
      credentialHosts: async () => ["llm.corp"],
    });
    expect(await model.answer("llm.corp")).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "public",
        deny: ["db.internal", "10.9.9.9"],
        credential_hosts: [],
        rules: [{ kind: "allow", methods: ["POST"], path_patterns: ["^/v1/"] }],
      },
    });

    const other = await service(found).answer("api.corp");
    expect(other).toMatchObject({
      answer: { rules: [{ methods: null }, { methods: ["POST"] }] },
    });
  });

  test("[보안] a refusal a block made is recorded as blocked, an unlisted one is not", async () => {
    const reasons: unknown[] = [];
    for (const found of [
      { outcome: "unlisted", blocked: true },
      { outcome: "unlisted" },
    ] as const) {
      const { answer } = service(found, {
        async recordDenial({ reason }) {
          reasons.push(reason);
        },
      });
      expect(await answer()).toEqual({
        kind: "answer",
        answer: { decision: "deny", reason: "not_listed" },
      });
    }
    expect(reasons).toEqual(["blocked", undefined]);
  });

  test("[보안] a wildcard row alone is never read as public web read", async () => {
    const { answer } = service({
      outcome: "listed",
      workspaceId: WORKSPACE,
      network: "public",
      allowedBy: "*.example.com",
    });
    expect(await answer()).toEqual({
      kind: "answer",
      answer: {
        decision: "allow",
        network: "public",
        deny: ["db.internal", "10.9.9.9"],
        credential_hosts: [],
      },
    });
  });

  test("[보안] another path's address is asked of the workspace the row is in", async () => {
    const { answer } = service(LISTED("public"), {
      credentialRoute: async (workspaceId) => workspaceId === WORKSPACE,
      modelEndpoint: async (workspaceId) => workspaceId !== WORKSPACE,
    });
    expect(await answer("llm.corp")).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    });
    const own = service(LISTED("public"), {
      credentialRoute: async () => true,
      modelEndpoint: async (workspaceId) => workspaceId === WORKSPACE,
    });
    expect(await own.answer("llm.corp")).toMatchObject({
      answer: { decision: "allow" },
    });
  });

  test("a row whose address a server was registered at later is refused", async () => {
    const { answer, calls, recorded } = service(LISTED("public"), {
      async credentialRoute(workspaceId, host, port) {
        calls.push("credentialRoute");
        return (
          workspaceId === WORKSPACE &&
          host === "mcp.example.com" &&
          port === 443
        );
      },
    });
    expect(await answer("mcp.example.com")).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    });
    expect(recorded).toEqual([
      { host: "mcp.example.com", port: 443, credentialRoute: true },
    ]);
    expect(calls).toEqual(["find", "bind", "credentialRoute"]);
  });

  test("untold installation hosts hold the answer", async () => {
    const { answer, recorded } = service(LISTED("public"), {
      async installationHosts() {
        return null;
      },
    });
    expect(await answer()).toEqual({
      kind: "unavailable",
      reasonCode: "installation_hosts_pending",
    });
    expect(recorded).toEqual([]);
  });

  test("a host the table cannot name is refused without a row read for it", async () => {
    for (const host of ["API.example.com", "*.example.com", "1.2.3"]) {
      const { answer, found } = service(LISTED("public"));
      expect(await answer(host)).toEqual({
        kind: "answer",
        answer: { decision: "deny", reason: "not_listed" },
      });
      expect(found).toEqual([{ host, port: 443 }]);
    }
  });

  test("an address is asked about in the table's one spelling", async () => {
    const { answer, found } = service(LISTED("public"));
    await answer("2001:db8:0:0::1");
    expect(found).toEqual([{ host: "2001:db8::1", port: 443 }]);
    expect(forwardHostOf("api.example.com")).toBe("api.example.com");
    expect(forwardHostOf("api.example.com.")).toBeNull();
  });

  test("a refusal that cannot be recorded is answered all the same", async () => {
    const { answer, calls } = service(
      { outcome: "unlisted" },
      {
        async recordDenial() {
          throw new Error("lock timeout");
        },
      },
    );
    expect(await answer()).toEqual({
      kind: "answer",
      answer: { decision: "deny", reason: "not_listed" },
    });
    expect(calls).toEqual(["find", "bind", "recordFailed"]);
  });
});

describe("the open turn's mark that a call was let out", () => {
  const ALLOW: EgressForwardOutcome = {
    kind: "answer",
    answer: {
      decision: "allow",
      network: "public",
      deny: ["db.internal", "10.9.9.9"],
      credential_hosts: [],
    },
  };

  test("an allow is answered only once the turn of the token's attempt is marked, after every other judgment", async () => {
    const { answer, calls, marks } = service(LISTED("public"));
    expect(await answer()).toEqual(ALLOW);
    expect(calls).toEqual([
      "find",
      "bind",
      "credentialRoute",
      "installationHosts",
      "credentialHosts",
      "identity",
      "mark",
      "recordAccess",
    ]);
    expect(marks).toEqual([{ sessionId: SESSION, attemptId: ATTEMPT }]);
  });

  test("every allow asks for the mark again: which is a turn's first is the store's to say", async () => {
    const { answer, marks } = service(LISTED("private"));
    await answer("10.0.0.7", 8443);
    await answer("10.0.0.7", 8443);
    expect(marks).toEqual([
      { sessionId: SESSION, attemptId: ATTEMPT },
      { sessionId: SESSION, attemptId: ATTEMPT },
    ]);
  });

  test("a mark that cannot be written answers no allow", async () => {
    const { answer } = service(LISTED("public"), {
      mark: {
        async mark() {
          throw new Error("lock timeout");
        },
      },
    });
    await expect(answer()).rejects.toThrow("lock timeout");
  });

  test("an attempt fenced out as its turn was to be marked is answered stale", async () => {
    const { answer, recorded } = service(LISTED("public"), {
      mark: { mark: async () => "stale" },
    });
    expect(await answer()).toEqual(STALE);
    expect(recorded).toEqual([]);
  });

  test("a token dead since its row was read is answered stale and marks nothing", async () => {
    const marks: unknown[] = [];
    const { answer } = service(LISTED("public"), {
      read: {
        find: async () => LISTED("public"),
        identity: async () => null,
        boundAt: async () => [],
      },
      mark: {
        async mark(turn) {
          marks.push(turn);
          return "marked";
        },
      },
    });
    expect(await answer()).toEqual(STALE);
    expect(marks).toEqual([]);
  });

  test("an attempt with no turn open is allowed as it was", async () => {
    const { answer } = service(LISTED("public"), {
      mark: { mark: async () => "no_turn" },
    });
    expect(await answer()).toEqual(ALLOW);
  });

  test("an answer that is no allow marks no turn, and is the answer it was", async () => {
    const moved = { outcome: "moved", first: address("10.0.3.2") } as const;
    const hostsPending = { installationHosts: async () => null };
    const routed = { credentialRoute: async () => true };
    const refusal = (
      reason: "not_listed" | "credential_route",
    ): EgressForwardOutcome => ({
      kind: "answer",
      answer: { decision: "deny", reason },
    });
    const cases: Array<
      [
        name: string,
        asked: ReturnType<typeof service>,
        host: string,
        expected: EgressForwardOutcome,
      ]
    > = [
      ["dead token", service({ outcome: "invalid_token" }), "a.test", STALE],
      ["lost session", service({ outcome: "stale" }), "a.test", STALE],
      [
        "token gone",
        service(LISTED("public"), {}, { outcome: "gone" }),
        "a.test",
        STALE,
      ],
      [
        "token unbound",
        service(LISTED("public"), {}, { outcome: "unbound" }),
        "a.test",
        STALE,
      ],
      ["second address", service(LISTED("public"), {}, moved), "a.test", STALE],
      [
        "no row",
        service({ outcome: "unlisted" }),
        "a.test",
        refusal("not_listed"),
      ],
      [
        "unnameable host",
        service(LISTED("public")),
        "A.test",
        refusal("not_listed"),
      ],
      [
        "credential route",
        service(LISTED("public"), routed),
        "a.test",
        refusal("credential_route"),
      ],
      [
        "hosts untold",
        service(LISTED("public"), hostsPending),
        "a.test",
        { kind: "unavailable", reasonCode: "installation_hosts_pending" },
      ],
    ];
    for (const [name, asked, host, expected] of cases) {
      expect([name, await asked.answer(host)]).toEqual([name, expected]);
      expect([name, asked.marks]).toEqual([name, []]);
      expect([name, asked.accesses]).toEqual([name, []]);
      expect([name, asked.calls.includes("identity")]).toEqual([name, false]);
    }
  });
});

describe("the access log's first row for an allowed address", () => {
  test("an allow is answered only once its row is written, after the mark", async () => {
    const { answer, calls } = service(LISTED("public"), {
      async recordAccess() {
        calls.push("recordAccess");
        await new Promise((resolve) => setTimeout(resolve, 5));
        calls.push("written");
      },
    });
    const answered = await answer();
    expect(answered.kind === "answer" && answered.answer.decision).toBe(
      "allow",
    );
    expect(calls.slice(-3)).toEqual(["mark", "recordAccess", "written"]);
  });

  test("the row names the token's attempt and the address alone, in the table's one spelling and with the row's network", async () => {
    const { answer, accesses } = service(LISTED("private"));
    await answer("2001:db8::0:1", 8443);
    expect(accesses).toEqual([
      {
        attemptId: ATTEMPT,
        host: "2001:db8::1",
        port: 8443,
        network: "private",
      },
    ]);
    // No path, query, header or body is handed on to be kept.
    expect(Object.keys(accesses[0] as object).sort()).toEqual([
      "attemptId",
      "host",
      "network",
      "port",
    ]);
  });

  test("a row that cannot be written throws, and no allow is answered", async () => {
    const { answer } = service(LISTED("public"), {
      async recordAccess() {
        throw new Error("lock timeout");
      },
    });
    await expect(answer()).rejects.toThrow("lock timeout");
  });

  test("every allow asks for the row again: whether one is there is the store's to say", async () => {
    const { answer, accesses } = service(LISTED("public"));
    await answer();
    await answer();
    expect(accesses).toHaveLength(2);
  });

  test("an attempt fenced out at the mark, or a token dead since its row was read, writes no row", async () => {
    const fenced = service(LISTED("public"), {
      mark: { mark: async () => "stale" },
    });
    expect(await fenced.answer()).toEqual(STALE);
    expect(fenced.accesses).toEqual([]);
    const dead = service(LISTED("public"), {
      read: {
        find: async () => LISTED("public"),
        identity: async () => null,
        boundAt: async () => [],
      },
    });
    expect(await dead.answer()).toEqual(STALE);
    expect(dead.accesses).toEqual([]);
  });
});

describe("the question about a destination on the proxy's own lists", () => {
  test("the token's attempt is seen as asking and nothing is marked, whatever the workspace's rows say", async () => {
    for (const finding of [
      { outcome: "unlisted" } as const,
      LISTED("public"),
    ]) {
      const { mark, calls, marks, found, bound } = service(finding);
      expect(await mark("2001:db8::0:1")).toBe("token");
      expect(calls).toEqual(["find", "bind"]);
      expect(marks).toEqual([]);
      expect(found).toEqual([{ host: "2001:db8::1", port: 443 }]);
      expect(bound).toEqual(["10.0.3.2"]);
    }
  });

  test("a dead token is refused as stale on a listed destination and marks no one", async () => {
    const dead = service({ outcome: "invalid_token" });
    expect([await dead.mark(), dead.calls, dead.marks]).toEqual([
      "stale",
      ["find"],
      [],
    ]);
  });

  test("a token held to another address is seen as the attempt's at the asking address, and marks no one", async () => {
    const here = crypto.randomUUID();
    for (const bindFinding of [
      { outcome: "moved", first: address("10.0.3.2") },
      { outcome: "gone" },
      { outcome: "unbound" },
    ] as const) {
      const asked: string[] = [];
      const held = service(
        LISTED("public"),
        {
          read: {
            find: async () => LISTED("public"),
            identity: async () => null,
            async boundAt({ client }) {
              asked.push(client);
              return [{ sessionId: SESSION, attemptId: here, holds: true }];
            },
          },
        },
        bindFinding,
      );
      expect([
        bindFinding.outcome,
        await held.mark("registry.example.com", address("10.0.9.9")),
        asked,
        held.marks,
        held.revokes,
        held.moves,
      ]).toEqual([bindFinding.outcome, "address", ["10.0.9.9"], [], [], []]);
    }
    // Held to no one at the asking address either: the lists say.
    const nobody = service(LISTED("public"), {}, { outcome: "unbound" });
    expect([await nobody.mark(), nobody.marks]).toEqual(["none", []]);
    // Two at the asking address: whose it is cannot be told.
    const shared = service(
      LISTED("public"),
      {
        read: {
          find: async () => LISTED("public"),
          identity: async () => null,
          boundAt: async () => [
            { sessionId: SESSION, attemptId: here, holds: true },
            { sessionId: SESSION, attemptId: crypto.randomUUID(), holds: true },
          ],
        },
      },
      { outcome: "unbound" },
    );
    expect([await shared.mark(), shared.marks]).toEqual(["shared_address", []]);
  });

  test("an attempt fenced out of its session is stale and marks nothing", async () => {
    const fenced = service({ outcome: "stale" });
    expect([await fenced.mark(), fenced.calls, fenced.marks]).toEqual([
      "stale",
      ["find"],
      [],
    ]);
  });
});

/**
 * A listed destination asked about with no token, from 10.0.3.2, with these
 * attempts' live tokens bound there. Nothing else is read.
 */
function byAddress(found: EgressBoundAttempt[]) {
  const asked: string[] = [];
  const marks: string[] = [];
  const unused = async (): Promise<never> => {
    throw new Error("not asked");
  };
  const forward = createEgressForwardService({
    read: {
      find: unused,
      identity: unused,
      async boundAt({ client }) {
        asked.push(client);
        return found;
      },
    },
    binding: { bind: unused, start: unused, revoke: unused },
    mark: {
      async mark({ attemptId }) {
        marks.push(attemptId);
        return "marked";
      },
    },
    recordAccess: unused,
    revoked: () => {},
    credentialRoute: unused,
    modelEndpoint: unused,
    credentialHosts: unused,
    installationHosts: unused,
    recordDenial: unused,
    recordFailed: () => {},
  });
  return {
    markAt: () => forward.markAt({ client: address("::ffff:10.0.3.2") }),
    asked,
    marks,
  };
}

const boundAttempt = (holds: boolean): EgressBoundAttempt => ({
  sessionId: SESSION,
  attemptId: crypto.randomUUID(),
  holds,
});

describe("the question about a listed destination without a token", () => {
  test("a request without a token is seen as the attempt's bound to its address, and marks no one", async () => {
    const { markAt, asked, marks } = byAddress([boundAttempt(true)]);
    expect([await markAt(), asked, marks]).toEqual([
      "address",
      ["10.0.3.2"],
      [],
    ]);
  });

  test("two attempts bound to one address mark no one and are refused as a shared address", async () => {
    for (const holds of [
      [true, true],
      [true, false],
      [false, false],
    ]) {
      const shared = byAddress(holds.map(boundAttempt));
      expect([
        holds,
        await shared.markAt(),
        shared.asked,
        shared.marks,
      ]).toEqual([holds, "shared_address", ["10.0.3.2"], []]);
    }
  });

  test("an address bound to no live attempt opens as the lists say and marks no one", async () => {
    const { markAt, asked, marks } = byAddress([]);
    expect([await markAt(), asked, marks]).toEqual(["none", ["10.0.3.2"], []]);
  });

  test("an address whose one attempt lost its session is refused as stale", async () => {
    const lost = byAddress([boundAttempt(false)]);
    expect([await lost.markAt(), lost.marks]).toEqual(["stale", []]);
  });
});

describe("the token held to the address that first asked", () => {
  test("the first address, and the same one again, is judged on", async () => {
    const { answer, bound, revokes, moves } = service(LISTED("public"));
    expect((await answer()).kind).toBe("answer");
    expect(await answer()).toMatchObject({
      answer: { decision: "allow" },
    });
    expect(bound).toEqual(["10.0.3.2", "10.0.3.2"]);
    expect(revokes).toEqual([]);
    expect(moves).toEqual([]);
  });

  test("another address revokes the token, refuses, and is told once", async () => {
    const { answer, calls, recorded, revokes, moves } = service(
      LISTED("public"),
      {},
      { outcome: "moved", first: address("10.0.3.2") },
    );
    expect(await answer("api.example.com", 443, address("10.0.9.9"))).toEqual(
      STALE,
    );
    expect(calls).toEqual(["find", "bind", "revoke"]);
    expect(revokes).toEqual([
      {
        first: "10.0.3.2",
        entrance: { via: "forward", host: "api.example.com", port: 443 },
      },
    ]);
    // The revocation writes the session's refusal itself.
    expect(recorded).toEqual([]);
    expect(moves).toEqual([
      {
        attemptId: ATTEMPT,
        sessionId: SESSION,
        firstAddress: address("10.0.3.2"),
        otherAddress: address("10.0.9.9"),
        via: "forward",
        host: "api.example.com",
        port: 443,
      },
    ]);
  });

  test("another address revokes it even for a destination with no row", async () => {
    const { answer, calls, recorded } = service(
      { outcome: "unlisted" },
      {},
      { outcome: "moved", first: address("10.0.3.2") },
    );
    expect(await answer("API.example.com")).toEqual(STALE);
    expect(calls).toEqual(["find", "bind", "revoke"]);
    expect(recorded).toEqual([]);
  });

  test("a revocation another question made first is not told again", async () => {
    const { answer, moves } = service(
      LISTED("public"),
      {},
      { outcome: "moved", first: address("10.0.3.2") },
      { revoked: false },
    );
    expect(await answer("api.example.com", 443, address("10.0.9.9"))).toEqual(
      STALE,
    );
    expect(moves).toEqual([]);
  });

  test("a token gone between the two reads is answered stale", async () => {
    const { answer, calls } = service(
      LISTED("public"),
      {},
      { outcome: "gone" },
    );
    expect(await answer()).toEqual(STALE);
    expect(calls).toEqual(["find", "bind"]);
  });

  test("a dead token binds nothing", async () => {
    const { answer, bound } = service({ outcome: "invalid_token" });
    expect(await answer()).toEqual(STALE);
    expect(bound).toEqual([]);
  });

  test("a token waiting for its worker's bind is bound by no question", async () => {
    const { answer, calls, recorded, revokes, moves } = service(
      LISTED("public"),
      {},
      { outcome: "unbound" },
    );
    expect(await answer("api.example.com", 443, address("10.0.9.9"))).toEqual(
      STALE,
    );
    expect(calls).toEqual(["find", "bind"]);
    expect(recorded).toEqual([]);
    expect(revokes).toEqual([]);
    expect(moves).toEqual([]);
  });

  test("an IPv4 peer is one address however the proxy listens", () => {
    expect(egressClientAddressOf("10.244.1.7")).toBe(address("10.244.1.7"));
    expect(egressClientAddressOf("::ffff:10.244.1.7")).toBe(
      address("10.244.1.7"),
    );
    expect(egressClientAddressOf("::FFFF:0a f4:0107")).toBeNull();
    expect(egressClientAddressOf("::ffff:af4:107")).toBe(address("10.244.1.7"));
    expect(egressClientAddressOf("FD00:10:244:1:0:0:0:7")).toBe(
      address("fd00:10:244:1::7"),
    );
    for (const text of ["", "undefined", "host.example", "fe80::1%eth0"]) {
      expect(egressClientAddressOf(text)).toBeNull();
    }
  });
});

/**
 * One token's binding as the database keeps it: waiting for its worker's
 * bind, an address, or revoked.
 */
function startBoundToken() {
  let binding: "pending" | "revoked" | EgressClientAddress = "pending";
  const revokes: string[] = [];
  const moves: EgressForwardMove[] = [];
  const compare = (client: EgressClientAddress): EgressForwardBindFinding =>
    binding === "pending"
      ? { outcome: "unbound" }
      : binding === "revoked"
        ? { outcome: "gone" }
        : binding === client
          ? { outcome: "held" }
          : { outcome: "moved", first: binding };
  const deps: EgressForwardServiceDeps = {
    read: {
      async find() {
        return binding === "revoked"
          ? { outcome: "invalid_token" }
          : LISTED("public");
      },
      async identity() {
        if (binding === "revoked") return null;
        return {
          workspaceId: WORKSPACE,
          sessionId: SESSION,
          attemptId: ATTEMPT,
          turnSequence: 7,
          agentId: AGENT,
          binding: binding === "pending" ? "start_bind_pending" : binding,
        };
      },
      boundAt: async () => [],
    },
    binding: {
      async bind({ client }) {
        return compare(client);
      },
      async start({ client }) {
        if (binding === "pending") binding = client;
        const found = compare(client);
        return found.outcome === "unbound" ? { outcome: "gone" } : found;
      },
      async revoke({ first }) {
        if (binding !== first) return { revoked: false };
        binding = "revoked";
        revokes.push(first);
        return { revoked: true, attemptId: ATTEMPT, sessionId: SESSION };
      },
    },
    mark: { mark: async () => "marked" },
    recordAccess: async () => {},
    revoked: (move) => moves.push(move),
    credentialRoute: async () => false,
    modelEndpoint: async () => false,
    credentialHosts: async () => [],
    installationHosts: async () => ["db.internal"],
    recordDenial: async () => {},
    recordFailed: () => {},
  };
  const forward = createEgressForwardService(deps);
  const tokenHash = crypto.getRandomValues(new Uint8Array(32));
  return {
    start: (client: string) =>
      forward.start({ tokenHash, client: address(client) }),
    answer: (client: string) =>
      forward.answer({
        tokenHash,
        host: "api.example.com",
        port: 443,
        client: address(client),
        entryRules: false,
      }),
    who: (client: string) =>
      forward.who({ tokenHash, client: address(client) }),
    revoke: () => {
      binding = "revoked";
    },
    revokes,
    moves,
  };
}

describe("whose attempt a token the proxy let through is", () => {
  const NAMED = {
    identity: {
      workspace_id: WORKSPACE,
      session_id: SESSION,
      attempt_id: ATTEMPT,
      turn_id: "7",
      agent_id: AGENT,
    },
  };

  test("a token held to the asking address names its attempt and running turn", async () => {
    const token = startBoundToken();
    await token.start("10.0.3.2");
    expect(await token.who("10.0.3.2")).toEqual(NAMED);
    // The proxy's other spelling of the same peer is the same peer.
    expect(await token.who("::ffff:10.0.3.2")).toEqual(NAMED);
  });

  test("from another address, before its bind, or once revoked it names no one and revokes nothing", async () => {
    const token = startBoundToken();
    expect(await token.who("10.0.3.2")).toEqual({ identity: null });
    await token.start("10.0.3.2");
    expect(await token.who("10.0.9.9")).toEqual({ identity: null });
    expect(token.revokes).toEqual([]);
    expect(token.moves).toEqual([]);
    token.revoke();
    expect(await token.who("10.0.3.2")).toEqual({ identity: null });
  });

  test("what the attempt does not have is left out, not sent as null", async () => {
    const tokenHash = crypto.getRandomValues(new Uint8Array(32));
    const unused = async (): Promise<never> => {
      throw new Error("not asked");
    };
    const forward = createEgressForwardService({
      read: {
        find: unused,
        identity: async () => ({
          workspaceId: null,
          sessionId: SESSION,
          attemptId: ATTEMPT,
          turnSequence: null,
          agentId: null,
          binding: "10.0.3.2",
        }),
        boundAt: unused,
      },
      binding: { bind: unused, start: unused, revoke: unused },
      mark: { mark: unused },
      recordAccess: unused,
      revoked: () => {},
      credentialRoute: unused,
      modelEndpoint: unused,
      credentialHosts: unused,
      installationHosts: unused,
      recordDenial: unused,
      recordFailed: () => {},
    });
    expect(
      await forward.who({ tokenHash, client: address("10.0.3.2") }),
    ).toEqual({ identity: { session_id: SESSION, attempt_id: ATTEMPT } });
  });
});

describe("the token its worker binds at the attempt's start", () => {
  test("after the worker's bind, a thief's first question revokes the token", async () => {
    const token = startBoundToken();
    expect(await token.start("10.0.3.2")).toEqual({ bound: true });
    expect(await token.answer("10.0.9.9")).toEqual(STALE);
    expect(token.revokes).toEqual(["10.0.3.2"]);
    expect(token.moves).toMatchObject([
      { firstAddress: "10.0.3.2", otherAddress: "10.0.9.9" },
    ]);
    // Revoked, the worker's own questions open nothing either.
    expect(await token.answer("10.0.3.2")).toEqual(STALE);
  });

  test("before the worker's bind, a question opens nothing and binds nothing", async () => {
    const token = startBoundToken();
    expect(await token.answer("10.0.9.9")).toEqual(STALE);
    expect(token.revokes).toEqual([]);
    // The worker's bind still takes it, and its own questions are judged.
    expect(await token.start("10.0.3.2")).toEqual({ bound: true });
    expect(await token.answer("10.0.3.2")).toMatchObject({
      answer: { decision: "allow" },
    });
  });

  test("a bind sent again from the same address holds and revokes nothing", async () => {
    const token = startBoundToken();
    expect(await token.start("10.0.3.2")).toEqual({ bound: true });
    expect(await token.start("10.0.3.2")).toEqual({ bound: true });
    expect(token.revokes).toEqual([]);
    expect(await token.answer("10.0.3.2")).toMatchObject({
      answer: { decision: "allow" },
    });
  });

  test("a bind from another address revokes the token, and whoever bound it first is stale", async () => {
    const token = startBoundToken();
    // Whoever read the token bound it first; the worker's bind comes second.
    expect(await token.start("10.0.9.9")).toEqual({ bound: true });
    expect(await token.start("10.0.3.2")).toEqual({
      bound: false,
      elsewhere: true,
    });
    expect(token.revokes).toEqual(["10.0.9.9"]);
    expect(token.moves).toEqual([
      {
        attemptId: ATTEMPT,
        sessionId: SESSION,
        firstAddress: address("10.0.9.9"),
        otherAddress: address("10.0.3.2"),
        via: "start_bind",
      },
    ]);
    expect(await token.answer("10.0.9.9")).toEqual(STALE);
    expect(await token.start("10.0.9.9")).toEqual({
      bound: false,
      elsewhere: false,
    });
    expect(token.moves).toHaveLength(1);
  });
});
