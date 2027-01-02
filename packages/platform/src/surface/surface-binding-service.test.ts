import { describe, expect, test } from "bun:test";
import type {
  AuthorizationDecision,
  SlackChannelSharing,
  SurfaceChannelKind,
} from "@werft-ai/contracts";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { testCaller } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/index.ts";
import type {
  ChannelArchivedReadable,
  ChannelGuestsReadable,
} from "./ports/channel-kind-readable.ts";
import type {
  SurfaceBindingRecord,
  SurfaceBindingStore,
} from "./ports/surface-binding-store.ts";
import {
  createSurfaceBindingService,
  surfaceBindingView,
} from "./surface-binding-service.ts";

const WORKSPACE = "019a0000-0000-7000-8000-000000000001";
const AGENT = "019a0000-0000-7000-8000-000000000002";
const caller = testCaller(WORKSPACE);

function recordOf(
  overrides: Partial<SurfaceBindingRecord> = {},
): SurfaceBindingRecord {
  return {
    id: "binding-1",
    workspaceId: WORKSPACE,
    agentId: AGENT,
    installationId: "installation-1",
    channelId: "G0PRIVATE",
    channelKind: "private_channel",
    mode: "on",
    listen: "free",
    m1JudgmentsPerHour: 12,
    reportMode: null,
    ceiling: { actions: [], disclosure: "full" },
    home: false,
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
    ...overrides,
  };
}

type Guests = Awaited<ReturnType<ChannelGuestsReadable["guestsIn"]>>;
const NO_GUESTS: ChannelGuestsReadable = { guestsIn: async () => "absent" };

function service(
  kindOf: (channelId: string) => Promise<SurfaceChannelKind>,
  overrides: Partial<SurfaceBindingStore> = {},
  sharing: SlackChannelSharing | null = "internal",
  guests: Guests = "absent",
  archived?: ChannelArchivedReadable,
) {
  const asked: string[] = [];
  const sharingAsked: string[] = [];
  const actions: string[] = [];
  const stored: SurfaceChannelKind[] = [];
  // Each save's report mode as the store got it: absent, null or a mode.
  const reportModes: unknown[] = [];
  const store: SurfaceBindingStore = {
    emergencyStop: async () => ({ outcome: "not_found" }),
    removeGone: async () => ({ outcome: "not_found" }),
    async set(input) {
      stored.push(input.channelKind);
      reportModes.push("reportMode" in input ? input.reportMode : "absent");
      return {
        outcome: "set",
        receiptId: "receipt-1",
        droppedBuffered: 0,
        binding: {
          id: "binding-1",
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          installationId: "installation-1",
          channelId: input.channelId,
          channelKind: input.channelKind,
          mode: input.mode,
          listen: input.listen ?? "free",
          m1JudgmentsPerHour: input.m1JudgmentsPerHour ?? 12,
          reportMode: input.reportMode ?? null,
          ceiling: input.ceiling,
          home: input.home,
          memoryWritePolicy: "deny",
          agentAccount: input.agentAccount ?? false,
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
        },
      };
    },
    change: async () => ({ outcome: "not_found" }),
    findLiveSlackChannel: async () => null,
    findPendingApproval: async () => null,
    wasRejected: async () => false,
    requireApproval: async () => null,
    approve: async () => ({ outcome: "not_found" }),
    reject: async () => ({ outcome: "not_found" }),
    observeLifecycle: async () => true,
    botLeft: async () => true,
    channelKindChanged: async () => ({
      binding: "unchanged",
      moves: [],
      keptPrivate: [],
      keptChosen: [],
      unchanged: [],
      skipped: [],
      told: false,
    }),
    channelDeleted: async () => true,
    channelNotFound: async () => "unchanged",
    botRemovedFrom: async () => false,
    lastLeaveNoted: async () => null,
    recordJoin: async () => true,
    recordExternalShared: async () => null,
    unconfirmExternalShared: async () => {},
    endEmergencyStop: async () => ({ outcome: "not_found" }),
    findBinding: async () => null,
    ...overrides,
    list: async () => [],
    resolveSlackChannel: async () => null,
    ensureDmBinding: async () => null,
    ensureInvitedChannel: async () => null,
    setMembership: async (_id, membership) => membership,
  };
  const bindings = createSurfaceBindingService({
    authorization: {
      authorize: async (request) => {
        actions.push(request.action);
        return { outcome: "allow", reason_code: "ok" } as AuthorizationDecision;
      },
    },
    store,
    channels: {
      async kindOf(_workspaceId, _agentId, channelId) {
        asked.push(channelId);
        return kindOf(channelId);
      },
      async sharingOf(_workspaceId, _agentId, channelId) {
        sharingAsked.push(channelId);
        return sharing;
      },
    },
    guests: { guestsIn: async () => guests },
    ...(archived === undefined ? {} : { archived }),
  });
  return { bindings, asked, sharingAsked, stored, actions, reportModes };
}

async function codeOf(work: Promise<unknown>) {
  try {
    await work;
  } catch (error) {
    if (error instanceof SessionServiceError) return error.code;
    throw error;
  }
  return "ok";
}

