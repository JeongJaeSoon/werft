import { describe, expect, test } from "bun:test";
import type { WorkspaceRole } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { ChannelMemberQuestion } from "./ports/channel-member-checkable.ts";
import type {
  SurfaceBindingRecord,
  SurfaceBindingStore,
} from "./ports/surface-binding-store.ts";
import { createSurfaceBindingService } from "./surface-binding-service.ts";

const WORKSPACE = "019a0000-0000-7000-8000-000000000001";
const AGENT = "019a0000-0000-7000-8000-000000000002";
const PEOPLE = {
  owner: "019a0000-0000-7000-8000-0000000000a1",
  manager: "019a0000-0000-7000-8000-0000000000a2",
  teamMember: "019a0000-0000-7000-8000-0000000000a3",
  outside: "019a0000-0000-7000-8000-0000000000a4",
};
type Person = keyof typeof PEOPLE;

const callerOf = (person: Person): Caller => {
  const role: WorkspaceRole = person === "owner" ? "owner" : "member";
  return callerFor(
    {
      kind: "user",
      id: PEOPLE[person],
      workspace_id: WORKSPACE,
      role,
      scopes: [],
    },
    { kind: "web" },
    "request-1",
  );
};

const row = (
  id: string,
  channelKind: SurfaceBindingRecord["channelKind"],
  channelId: string | null,
): SurfaceBindingRecord => ({
  id,
  workspaceId: WORKSPACE,
  agentId: AGENT,
  installationId: "installation-1",
  channelId,
  channelKind,
  mode: "on",
  listen: "free",
  m1JudgmentsPerHour: 12,
  reportMode: null,
  ceiling: { actions: [], disclosure: "full" },
  home: id === "in",
  memoryWritePolicy: "deny",
  agentAccount: false,
  agentAccountGuestPausedAt: null,
  sharedTools: false,
  sharedFiles: false,
  status: "ready",
  approvedAt: null,
  membership: null,
  muted: false,
  revision: 1,
  createdAt: new Date(0),
  revokedAt: null,
});
const ROWS = [
  row("in", "private_channel", "G0IN"),
  row("public", "public_channel", "C0PUBLIC"),
  row("out", "private_channel", "G0OUT"),
  row("unheard", null as never, "C0UNHEARD"),
  row("dm", "dm", null),
];

function bindings({
  checked = true,
  rows = ROWS,
}: {
  checked?: boolean;
  rows?: SurfaceBindingRecord[];
} = {}) {
  const asked: ChannelMemberQuestion[] = [];
  let written = 0;
  const service = createSurfaceBindingService({
    authorization: createAuthorizationPolicy({
      agents: {
        agentOf: async () => AGENT,
        relationTo: async (_workspace, _agent, userId) =>
          userId === PEOPLE.manager
            ? "manager"
            : userId === PEOPLE.teamMember
              ? "team_member"
              : null,
      },
    }),
    store: new Proxy({} as SurfaceBindingStore, {
      get: (_store, method) =>
        method === "list"
          ? async () => rows
          : async () => {
              written += 1;
              return { outcome: "not_found" };
            },
    }),
    channels: {
      kindOf: async () => "public_channel",
      sharingOf: async () => "internal",
    },
    guests: { guestsIn: async () => "absent" },
    ...(checked
      ? {
          members: {
            isMember: async (question) => {
              asked.push(question);
              return question.channelId === "G0IN";
            },
          },
        }
      : {}),
  });
  return { service, asked, written: () => written };
}

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => "ok",
    (error: { code?: string }) => error.code,
  );

describe("listing an agent's Slack channels", () => {
  test.each(["owner", "manager"] as const)(
    "%s reads every channel, and no one's membership is asked",
    async (person) => {
      const { service, asked } = bindings();
      const list = await service.listSlackBindings(callerOf(person), AGENT);
      expect(list.items.map(({ id }) => id)).toEqual(ROWS.map(({ id }) => id));
      expect(list.hidden_private_channels).toBe(0);
      expect(asked).toEqual([]);
    },
  );

  test("a team member reads the private channels they are in, and the rest as a count without an id", async () => {
    const { service, asked } = bindings();
    const list = await service.listSlackBindings(callerOf("teamMember"), AGENT);
    expect(list.items.map(({ id }) => id)).toEqual(["in", "public", "dm"]);
    expect(list.hidden_private_channels).toBe(2);
    expect(JSON.stringify(list)).not.toMatch(/G0OUT|C0UNHEARD|"out"/);
    expect(asked[0]).toEqual({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: "G0IN",
      userId: PEOPLE.teamMember,
    });
  });

  test("a code channel is told of as any other: a private one to those in it alone", async () => {
    const code = ROWS.map((one) => ({ ...one, codeChannel: true }));
    const { service } = bindings({ rows: code });
    const list = await service.listSlackBindings(callerOf("teamMember"), AGENT);
    expect(list.items.map(({ id }) => id)).toEqual(["in", "public", "dm"]);
    expect(list.hidden_private_channels).toBe(2);
    expect(JSON.stringify(list)).not.toMatch(/G0OUT|C0UNHEARD|"out"/);
  });

  test("where no one can say who is in a channel, a team member reads no private one", async () => {
    const { service } = bindings({ checked: false });
    const list = await service.listSlackBindings(callerOf("teamMember"), AGENT);
    expect(list.items.map(({ id }) => id)).toEqual(["public", "dm"]);
    expect(list.hidden_private_channels).toBe(3);
  });

  test("someone outside the agent reads no list", async () => {
    const { service } = bindings();
    expect(
      await codeOf(service.listSlackBindings(callerOf("outside"), AGENT)),
    ).not.toBe("ok");
  });

  test("a team member connects, changes, stops and removes no channel", async () => {
    const { service, written } = bindings();
    const caller = callerOf("teamMember");
    const writes = [
      service.putSlackBinding(caller, AGENT, {
        channel_id: "C0PUBLIC",
        mode: "on",
        home: false,
      }),
      service.patchSlackBinding(caller, AGENT, {
        channel_id: "C0PUBLIC",
        listen: "mention",
      }),
      service.emergencyStopSlackBinding(caller, AGENT, "public", {
        reason: "stop",
      }),
      service.removeSlackBinding(caller, AGENT, "public"),
      service.approveSlackBinding(caller, AGENT, "public", { revision: 1 }),
    ];
    for (const write of writes) expect(await codeOf(write)).toBe("FORBIDDEN");
    expect(written()).toBe(0);
  });
});
