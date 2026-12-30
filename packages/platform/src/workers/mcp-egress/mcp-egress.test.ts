import { describe, expect, test } from "bun:test";
import type {
  McpCallRefusalRecord,
  McpEgressStore,
  McpRefusalRecord,
  McpSessionState,
} from "../ports/mcp-egress.ts";
import { createMcpEgress, uuidV5 } from "./mcp-egress.ts";

// A session whose release named the retired catalog server `fake`.
const state: McpSessionState = {
  ownerId: "owner-a",
  agentId: "agent-1",
  releaseId: "rel-1",
  server: "fake",
  turnId: "turn-1",
  actor: null,
};
const fenced = { sessionId: "sess-1", attemptId: "att-1" };
const call = (tool: string | null, method: string | null = "tools/call") => ({
  server: "fake",
  rpc: { method, tool },
  regrant: false,
});

function egress(
  current: Partial<McpSessionState> | null = {},
  options: { failRecord?: boolean } = {},
) {
  const recorded: (McpRefusalRecord | McpCallRefusalRecord)[] = [];
  const store: McpEgressStore = {
    async sessionState() {
      return current === null ? null : { ...state, ...current };
    },
    async recordRefusal(record) {
      if (options.failRecord) throw new Error("db down");
      recorded.push(record);
    },
  };
  const errors: unknown[] = [];
  const decide = createMcpEgress({
    store,
    onReceiptError: (error) => errors.push(error),
  });
  return { decide, recorded, errors };
}

describe("createMcpEgress", () => {
  test("never grants the retired server: every exchange is CREDENTIAL_UNBOUND, not asked again", async () => {
    const { decide } = egress();
    for (const request of [
      call("whoami"),
      call(null, "initialize"),
      call(null, "tools/list"),
      call(null, "notifications/initialized"),
      call(null, null),
      call(null, "resources/read"),
    ]) {
      expect(await decide(fenced, request)).toEqual({
        kind: "refused",
        status: 403,
        code: "CREDENTIAL_UNBOUND",
        message:
          "The MCP server changed in the catalog since this attempt was claimed",
        receiptId: expect.any(String),
        agent: expect.objectContaining({ code: "mcp_server_unavailable" }),
      });
    }
  });

  test("refuses another name, or a session with no retired server, as FORBIDDEN without a receipt", async () => {
    const { decide, recorded } = egress();
    expect(
      await decide(fenced, { ...call("whoami"), server: "other" }),
    ).toMatchObject({ kind: "refused", code: "FORBIDDEN" });
    expect(await egress(null).decide(fenced, call("whoami"))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(
      await egress({ server: null }).decide(fenced, call("whoami")),
    ).toMatchObject({ code: "FORBIDDEN" });
    expect(recorded).toEqual([]);
  });

  test("the refusal is one catalog_moved receipt per turn", async () => {
    const { decide, recorded } = egress();
    const first = await decide(fenced, call("whoami"));
    const again = await decide(fenced, call(null, "tools/list"));
    expect(first.kind === "refused" && first.receiptId).toBe(
      uuidV5(
        JSON.stringify(["att-1", "fake", "catalog_moved", "turn-1", "failed"]),
      ),
    );
    expect(again).toEqual(first);
    expect(recorded).toHaveLength(2);
    expect(new Set(recorded.map((r) => r.id)).size).toBe(1);
    expect(recorded[0]).toMatchObject({
      ownerId: "owner-a",
      sessionId: "sess-1",
      turnId: "turn-1",
      status: "failed",
      result: {
        attempt_id: "att-1",
        agent_id: "agent-1",
        release_id: "rel-1",
        server_id: "fake",
        reason: "catalog_moved",
      },
    });
  });

  test("an exchange cut under way is an unknown receipt of its own", async () => {
    const { decide, recorded } = egress();
    const cut = await decide(fenced, { ...call("whoami"), regrant: true });
    const fresh = await decide(fenced, call("whoami"));
    expect(recorded.map((r) => r.status)).toEqual(["unknown", "failed"]);
    expect(cut.kind === "refused" && cut.receiptId).not.toBe(
      fresh.kind === "refused" && fresh.receiptId,
    );
  });

  test("a receipt that cannot be written leaves the refusal standing", async () => {
    const { decide, errors } = egress({}, { failRecord: true });
    const refused = await decide(fenced, call("whoami"));
    expect(refused).toMatchObject({
      kind: "refused",
      code: "CREDENTIAL_UNBOUND",
    });
    expect(refused).not.toHaveProperty("receiptId");
    expect(errors).toHaveLength(1);
  });
});

describe("uuidV5", () => {
  test("is a stable version 5 UUID", () => {
    const id = uuidV5("x");
    expect(id).toBe(uuidV5("x"));
    expect(id).not.toBe(uuidV5("y"));
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