describe("a refused binding names why in details.reason_code", () => {
  async function refusalOf(work: Promise<unknown>) {
    try {
      await work;
    } catch (error) {
      if (error instanceof SessionServiceError) {
        return { code: error.code, details: error.details };
      }
      throw error;
    }
    return null;
  }
  const put = (bindings: ReturnType<typeof service>["bindings"]) =>
    bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      mode: "on",
      home: true,
    });

  test("each refusal a client words for itself carries its code", async () => {
    for (const [outcome, code, reason_code] of [
      ["not_installed", "SLACK_NOT_INSTALLED", "not_installed"],
      ["conflict", "REVISION_CONFLICT", "conflict"],
      ["pending_home", "BAD_REQUEST", "pending_home"],
    ] as const) {
      const { bindings } = service(async () => "public_channel", {
        set: async () => ({ outcome }),
      });
      expect(await refusalOf(put(bindings))).toEqual({
        code,
        details: { reason_code },
      });
    }
    const dm = service(async () => "dm");
    expect(await refusalOf(put(dm.bindings))).toEqual({
      code: "BAD_REQUEST",
      details: { reason_code: "dm_channel" },
    });
    const moved = service(async () => "public_channel", {
      approve: async () => ({ outcome: "conflict" }),
    });
    expect(
      await refusalOf(
        moved.bindings.approveSlackBinding(caller, AGENT, "binding-1", {
          revision: 1,
        }),
      ),
    ).toEqual({
      code: "REVISION_CONFLICT",
      details: { reason_code: "not_pending" },
    });
  });
});

describe("taking a channel that is not deleted off the list", () => {
  const removing = (
    archived: ChannelArchivedReadable,
    channelId: string | null = "C0OLD",
  ) => {
    const removals: (boolean | undefined)[] = [];
    const { bindings } = service(
      async () => "public_channel",
      {
        removeGone: async (input) => {
          removals.push(input.archived);
          return input.archived
            ? { outcome: "removed", bindingId: "binding-1", receiptId: "r" }
            : { outcome: "conflict", channelId };
        },
      },
      "internal",
      "absent",
      archived,
    );
    return {
      removals,
      answer: () => bindings.removeSlackBinding(caller, AGENT, "binding-1"),
    };
  };

  test("goes on once Slack says the channel is archived", async () => {
    const asked: string[] = [];
    const { answer, removals } = removing(async (_workspace, _agent, id) => {
      asked.push(id);
      return true;
    });
    expect(await answer()).toEqual({
      surface_binding_id: "binding-1",
      receipt_id: "r",
    });
    expect(asked).toEqual(["C0OLD"]);
    expect(removals).toEqual([undefined, true]);
  });

  test("is refused, and Slack not asked, for one that names no channel", async () => {
    const { answer, removals } = removing(async () => true, null);
    expect(await answer().catch((error) => error)).toMatchObject({
      code: "REVISION_CONFLICT",
    });
    expect(removals).toEqual([undefined]);
  });

  test.each<[string, ChannelArchivedReadable, string, string]>([
    ["says it is not", async () => false, "REVISION_CONFLICT", "not_gone"],
    [
      "does not answer",
      async () => {
        throw new Error("no answer");
      },
      "BACKEND_UNAVAILABLE",
      "slack_unavailable",
    ],
  ])("is refused when Slack %s", async (_name, archived, code, reason_code) => {
    const { answer, removals } = removing(archived);
    expect(await answer().catch((error) => error)).toMatchObject({
      code,
      details: { reason_code },
    });
    expect(removals).toEqual([undefined]);
  });
});

describe("a Slack binding's report mode (94S-2194)", () => {
  test("a save names the mode it picks, null picks none, and one without it leaves the store's", async () => {
    const { bindings, reportModes } = service(async () => "public_channel");
    const put = (report_mode?: "notify_only" | null) =>
      bindings.putSlackBinding(caller, AGENT, {
        channel_id: "C0OPS",
        mode: "on",
        home: false,
        ...(report_mode === undefined ? {} : { report_mode }),
      });
    expect((await put("notify_only")).slack_binding.report_mode).toBe(
      "notify_only",
    );
    expect((await put(null)).slack_binding.report_mode).toBeNull();
    await put();
    expect(reportModes).toEqual(["notify_only", null, "absent"]);
  });
});

