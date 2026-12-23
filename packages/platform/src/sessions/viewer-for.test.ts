import { describe, expect, test } from "bun:test";
import { scopesForRole } from "@werft-ai/contracts";
import { callerFor } from "../access-control/policy.ts";
import { viewerFor } from "./session-viewer.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USER = "019a0000-0000-7000-8000-0000000000c1";
const CONVERSATION = "019a0000-0000-7000-8000-00000000c0a1";
const AGENT = crypto.randomUUID();

const caller = callerFor(
  {
    kind: "user",
    id: USER,
    workspace_id: WORKSPACE,
    role: "member",
    scopes: [...scopesForRole("member")],
  },
  { kind: "web" },
  "r",
);

// 94S-2270: a read across sessions takes the channels the policy confirmed.
describe("the viewer a read across sessions takes", () => {
  test("holds the usable agents and the confirmed channels, whatever is still being read", async () => {
    const seen = await viewerFor(
      {
        privateChannelsOf: async () => ({
          conversationIds: [CONVERSATION],
          agentIds: [AGENT],
          pending: true,
        }),
      },
      caller,
    );
    expect(seen).toEqual({
      viewer: {
        userId: USER,
        apiKeyId: null,
        keyAgentId: null,
        agentIds: [AGENT],
        privateChannels: [CONVERSATION],
      },
    });
  });

  test("a guest's narrower doors go with it", async () => {
    const guest = { publicIn: [CONVERSATION], dms: true };
    const { viewer } = await viewerFor(
      {
        privateChannelsOf: async () => ({
          conversationIds: [],
          agentIds: [AGENT],
          pending: false,
          guest,
        }),
      },
      caller,
    );
    expect(viewer.guest).toEqual(guest);
  });

  test("a policy with no private channel reader holds none", async () => {
    const { viewer } = await viewerFor({}, caller);
    expect(viewer.privateChannels).toEqual([]);
    expect(viewer.agentIds).toEqual([]);
  });
});
