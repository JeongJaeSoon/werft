import { describe, expect, test } from "bun:test";
import {
  type Principal,
  type SlackEventsUpdate,
  scopesForRole,
} from "@werft-ai/contracts";
import type { SlackSettingsStore } from "@werft-ai/db";
import { RequestDeadline, runWithDeadline } from "@werft-ai/db/pool";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "@werft-ai/platform";
import { refusal } from "@werft-ai/platform/testing/refusal";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  createSlackSettingsAdmin,
  slackEventsBaseOf,
} from "./slack-settings.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USERS = {
  owner: "019a0000-0000-7000-8000-0000000000c1",
  member: "019a0000-0000-7000-8000-0000000000c3",
} as const;
const CONSOLE = "https://werft.example.test";
const EVENTS = "https://events.example.test/in";

function caller(who: keyof typeof USERS): Caller {
  return callerFor(
    userPrincipal(USERS[who], WORKSPACE, who),
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const apiKey = callerFor(
  {
    kind: "api_key",
    id: "key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

/** A store holding one row, or none, in memory. */
function memoryStore(initial: { eventsPublicUrl: string | null } | null) {
  let row = initial;
  const saves: Array<{ value: string | null; userId: string }> = [];
  const store: SlackSettingsStore = {
    read: async () => row,
    setEventsPublicUrl: async ({ value, audit }) => {
      saves.push({ value, userId: audit.userId });
      const changed = (row?.eventsPublicUrl ?? null) !== value;
      row = { eventsPublicUrl: value };
      return { changed };
    },
  };
  return { store, saves, row: () => row };
}

const UPDATED: SlackEventsUpdate = {
  slack_app_id: "019a0000-0000-7000-8000-0000000000b1",
  agent_id: "019a0000-0000-7000-8000-0000000000d1",
  name: "Release notes",
  outcome: "updated",
  reinstall_required: false,
};

function admin(
  initial: { eventsPublicUrl: string | null } | null,
  consoleOrigin: string | null = CONSOLE,
) {
  const memory = memoryStore(initial);
  // What each send was asked for, and the address it read.
  const resends: Array<{ ids: readonly string[] | undefined; at: unknown }> =
    [];
  const waits: number[] = [];
  return {
    ...memory,
    resends,
    waits,
    admin: createSlackSettingsAdmin({
      resend: async (ids, waitMs) => {
        waits.push(waitMs);
        resends.push({ ids, at: memory.row()?.eventsPublicUrl ?? null });
        return [UPDATED];
      },
      authorization: createAuthorizationPolicy({
        agents: { agentOf: async () => null, relationTo: async () => null },
        decisions: { record: async () => {} },
      }),
      store: memory.store,
      consoleOrigin,
    }),
  };
}

describe("the Slack settings service", () => {
  test("is the signed-in owner's: a member and an owner's API key read and save nothing", async () => {
    const { admin: service, saves } = admin(null);
    for (const who of [caller("member"), apiKey]) {
      for (const attempt of [
        service.read(who),
        service.change(who, { events_public_url: EVENTS }),
      ]) {
        expect((await refusal(attempt)).code).toBe("FORBIDDEN");
      }
    }
    expect(saves).toEqual([]);
  });

  test("reads the computed address while nothing is saved, and the saved one after", async () => {
    const { admin: service } = admin(null);
    expect(await service.read(caller("owner"))).toEqual({
      events_public_url: null,
      computed_events_base: CONSOLE,
      events_url_template: `${CONSOLE}/v1/slack/events/{agent_id}`,
    });
    const saved = await service.change(caller("owner"), {
      events_public_url: `${EVENTS}/`,
    });
    expect(saved).toEqual({
      events_public_url: EVENTS,
      computed_events_base: CONSOLE,
      events_url_template: `${EVENTS}/v1/slack/events/{agent_id}`,
      receipt_id: expect.any(String),
      updates: [UPDATED],
    });
    expect(await service.read(caller("owner"))).toEqual({
      events_public_url: EVENTS,
      computed_events_base: CONSOLE,
      events_url_template: `${EVENTS}/v1/slack/events/{agent_id}`,
    });
  });

  test("the address already saved answers without a receipt", async () => {
    const { admin: service, saves } = admin({ eventsPublicUrl: EVENTS });
    const again = await service.change(caller("owner"), {
      events_public_url: EVENTS,
    });
    expect(again).not.toHaveProperty("receipt_id");
    expect(saves).toEqual([{ value: EVENTS, userId: USERS.owner }]);
  });

  test("null or blank clears it; without https CONSOLE_ORIGIN nothing is sent", async () => {
    for (const cleared of [null, "", "   "]) {
      const { admin: service, row } = admin(
        { eventsPublicUrl: EVENTS },
        "http://werft.example.test",
      );
      expect(
        await service.change(caller("owner"), {
          events_public_url: cleared,
        }),
      ).toEqual({
        events_public_url: null,
        computed_events_base: null,
        events_url_template: null,
        receipt_id: expect.any(String),
        updates: [],
      });
      // The row stays, so a later start does not carry the old env in.
      expect(row()).toEqual({ eventsPublicUrl: null });
    }
  });

  test.each([
    "http://events.example.test",
    "https://events.example.test/?a=1",
    "https://events.example.test/#a",
    "https://user:pass@events.example.test",
    "events.example.test",
  ])("refuses %s before the store, with events_url_invalid", async (value) => {
    const { admin: service, saves } = admin(null);
    expect(
      await refusal(
        service.change(caller("owner"), { events_public_url: value }),
      ),
    ).toEqual({
      code: "BAD_REQUEST",
      details: { reason_code: "events_url_invalid" },
    });
    expect(saves).toEqual([]);
  });
});

describe("sending the apps the changed address", () => {
  test("a changed address is sent after it commits, and the answer lists each app", async () => {
    const { admin: service, resends } = admin(null);
    const saved = await service.change(caller("owner"), {
      events_public_url: EVENTS,
    });
    expect(resends).toEqual([{ ids: undefined, at: EVENTS }]);
    expect(saved.updates).toEqual([UPDATED]);
  });

  test("the wait for Slack is what the request deadline leaves, less a margin", async () => {
    const outside = admin(null);
    await outside.admin.change(caller("owner"), { events_public_url: EVENTS });
    expect(outside.waits).toEqual([20_000]);
    for (const [left, wait] of [
      [60_000, 20_000],
      [12_000, 7_000],
      [3_000, 0],
    ] as const) {
      const inside = admin(null);
      await runWithDeadline(new RequestDeadline(performance.now() + left), () =>
        inside.admin.change(caller("owner"), { events_public_url: EVENTS }),
      );
      expect(inside.waits).toHaveLength(1);
      expect(inside.waits[0]).toBeLessThanOrEqual(wait);
      expect(inside.waits[0]).toBeGreaterThanOrEqual(Math.max(0, wait - 1_000));
    }
  });

  test("the address already saved sends nothing", async () => {
    const { admin: service, resends } = admin({ eventsPublicUrl: EVENTS });
    const again = await service.change(caller("owner"), {
      events_public_url: EVENTS,
    });
    expect(again.updates).toEqual([]);
    expect(resends).toEqual([]);
  });

  test("clearing sends the console's address, and nothing when there is none", async () => {
    const withConsole = admin({ eventsPublicUrl: EVENTS });
    expect(
      (
        await withConsole.admin.change(caller("owner"), {
          events_public_url: null,
        })
      ).updates,
    ).toEqual([UPDATED]);
    expect(withConsole.resends).toEqual([{ ids: undefined, at: null }]);
    const without = admin({ eventsPublicUrl: EVENTS }, null);
    expect(
      (
        await without.admin.change(caller("owner"), {
          events_public_url: null,
        })
      ).updates,
    ).toEqual([]);
    expect(without.resends).toEqual([]);
  });

  test("a retry sends the named apps once each, and is the signed-in owner's", async () => {
    const { admin: service, resends } = admin({ eventsPublicUrl: EVENTS });
    const id = UPDATED.slack_app_id;
    expect(
      await service.retry(caller("owner"), { slack_app_ids: [id, id] }),
    ).toEqual({ updates: [UPDATED] });
    expect(resends).toEqual([{ ids: [id], at: EVENTS }]);
    for (const who of [caller("member"), apiKey]) {
      expect(
        (await refusal(service.retry(who, { slack_app_ids: [id] }))).code,
      ).toBe("FORBIDDEN");
    }
    expect(resends).toHaveLength(1);
  });
});

describe("the events base Slack is sent", () => {
  test("follows a save without a restart, and falls back to the console", async () => {
    const { store } = memoryStore(null);
    const base = slackEventsBaseOf(store, CONSOLE);
    expect(await base()).toBe(CONSOLE);
    await store.setEventsPublicUrl({
      value: EVENTS,
      audit: {
        userId: USERS.owner,
        workspaceId: WORKSPACE,
        receiptId: "r",
        requestId: "q",
      },
    });
    expect(await base()).toBe(EVENTS);
    await store.setEventsPublicUrl({
      value: null,
      audit: {
        userId: USERS.owner,
        workspaceId: WORKSPACE,
        receiptId: "r",
        requestId: "q",
      },
    });
    expect(await base()).toBe(CONSOLE);
  });
});