describe("a change of some of a Slack channel's settings", () => {
  type Change = Parameters<SurfaceBindingStore["change"]>[0];
  function changing(
    sharing: SlackChannelSharing | null = "internal",
    guests: Guests = "absent",
  ) {
    const changes: Change[] = [];
    const { bindings, sharingAsked } = service(
      async () => "public_channel",
      {
        change: async (input) => {
          changes.push(input);
          return {
            outcome: "set",
            receiptId: "receipt-1",
            droppedBuffered: 0,
            binding: recordOf({ channelKind: "public_channel" }),
          };
        },
      },
      sharing,
      guests,
    );
    return { bindings, changes, sharingAsked };
  }

  test("the store gets what was named and nothing filled in for the rest", async () => {
    const { bindings, changes, sharingAsked } = changing();
    for (const change of [
      { listen: "mention" },
      { report_mode: null },
      { agent_account: false },
      { home: true },
      { mode: "on", reason: "checked" },
    ] as const)
      await bindings.patchSlackBinding(caller, AGENT, {
        channel_id: "C0OPS",
        ...change,
      });
    expect(
      changes.map(
        ({
          principal: _p,
          workspaceId: _w,
          agentId: _a,
          channelId,
          channelKind,
          ...named
        }) => {
          expect([channelId, channelKind]).toEqual(["C0OPS", "public_channel"]);
          return named;
        },
      ),
    ).toEqual([
      { listen: "mention" },
      { reportMode: null },
      { agentAccount: false },
      { home: true },
      { mode: "on", reason: "checked" },
    ]);
    // None of them turns on what another organization's people would read.
    expect(sharingAsked).toEqual([]);
  });

  test("turning tools or files on in a shared channel asks Slack first who shares it", async () => {
    for (const change of [{ shared_tools: true }, { shared_files: true }]) {
      const { bindings, changes, sharingAsked } = changing("external");
      await bindings.patchSlackBinding(caller, AGENT, {
        channel_id: "C0OPS",
        ...change,
      });
      expect([sharingAsked, changes.length]).toEqual([["C0OPS"], 1]);
    }
  });

  test("neither is turned on while Slack does not say who shares it, and either is turned off", async () => {
    for (const named of ["shared_tools", "shared_files"] as const) {
      const { bindings, changes } = changing(null);
      const save = (on: boolean) =>
        bindings.patchSlackBinding(caller, AGENT, {
          channel_id: "C0OPS",
          [named]: on,
        });
      expect(
        await save(true).catch((error: SessionServiceError) => error.details),
      ).toEqual({ reason_code: "sharing_unknown" });
      expect(changes).toEqual([]);
      await save(false);
      expect(changes).toHaveLength(1);
    }
  });

  test("it refuses what the whole save refuses, before the store", async () => {
    const shared = changing("external");
    const guest = changing("internal", "present");
    for (const [bindings, change, reason_code] of [
      [shared.bindings, { listen: "free" }, "external_shared_channel"],
      [
        shared.bindings,
        { agent_account: true },
        "agent_account_external_shared",
      ],
      [guest.bindings, { agent_account: true }, "guest_in_channel"],
    ] as const)
      expect(
        await bindings
          .patchSlackBinding(caller, AGENT, { channel_id: "C0OPS", ...change })
          .catch((error: SessionServiceError) => error.details),
      ).toEqual({ reason_code });
    expect([...shared.changes, ...guest.changes]).toEqual([]);
  });

  test("a channel never bound is a 404", async () => {
    const { bindings } = service(async () => "public_channel");
    expect(
      await bindings
        .patchSlackBinding(caller, AGENT, { channel_id: "C0OPS", mode: "on" })
        .catch((error: SessionServiceError) => error.code),
    ).toBe("NOT_FOUND");
  });
});

describe("a Slack binding's listen setting (94S-2013)", () => {
  test("a channel another organization shares, bound with no setting named, starts at mentions only", async () => {
    const starts: unknown[] = [];
    for (const sharing of ["external", "internal", null] as const) {
      const { bindings } = service(
        async () => "public_channel",
        {
          async set(input) {
            starts.push([input.listen, input.newListen]);
            return {
              outcome: "set",
              receiptId: "receipt-1",
              droppedBuffered: 0,
              binding: recordOf({}),
            };
          },
        },
        sharing,
      );
      await bindings.putSlackBinding(caller, AGENT, {
        channel_id: "C0OPS",
        mode: "on",
        home: false,
      });
    }
    expect(starts).toEqual([
      [undefined, "mention"],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  test("a whole save carries the revision it was decided on, or that it saw no binding", async () => {
    const seen: unknown[] = [];
    const { bindings } = service(async () => "public_channel", {
      async set(input) {
        seen.push(input.expectedRevision);
        return { outcome: "conflict" };
      },
    });
    for (const revision of [{ expected_revision: 3 }, {}])
      await bindings
        .putSlackBinding(caller, AGENT, {
          channel_id: "C0OPS",
          mode: "on",
          home: false,
          ...revision,
        })
        .catch(() => undefined);
    expect(seen).toEqual([3, null]);
  });

  test("a save names the setting it changes, and one without it leaves the store's", async () => {
    const { bindings } = service(async () => "public_channel");
    const narrowed = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      mode: "on",
      listen: "mention",
      home: false,
    });
    const unnamed = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      mode: "on",
      home: false,
    });
    expect([
      narrowed.slack_binding.listen,
      unnamed.slack_binding.listen,
    ]).toEqual(["mention", "free"]);
  });

  test("a channel another organization shares refuses free, by name, and saves mention and off", async () => {
    const shared = service(async () => "public_channel", {}, "external");
    const put = (listen: "free" | "mention" | "off") =>
      shared.bindings.putSlackBinding(caller, AGENT, {
        channel_id: "C0SHARED",
        mode: "on",
        listen,
        home: false,
      });
    const refused = await put("free").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect((refused as SessionServiceError).code).toBe("BAD_REQUEST");
    expect((refused as SessionServiceError).details).toEqual({
      reason_code: "external_shared_channel",
    });
    expect(shared.stored).toEqual([]);
    expect((await put("mention")).slack_binding.listen).toBe("mention");
    expect((await put("off")).slack_binding.listen).toBe("off");
    // A save that leaves listening as it is binds the channel all the same.
    const unnamed = await shared.bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0SHARED",
      mode: "on",
      home: false,
    });
    expect(unnamed.slack_binding.external_surface_id).toBe("C0SHARED");
  });

  test("free is saved when Slack cannot tell whether the channel is shared: each post is judged again", async () => {
    const { bindings } = service(async () => "public_channel", {}, null);
    const saved = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      mode: "on",
      listen: "free",
      home: false,
    });
    expect(saved.slack_binding.listen).toBe("free");
  });
});

