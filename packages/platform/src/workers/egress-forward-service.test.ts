import { describe, expect, test } from "bun:test";
import {
  createEgressForwardService,
  type EgressForwardServiceDeps,
  forwardHostOf,
} from "./egress-forward-service.ts";
import type { EgressForwardFinding } from "./ports/egress-forward.ts";

const WORKSPACE = crypto.randomUUID();

function service(
  finding: EgressForwardFinding,
  over: Partial<EgressForwardServiceDeps> = {},
) {
  const calls: string[] = [];
  const recorded: Array<{ host: string; port: number }> = [];
  const found: Array<{ host: string; port: number }> = [];
  const deps: EgressForwardServiceDeps = {
    read: {
      async find({ host, port }) {
        calls.push("find");
        found.push({ host, port });
        return finding;
      },
    },
    async credentialRoute() {
      calls.push("credentialRoute");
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
    async recordDenial({ host, port }) {
      recorded.push({ host, port });
    },
    recordFailed() {
      calls.push("recordFailed");
    },
    ...over,
  };
  const tokenHash = crypto.getRandomValues(new Uint8Array(32));
  const answer = (host = "api.example.com", port = 443) =>
    createEgressForwardService(deps).answer({ tokenHash, host, port });
  return { answer, calls, recorded, found };
}

const LISTED = (network: "public" | "private"): EgressForwardFinding => ({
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
    expect(calls).toEqual(["find"]);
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
    expect(recorded).toEqual([{ host: "mcp.example.com", port: 443 }]);
    expect(calls).toEqual(["find", "credentialRoute"]);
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
    expect(calls).toEqual(["find", "recordFailed"]);
  });
});