describe("a channel's agent account switch", () => {
  function recording(
    sharing: SlackChannelSharing | null,
    guests: Guests = "absent",
  ) {
    const sent: unknown[] = [];
    const t = service(
      async () => "public_channel",
      {
        async set(input) {
          sent.push("agentAccount" in input ? input.agentAccount : "absent");
          return {
            outcome: "set",
            receiptId: "receipt-1",
            droppedBuffered: 0,
            binding: recordOf({ agentAccount: input.agentAccount ?? false }),
          };
        },
      },
      sharing,
      guests,
    );
    return { ...t, sent };
  }
  const put = (
    bindings: ReturnType<typeof service>["bindings"],
    agent_account?: boolean,
  ) =>
    bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      mode: "on",
      listen: "mention",
      home: false,
      ...(agent_account === undefined ? {} : { agent_account }),
    });

  test("a save that does not name it reads off and leaves the store's", async () => {
    const t = recording("internal");
    expect((await put(t.bindings)).slack_binding.agent_account).toBe(false);
    expect(t.sent).toEqual(["absent"]);
  });

  test("the view says when a guest paused it, and null while it is not", () => {
    expect(
      surfaceBindingView(
        recordOf({
          agentAccount: true,
          agentAccountGuestPausedAt: new Date("2026-12-16T09:00:00.000Z"),
        }),
      ),
    ).toMatchObject({
      agent_account: true,
      agent_account_guest_paused_at: "2026-12-16T09:00:00.000Z",
    });
    expect(surfaceBindingView(recordOf({ agentAccount: true }))).toMatchObject({
      agent_account_guest_paused_at: null,
    });
  });

  test("on is saved where Slack says no other organization shares the channel; off is saved without asking", async () => {
    const on = recording("internal");
    expect((await put(on.bindings, true)).slack_binding.agent_account).toBe(
      true,
    );
    const off = recording(null, "present");
    expect((await put(off.bindings, false)).slack_binding.agent_account).toBe(
      false,
    );
    expect([on.sent, off.sent]).toEqual([[true], [false]]);
  });

  test("on is refused by name where the channel is shared or has a guest, or Slack cannot say, and the store is never reached", async () => {
    for (const [sharing, guests, reason_code] of [
      ["external", "absent", "agent_account_external_shared"],
      [null, "absent", "sharing_unknown"],
      ["internal", "present", "guest_in_channel"],
      ["internal", "unknown", "guest_unknown"],
    ] as const) {
      const t = recording(sharing, guests);
      const refused = await put(t.bindings, true).catch(
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(SessionServiceError);
      expect(refused).toMatchObject({
        code: "BAD_REQUEST",
        details: { reason_code },
      });
      expect(t.sent).toEqual([]);
    }
  });

  test("a caller the policy refuses never reaches the store", async () => {
    let reached = false;
    const bindings = createSurfaceBindingService({
      authorization: {
        authorize: async () =>
          ({
            outcome: "deny",
            reason_code: "role",
            effective_scopes: [],
          }) as unknown as AuthorizationDecision,
      },
      store: {
        set: async () => {
          reached = true;
          return { outcome: "not_found" };
        },
      } as unknown as SurfaceBindingStore,
      channels: {
        kindOf: async () => "public_channel",
        sharingOf: async () => "internal",
      },
      guests: NO_GUESTS,
    });
    expect(await codeOf(put(bindings, true))).toBe("FORBIDDEN");
    expect(reached).toBe(false);
  });
});

describe("a Slack binding's channel kind is Slack's answer (94S-177)", () => {
  test("the kind Slack reports is stored, whatever the request said", async () => {
    const { bindings, asked, stored } = service(async () => "private_channel");
    const put = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0OPS",
      channel_kind: "public_channel",
      mode: "on",
      home: false,
    });
    expect(put.slack_binding.surface_kind).toBe("private_channel");
    expect(asked).toEqual(["C0OPS"]);
    expect(stored).toEqual(["private_channel"]);
  });

  test("the DM row asks Slack nothing; a channel Slack calls a DM is refused", async () => {
    const { bindings, asked, stored } = service(async () => "dm");
    await bindings.putSlackBinding(caller, AGENT, {
      channel_id: null,
      mode: "on",
      home: false,
    });
    expect(asked).toEqual([]);
    expect(
      await codeOf(
        bindings.putSlackBinding(caller, AGENT, {
          channel_id: "D0SOMEONE",
          mode: "on",
          home: false,
        }),
      ),
    ).toBe("BAD_REQUEST");
    expect(stored).toEqual(["dm"]);
  });
});

describe("a private channel waits for one of the agent's managers", () => {
  test("a refused home on a channel that waits is a 400, and the save is not retried as one", async () => {
    const { bindings } = service(async () => "private_channel", {
      set: async () => ({ outcome: "pending_home" }),
    });
    expect(
      await codeOf(
        bindings.putSlackBinding(caller, AGENT, {
          channel_id: "G0PRIVATE",
          mode: "on",
          home: true,
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  test.each([
    [
      "a person who changed it by name",
      { userId: "user-1", name: "Ada" },
      "slack",
      "Ada",
    ],
    ["no name once the person is gone", null, "web", null],
  ] as const)(
    "a channel's listen change reads who, when and where: %s",
    async (_name, by, via, byName) => {
      const at = new Date("2026-12-20T03:04:05.000Z");
      const { bindings } = service(async () => "private_channel", {
        set: async () => ({
          outcome: "set",
          receiptId: "receipt-1",
          droppedBuffered: 0,
          binding: recordOf({ listenChanged: { at, by, via } }),
        }),
      });
      const put = await bindings.putSlackBinding(caller, AGENT, {
        channel_id: "G0PRIVATE",
        mode: "on",
        home: false,
      });
      expect(put.slack_binding.listen_changed).toEqual({
        at: "2026-12-20T03:04:05.000Z",
        by_name: byName,
        via,
      });
    },
  );

  test.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    "a channel Slack said is shared: %p reads external_shared %p",
    async (externalShared, shown) => {
      const { bindings } = service(async () => "private_channel", {
        set: async () => ({
          outcome: "set",
          receiptId: "receipt-1",
          droppedBuffered: 0,
          binding: recordOf(
            externalShared === undefined ? {} : { externalShared },
          ),
        }),
      });
      const put = await bindings.putSlackBinding(caller, AGENT, {
        channel_id: "G0PRIVATE",
        mode: "on",
        home: false,
      });
      expect(put.slack_binding.external_shared).toBe(shown);
    },
  );

  test("a channel whose listen never changed reads null", async () => {
    const { bindings } = service(async () => "private_channel", {
      set: async () => ({
        outcome: "set",
        receiptId: "receipt-1",
        droppedBuffered: 0,
        binding: recordOf({ listenChanged: null }),
      }),
    });
    const put = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "G0PRIVATE",
      mode: "on",
      home: false,
    });
    expect(put.slack_binding.listen_changed).toBeNull();
  });

  test("a binding that waits reads as pending_approval with no approval time", async () => {
    const { bindings } = service(async () => "private_channel", {
      set: async () => ({
        outcome: "set",
        receiptId: "receipt-1",
        droppedBuffered: 0,
        binding: recordOf({ status: "pending_approval" }),
      }),
    });
    const put = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "G0PRIVATE",
      mode: "on",
      home: false,
    });
    expect(put.slack_binding.status).toBe("pending_approval");
    expect(put.slack_binding.approved_at).toBeUndefined();
  });

  test("a save says how many held messages it dropped", async () => {
    const { bindings } = service(async () => "public_channel", {
      set: async () => ({
        outcome: "set",
        receiptId: "receipt-1",
        droppedBuffered: 3,
        binding: recordOf({ listen: "mention" }),
      }),
    });
    const put = await bindings.putSlackBinding(caller, AGENT, {
      channel_id: "C0QUIET",
      mode: "on",
      listen: "mention",
      home: false,
    });
    expect(put.dropped_buffered).toBe(3);
  });

  function approver(
    resolved: Awaited<ReturnType<SurfaceBindingStore["approve"]>>,
    introductionFails = false,
  ) {
    const seen: unknown[] = [];
    const introduced: [string, string][] = [];
    const joined: string[] = [];
    const welcomed: string[] = [];
    const actions: string[] = [];
    const warned: { message: string; fields?: Record<string, unknown> }[] = [];
    const withJoin = createSurfaceBindingService({
      logger: {
        warn: (message, fields) =>
          warned.push({ message, fields: { ...fields } }),
      },
      authorization: {
        authorize: async (request) => {
          actions.push(request.action);
          return {
            outcome: "allow",
            reason_code: "ok",
          } as AuthorizationDecision;
        },
      },
      store: {
        ...({} as SurfaceBindingStore),
        approve: async (input) => {
          seen.push(input);
          return resolved;
        },
        reject: async (input) => {
          seen.push(input);
          return resolved;
        },
      },
      channels: {
        kindOf: async () => "private_channel",
        sharingOf: async () => "internal",
      },
      guests: NO_GUESTS,
      join: async (binding) => {
        joined.push(binding.id);
        return { state: "joined", error: null };
      },
      welcome: {
        welcome: async (_workspace, agentId) => {
          welcomed.push(agentId);
          return { status: "enqueued", channelId: "G0PRIVATE" };
        },
      },
      introductions: {
        approved: async (installationId, channelId) => {
          introduced.push([installationId, channelId]);
          if (introductionFails) throw new Error("database gone");
          return "queued";
        },
      },
    });
    return {
      bindings: withJoin,
      seen,
      joined,
      welcomed,
      actions,
      introduced,
      warned,
    };
  }

  test("an approval, or the same one replayed, releases the introduction a person's invite held", async () => {
    for (const outcome of [
      {
        outcome: "resolved" as const,
        receiptId: "receipt-2",
        binding: recordOf({ revision: 2 }),
      },
      { outcome: "replayed" as const, binding: recordOf({ revision: 2 }) },
    ]) {
      const t = approver(outcome);
      await t.bindings.approveSlackBinding(caller, AGENT, "binding-1", {
        revision: 1,
      });
      expect(t.introduced).toEqual([["installation-1", "G0PRIVATE"]]);
    }
  });

  test("an introduction that cannot be released leaves the approval as it landed", async () => {
    const t = approver(
      {
        outcome: "resolved",
        receiptId: "receipt-2",
        binding: recordOf({ revision: 2 }),
      },
      true,
    );
    const done = await t.bindings.approveSlackBinding(
      caller,
      AGENT,
      "binding-1",
      { revision: 1 },
    );
    expect(t.introduced).toEqual([["installation-1", "G0PRIVATE"]]);
    expect(done.receipt_id).toBe("receipt-2");
    expect(t.warned).toEqual([
      {
        message: "A channel introduction was not released",
        fields: {
          installationId: "installation-1",
          channelId: "G0PRIVATE",
          error: new Error("database gone"),
        },
      },
    ]);
  });

  test("a rejection, or an approval that did not land, releases no introduction", async () => {
    const rejected = approver({
      outcome: "resolved",
      receiptId: "receipt-3",
      binding: recordOf({ status: "revoked", revision: 2 }),
    });
    await rejected.bindings.rejectSlackBinding(caller, AGENT, "binding-1", {
      revision: 1,
    });
    const moved = approver({ outcome: "conflict" });
    await codeOf(
      moved.bindings.approveSlackBinding(caller, AGENT, "binding-1", {
        revision: 1,
      }),
    );
    expect([...rejected.introduced, ...moved.introduced]).toEqual([]);
  });

  test("approving asks binding.approve and joins the channel", async () => {
    const t = approver({
      outcome: "resolved",
      receiptId: "receipt-2",
      binding: recordOf({
        revision: 2,
        approvedAt: new Date("2026-11-09T00:00:00Z"),
      }),
    });
    const done = await t.bindings.approveSlackBinding(
      caller,
      AGENT,
      "binding-1",
      { revision: 1 },
    );
    expect(t.actions).toEqual(["binding.approve"]);
    expect(t.seen).toMatchObject([
      {
        bindingId: "binding-1",
        revision: 1,
      },
    ]);
    expect(done.receipt_id).toBe("receipt-2");
    expect(done.slack_binding.status).toBe("ready");
    expect(done.slack_binding.approved_at).toBe("2026-11-09T00:00:00.000Z");
    expect(t.joined).toEqual(["binding-1"]);
  });

  test("a join Slack answers channel_not_found replies with the binding as stored, not the one it started from", async () => {
    const withJoin = createSurfaceBindingService({
      authorization: {
        authorize: async () =>
          ({ outcome: "allow", reason_code: "ok" }) as AuthorizationDecision,
      },
      store: {
        ...({} as SurfaceBindingStore),
        approve: async () => ({
          outcome: "resolved",
          receiptId: "receipt-2",
          binding: recordOf({ revision: 2, home: true }),
        }),
        findLiveSlackChannel: async () =>
          recordOf({ status: "gone", home: false, revision: 3 }),
      },
      channels: {
        kindOf: async () => "private_channel",
        sharingOf: async () => "internal",
      },
      guests: NO_GUESTS,
      join: async () => ({
        state: "awaiting_invite",
        error: "channel_not_found",
      }),
    });
    const done = await withJoin.approveSlackBinding(
      caller,
      AGENT,
      "binding-1",
      { revision: 1 },
    );
    // Before: the reply merged Slack's answer into the binding it began
    // with, ready and home, while the store had made it gone.
    expect(done.slack_binding).toMatchObject({
      status: "gone",
      home: false,
      revision: 3,
    });
  });

  test("rejecting does not join; the same decision again replays with no receipt", async () => {
    const rejected = approver({
      outcome: "resolved",
      receiptId: "receipt-3",
      binding: recordOf({ status: "revoked", revision: 2 }),
    });
    await rejected.bindings.rejectSlackBinding(caller, AGENT, "binding-1", {
      revision: 1,
    });
    expect(rejected.joined).toEqual([]);

    const replay = approver({
      outcome: "replayed",
      binding: recordOf({ status: "revoked", revision: 2 }),
    });
    const again = await replay.bindings.rejectSlackBinding(
      caller,
      AGENT,
      "binding-1",
      { revision: 1 },
    );
    expect(again.receipt_id).toBeNull();
    expect(replay.joined).toEqual([]);
  });

  test("a binding that moved on, a missing one and a demoted caller answer 409, 404 and 403", async () => {
    for (const [outcome, code] of [
      ["conflict", "REVISION_CONFLICT"],
      ["not_found", "NOT_FOUND"],
      ["outranked", "FORBIDDEN"],
      ["actor_inactive", "FORBIDDEN"],
    ] as const) {
      const t = approver({ outcome });
      expect(
        await codeOf(
          t.bindings.approveSlackBinding(caller, AGENT, "binding-1", {
            revision: 1,
          }),
        ),
      ).toBe(code);
    }
  });
});

describe("a member of a stopped private channel turns it on (reenable)", () => {
  test("asks binding.reenable, then ends the stop with the reason, re-reading only that the caller holds a role", async () => {
    const ended: unknown[] = [];
    const { bindings, actions } = service(async () => "private_channel", {
      async endEmergencyStop(input) {
        ended.push(input);
        return { outcome: "ended", bindingId: "binding-1", receiptId: "r-2" };
      },
    });
    expect(
      await bindings.reenableSlackBinding(caller, AGENT, "binding-1", {
        reason: "checked",
      }),
    ).toEqual({ surface_binding_id: "binding-1", receipt_id: "r-2" });
    expect(actions).toEqual(["binding.reenable"]);
    expect(ended).toEqual([
      expect.objectContaining({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        bindingId: "binding-1",
        reason: "checked",
      }),
    ]);
  });

  test("a channel already on answers 200 with no receipt; a missing binding and a person gone answer 404 and 403", async () => {
    const answering = (
      result: Awaited<ReturnType<SurfaceBindingStore["endEmergencyStop"]>>,
    ) =>
      service(async () => "private_channel", {
        endEmergencyStop: async () => result,
      }).bindings.reenableSlackBinding(caller, AGENT, "binding-1", {
        reason: "checked",
      });
    expect(
      await answering({ outcome: "not_stopped", bindingId: "binding-1" }),
    ).toEqual({ surface_binding_id: "binding-1", receipt_id: null });
    expect(await codeOf(answering({ outcome: "not_found" }))).toBe("NOT_FOUND");
    expect(await codeOf(answering({ outcome: "actor_inactive" }))).toBe(
      "FORBIDDEN",
    );
  });

  test("a refusal of the policy keeps its reason code for who sees the agent, is not found for who does not, and never reaches the store", async () => {
    let reached = false;
    let seen = true;
    const bindings = createSurfaceBindingService({
      authorization: {
        authorize: async ({ action }) =>
          (action === "agent.read" && seen
            ? { outcome: "allow", reason_code: "ok", effective_scopes: [] }
            : {
                outcome: "deny",
                reason_code: "not_channel_member",
                effective_scopes: [],
              }) as unknown as AuthorizationDecision,
      },
      store: {
        endEmergencyStop: async () => {
          reached = true;
          return { outcome: "not_found" };
        },
      } as unknown as SurfaceBindingStore,
      channels: {
        kindOf: async () => "private_channel",
        sharingOf: async () => "internal",
      },
      guests: NO_GUESTS,
    });
    const refused = await bindings
      .reenableSlackBinding(caller, AGENT, "binding-1", { reason: "checked" })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "not_channel_member" },
    });
    seen = false;
    expect(
      await codeOf(
        bindings.reenableSlackBinding(caller, AGENT, "binding-1", {
          reason: "checked",
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(reached).toBe(false);
  });
});

describe("each store outcome keeps its code, words, status and receipt byte for byte", () => {
  const RECEIPT = crypto.randomUUID();
  const binding = recordOf();
  const STOPPED = { sessions: 2, turns: 1, posts: 3 };
  const error = (
    code: string,
    message: string,
    status: number,
    details: Record<string, string> | null = null,
  ) => ({ code, message, status, retry: undefined, details });
  const NOT_FOUND = error("NOT_FOUND", "Resource not found", 404);
  const OUTRANKED = error(
    "FORBIDDEN",
    "The caller no longer holds this right",
    403,
    { reason_code: "role" },
  );
  const INACTIVE = error(
    "FORBIDDEN",
    "This principal is no longer a member of the workspace",
    403,
  );
  const NOT_PENDING = error(
    "REVISION_CONFLICT",
    "이 채널은 승인을 기다리고 있지 않거나, 그 사이에 바뀌었어요. 목록을 새로 읽고 다시 시도하세요",
    409,
    { reason_code: "not_pending" },
  );
  // A kind outside every result type, and names every object inherits.
  const ODD = ["mystery", "toString", "constructor", "__proto__"];

  type Method =
    | "approve"
    | "reject"
    | "set"
    | "emergencyStop"
    | "reenable"
    | "removeGone";
  type Row = [Method, Record<string, unknown>, unknown];
  const resolveRows = (method: "approve" | "reject"): Row[] => [
    [
      method,
      { outcome: "resolved", binding, receiptId: RECEIPT },
      { slack_binding: "binding-1", receipt_id: RECEIPT },
    ],
    [
      method,
      { outcome: "replayed", binding },
      { slack_binding: "binding-1", receipt_id: null },
    ],
    [method, { outcome: "not_found" }, NOT_FOUND],
    [method, { outcome: "conflict" }, NOT_PENDING],
    [method, { outcome: "outranked" }, OUTRANKED],
    [method, { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => [method, { outcome }, INACTIVE]),
  ];
  const ROWS: Row[] = [
    ...resolveRows("approve"),
    ...resolveRows("reject"),
    [
      "set",
      { outcome: "set", binding, receiptId: RECEIPT, droppedBuffered: 4 },
      { slack_binding: "binding-1", receipt_id: RECEIPT, dropped_buffered: 4 },
    ],
    ["set", { outcome: "agent_not_found" }, NOT_FOUND],
    [
      "set",
      { outcome: "not_installed" },
      error(
        "SLACK_NOT_INSTALLED",
        "이 에이전트는 Slack 앱에 연결돼 있지 않아요. 앱을 연결한 뒤 채널을 설정하세요",
        409,
        { reason_code: "not_installed" },
      ),
    ],
    [
      "set",
      { outcome: "conflict" },
      error(
        "REVISION_CONFLICT",
        "같은 채널 설정이 동시에 바뀌었어요. 목록을 새로 읽고 다시 시도하세요",
        409,
        { reason_code: "conflict" },
      ),
    ],
    [
      "set",
      { outcome: "pending_home" },
      error(
        "BAD_REQUEST",
        "승인을 기다리는 비공개 채널은 홈으로 정할 수 없어요. 먼저 승인하세요",
        400,
        { reason_code: "pending_home" },
      ),
    ],
    [
      "set",
      { outcome: "reason_required" },
      error(
        "BAD_REQUEST",
        "채널의 긴급 정지를 풀려면 이유를 적어야 해요",
        400,
        { reason_code: "reason_required" },
      ),
    ],
    [
      "set",
      { outcome: "external_shared" },
      error(
        "BAD_REQUEST",
        "외부 조직과 공유한 채널에서는 에이전트 계정을 켤 수 없어요",
        400,
        { reason_code: "agent_account_external_shared" },
      ),
    ],
    ["set", { outcome: "outranked" }, OUTRANKED],
    ["set", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["set", { outcome }, INACTIVE]),
    [
      "emergencyStop",
      { outcome: "stopped", binding, receiptId: RECEIPT, stopped: STOPPED },
      { slack_binding: "binding-1", stopped: STOPPED, receipt_id: RECEIPT },
    ],
    ["emergencyStop", { outcome: "not_found" }, NOT_FOUND],
    [
      "emergencyStop",
      { outcome: "not_channel" },
      error(
        "BAD_REQUEST",
        "긴급 정지는 채널에서만 할 수 있어요. DM은 DM 설정을 off로 정하세요",
        400,
        { reason_code: "not_channel" },
      ),
    ],
    [
      "emergencyStop",
      { outcome: "already_stopped" },
      error(
        "REVISION_CONFLICT",
        "이 채널의 에이전트는 이미 긴급 정지돼 있어요. 풀려면 이유를 적으세요",
        409,
        { reason_code: "already_emergency_stopped" },
      ),
    ],
    ["emergencyStop", { outcome: "outranked" }, OUTRANKED],
    ["emergencyStop", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["emergencyStop", { outcome }, INACTIVE]),
    [
      "reenable",
      { outcome: "ended", bindingId: "binding-1", receiptId: RECEIPT },
      { surface_binding_id: "binding-1", receipt_id: RECEIPT },
    ],
    [
      "reenable",
      { outcome: "not_stopped", bindingId: "binding-1" },
      { surface_binding_id: "binding-1", receipt_id: null },
    ],
    ["reenable", { outcome: "not_found" }, NOT_FOUND],
    ["reenable", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["reenable", { outcome }, INACTIVE]),
    [
      "removeGone",
      { outcome: "removed", bindingId: "binding-1", receiptId: RECEIPT },
      { surface_binding_id: "binding-1", receipt_id: RECEIPT },
    ],
    [
      "removeGone",
      { outcome: "replayed", bindingId: "binding-1" },
      { surface_binding_id: "binding-1", receipt_id: null },
    ],
    ["removeGone", { outcome: "not_found" }, NOT_FOUND],
    [
      "removeGone",
      { outcome: "conflict" },
      error(
        "REVISION_CONFLICT",
        "Slack에서 삭제하거나 보관한 채널만 목록에서 뺄 수 있어요. 목록을 새로 읽고 다시 시도하세요",
        409,
        { reason_code: "not_gone" },
      ),
    ],
    ["removeGone", { outcome: "outranked" }, OUTRANKED],
    ["removeGone", { outcome: "actor_inactive" }, INACTIVE],
    ...ODD.map((outcome): Row => ["removeGone", { outcome }, INACTIVE]),
  ];

  async function answer(method: Method, result: Record<string, unknown>) {
    const answering = async () => result as never;
    const { bindings } = service(async () => "public_channel", {
      [method === "reenable" ? "endEmergencyStop" : method]: answering,
    });
    switch (method) {
      case "approve":
      case "reject": {
        const resolve =
          method === "approve"
            ? bindings.approveSlackBinding
            : bindings.rejectSlackBinding;
        const { slack_binding, ...rest } = await resolve(
          caller,
          AGENT,
          "binding-1",
          { revision: 1 },
        );
        return { slack_binding: slack_binding.id, ...rest };
      }
      case "set": {
        const { slack_binding, ...rest } = await bindings.putSlackBinding(
          caller,
          AGENT,
          { channel_id: "C0OPS", mode: "on", home: false },
        );
        return { slack_binding: slack_binding.id, ...rest };
      }
      case "emergencyStop": {
        const { slack_binding, ...rest } =
          await bindings.emergencyStopSlackBinding(caller, AGENT, "binding-1", {
            reason: "checked",
          });
        return { slack_binding: slack_binding.id, ...rest };
      }
      case "reenable":
        return bindings.reenableSlackBinding(caller, AGENT, "binding-1", {
          reason: "checked",
        });
      case "removeGone":
        return bindings.removeSlackBinding(caller, AGENT, "binding-1");
    }
  }

  for (const [method, result, expected] of ROWS) {
    test(`${method} → ${result.outcome}`, async () => {
      let seen: unknown;
      try {
        seen = await answer(method, result);
      } catch (thrown) {
        if (!(thrown instanceof SessionServiceError)) throw thrown;
        seen = {
          code: thrown.code,
          message: thrown.message,
          status: API_ERROR_DEFINITIONS[thrown.code].status,
          retry: thrown.retry,
          details: thrown.details,
        };
      }
      expect(seen).toEqual(expected);
    });
  }
});
