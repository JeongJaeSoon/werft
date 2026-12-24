import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { guestUse } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { causeOfTurn } from "../github/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  linkedAccounts,
  memberships,
  pendingRequests,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
} from "../schema.ts";
import { slackPeopleKinds } from "../surface/schema-slack-people.ts";
import { slackSessionPlaceParticipation } from "../surface/session-slack-place.ts";
import { linkedPerson, type ToldOfPerson } from "../testing/linked-person.ts";
import { linkSlackAccount } from "../testing/linked-slack.ts";
import { idOf, person as member } from "../testing/people.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  attemptRequestersOf,
  routineTurnClosed,
  turnAskedFromOutside,
} from "./attempt-requesters.ts";

// Who asked for the turns an attempt has run: every turn of it, not the
// last, and the turn a call lands in beside them.

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const attempt = randomUUID();

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  // So the stored setting is what is read.
  guestUse.open = true;
}, 60_000);

afterEach(async () => {
  guestUse.open = false;
  await client.close();
});

const slackAuth = (kind?: string) => ({
  method: "slack_link",
  installation_id: randomUUID(),
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
  ...(kind === undefined ? {} : { slack_user_kind: kind }),
});
const person = (kind?: string) => ({
  requesterKind: "user",
  requesterId: randomUUID(),
  requesterAuth: slackAuth(kind),
});
const agentsOwn = () => ({
  requesterKind: "agent",
  requesterId: world.agentId,
  requesterAuth: null,
});
const routines = () => ({
  requesterKind: "routine",
  requesterId: randomUUID(),
  requesterAuth: null,
});
/** A run of a routine that kept its writer's kind; "unknown" for none kept. */
const routineBy = (kind: "guest" | "external" | "unknown") => ({
  ...routines(),
  requesterAuth: {
    method: "routine" as const,
    ...(kind === "unknown" ? {} : { slack_user_kind: kind }),
  },
});
type Root = {
  requesterKind: string | null;
  requesterId: string | null;
  requesterAuth: Record<string, unknown> | null;
};
const rootOf = (root: Root) => ({
  requester_kind: root.requesterKind,
  requester_id: root.requesterId,
  requester_auth: root.requesterAuth,
  via: [],
});
/** A turn a wait woke, carrying on the request of `root`. */
const woken = (root: Root) => ({
  ...agentsOwn(),
  requesterAuth: {
    method: "wait",
    wait_id: randomUUID(),
    root: rootOf(root),
  },
});
/** A turn a push's decision started, carrying on the request of `root`. */
const pushDecided = (root?: Root) => ({
  ...agentsOwn(),
  requesterAuth: {
    method: "push_decision",
    push_request_id: randomUUID(),
    decision: "approve",
    ...(root === undefined ? {} : { root: rootOf(root) }),
  },
});

async function turn(
  sequence: number,
  set: Partial<typeof turns.$inferInsert>,
): Promise<void> {
  const values = {
    status: "completed",
    attemptId: attempt,
    startedAt: new Date(),
    ...set,
  };
  await db
    .insert(turns)
    .values({
      sessionId: world.sessionId,
      sequence,
      message: `turn ${sequence}`,
      ...values,
    })
    .onConflictDoUpdate({
      target: [turns.sessionId, turns.sequence],
      set: values,
    });
}
const queued = { status: "queued", attemptId: null, startedAt: null };
const read = (attemptId = attempt) =>
  attemptRequestersOf(db, { sessionId: world.sessionId, attemptId });

describe("who asked for the turns an attempt has run", () => {
  test("one turn of a guest, another organization's person or one not kept counts until the attempt ends, whoever asks next", async () => {
    for (const [kind, asRead] of [
      ["guest", "guest"],
      ["external", "external"],
      [undefined, "unknown"],
    ] as const) {
      await turn(1, { status: "running", ...person(kind) });
      expect(await read()).toEqual({
        turnId: "1",
        requesterSlackKind: asRead,
        attemptRequesters: "outside",
      });
      await turn(1, person(kind));
      expect(await read()).toEqual({
        turnId: null,
        requesterSlackKind: null,
        attemptRequesters: "outside",
      });
      await turn(2, { status: "running", ...person("member") });
      expect(await read()).toEqual({
        turnId: "2",
        requesterSlackKind: "member",
        attemptRequesters: "outside",
      });
      await turn(2, person("member"));
      await turn(3, person("member"));
      expect((await read()).attemptRequesters).toBe("outside");
    }
  });

  test("members' turns alone are the workspace's own, in a turn and between; another attempt's turns do not count", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { status: "running", ...person("member") });
    expect(await read()).toEqual({
      turnId: "2",
      requesterSlackKind: "member",
      attemptRequesters: "inside",
    });
    await turn(2, person("member"));
    expect(await read()).toEqual({
      turnId: null,
      requesterSlackKind: null,
      attemptRequesters: "inside",
    });
  });

  test("a web, API key or routine turn is the workspace's own", async () => {
    for (const requesterKind of ["user", "api_key", "routine"]) {
      await turn(1, { requesterKind, requesterId: randomUUID() });
      expect((await read()).attemptRequesters).toBe("inside");
    }
  });

  test("an attempt that ran no turn has nobody asking yet, with a turn queued or another attempt's behind it", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { ...queued, ...person("guest") });
    expect(await read()).toEqual({
      turnId: null,
      requesterSlackKind: null,
      attemptRequesters: "none",
    });
  });

  test("a queued turn has not run: who asks it does not count yet", async () => {
    await turn(1, person("member"));
    await turn(2, { ...queued, ...person("guest") });
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("another session's turns do not count", async () => {
    await turn(1, person("guest"));
    expect(
      await attemptRequestersOf(db, {
        sessionId: randomUUID(),
        attemptId: attempt,
      }),
    ).toMatchObject({ attemptRequesters: "none" });
  });
});

describe("a turn asked for on the console or with a personal key", () => {
  type Told = Parameters<typeof linkSlackAccount>[1]["kind"] | "unlinked";
  // The fixture's session is one from before workspaces.
  beforeEach(async () => {
    await db
      .update(schema.sessions)
      .set({ workspaceId: world.workspaceId })
      .where(eq(schema.sessions.id, world.sessionId));
  });
  /** Someone of the workspace, by the turn columns each way of asking keeps. */
  async function asker(told: Told, role: "member" | "admin" = "member") {
    const { workspaceId, agentId } = world;
    const userId = idOf(await member(db, workspaceId, role));
    if (told !== "unlinked") {
      await linkSlackAccount(db, { workspaceId, agentId, userId, kind: told });
    }
    const keyId = randomUUID();
    await db.insert(schema.apiKeys).values({
      id: keyId,
      keyHash: Buffer.from(keyId),
      ownerId: workspaceId,
      workspaceId,
      kind: "personal",
      createdByUserId: userId,
    });
    const requesterKind = "user";
    const web = {
      requesterKind,
      requesterId: userId,
      requesterAuth: { method: "web_session", web_session_id: randomUUID() },
    };
    return {
      userId,
      web,
      ways: [
        web,
        {
          requesterKind,
          requesterId: userId,
          requesterAuth: { method: "personal_key", api_key_id: keyId },
        },
        // From before the key's turn named its person.
        { requesterKind: "api_key", requesterId: keyId, requesterAuth: null },
      ],
    };
  }

  test("counts by what their linked account is, in the turn, after it and under a member's next one", async () => {
    for (const [told, asRead, together] of [
      ["guest", "guest", "outside"],
      ["external", "external", "outside"],
      ["untold", "unknown", "outside"],
      ["member", null, "inside"],
      ["unlinked", null, "inside"],
    ] as const) {
      for (const asked of (await asker(told)).ways) {
        // The last round's member is of no attempt here.
        await turn(2, { attemptId: randomUUID(), ...person("member") });
        await turn(1, { status: "running", ...asked });
        expect(await read()).toEqual({
          turnId: "1",
          requesterSlackKind: asRead,
          attemptRequesters: together,
        });
        await turn(1, asked);
        expect(await read()).toEqual({
          turnId: null,
          requesterSlackKind: null,
          attemptRequesters: together,
        });
        await turn(2, { status: "running", ...(await asker("member")).web });
        expect(await read()).toEqual({
          turnId: "2",
          requesterSlackKind: null,
          attemptRequesters: together,
        });
      }
    }
  });

  test("a turn from Slack counts by what Slack said then, not by the linked account", async () => {
    const { web } = await asker("unlinked");
    await turn(1, { ...web, ...person("guest") });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("a person's turns in one attempt count each by the way it was asked", async () => {
    const { web } = await asker("unlinked");
    await turn(1, web);
    expect((await read()).attemptRequesters).toBe("inside");
    await turn(2, { ...web, requesterAuth: slackAuth("guest") });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("an admin's counts by what their linked account is known to be", async () => {
    for (const [told, asRead, together] of [
      ["guest", "guest", "outside"],
      ["external", "external", "outside"],
      ["untold", null, "inside"],
      ["member", null, "inside"],
    ] as const) {
      const { web } = await asker(told, "admin");
      for (const asked of [web, woken(web), pushDecided(web)]) {
        await turn(1, { status: "running", ...asked });
        expect(await read()).toMatchObject({
          requesterSlackKind: asRead,
          attemptRequesters: together,
        });
      }
    }
  });

  test("a wait they armed wakes a turn of theirs", async () => {
    for (const [told, together] of [
      ["guest", "outside"],
      ["member", "inside"],
    ] as const) {
      await turn(1, woken((await asker(told)).web));
      expect((await read()).attemptRequesters).toBe(together);
    }
  });
});

describe("a turn asked off Slack", () => {
  const linked = (told: ToldOfPerson) => linkedPerson(db, world, told);
  /** The two ways, and a personal key's turn from before it named its person. */
  async function ways(userId: string) {
    const keyId = randomUUID();
    await db.insert(schema.apiKeys).values({
      id: keyId,
      kind: "personal",
      keyHash: Buffer.from(keyId),
      ownerId: world.workspaceId,
      workspaceId: world.workspaceId,
      createdByUserId: userId,
      scopes: ["sessions:write"],
    });
    const byKey = { method: "personal_key" as const, api_key_id: keyId };
    return [
      {
        requesterKind: "user",
        requesterId: userId,
        requesterAuth: {
          method: "web_session" as const,
          web_session_id: randomUUID(),
        },
      },
      { requesterKind: "user", requesterId: userId, requesterAuth: byKey },
      { requesterKind: "api_key", requesterId: keyId, requesterAuth: byKey },
    ];
  }
  const KINDS = [
    ["guest", "guest", "outside"],
    ["external", "external", "outside"],
    ["unconfirmed", "unknown", "outside"],
    ["member", null, "inside"],
    ["unlinked", null, "inside"],
  ] as const;

  for (const [told, asRead, expected] of KINDS) {
    test(`is its person's, in it and after it, by the account they linked: ${told}`, async () => {
      for (const asked of await ways(await linked(told))) {
        await turn(1, { status: "running", ...asked });
        expect(await read()).toEqual({
          turnId: "1",
          requesterSlackKind: asRead,
          attemptRequesters: expected,
        });
        await turn(1, asked);
        await turn(2, { status: "running", ...person("member") });
        expect(await read()).toEqual({
          turnId: "2",
          requesterSlackKind: "member",
          attemptRequesters: expected,
        });
        await turn(2, { ...queued, ...person("member") });
      }
    });

    test(`counts for the agent's own turn after it, a wait it armed and a push it asked for: ${told}`, async () => {
      for (const asked of await ways(await linked(told))) {
        await turn(1, { attemptId: randomUUID(), ...asked });
        await turn(2, { status: "running", ...agentsOwn() });
        expect((await read()).attemptRequesters).toBe(expected);
        for (const carrying of [woken, pushDecided]) {
          await turn(2, { status: "running", ...carrying(asked) });
          expect(await read()).toEqual({
            turnId: "2",
            requesterSlackKind: asRead,
            attemptRequesters: expected,
          });
        }
      }
    });
  }
});

describe("the agent's own turn", () => {
  test("counts as the input it carries on, of an earlier attempt too, as the cause a receipt names", async () => {
    const before = randomUUID();
    for (const [kind, expected] of [
      ["guest", "outside"],
      ["member", "inside"],
    ] as const) {
      await turn(1, { attemptId: before, ...person("member") });
      await turn(2, { attemptId: before, ...person(kind) });
      await turn(3, { attemptId: before, ...agentsOwn() });
      await turn(4, { status: "running", ...agentsOwn() });
      expect(await read()).toEqual({
        turnId: "4",
        requesterSlackKind: null,
        attemptRequesters: expected,
      });
      const cause = await causeOfTurn(db, {
        sessionId: world.sessionId,
        turn: { sequence: 4 },
      });
      expect(cause?.sequence).toBe(2);
    }
  });

  test("a guest's input before the one it carries on does not count", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, { attemptId: randomUUID(), ...person("member") });
    await turn(3, agentsOwn());
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("woken by a wait, it is asked for by whoever armed the wait, not by the input before it", async () => {
    await turn(1, { attemptId: randomUUID(), ...person("guest") });
    await turn(2, woken(person("member")));
    expect((await read()).attemptRequesters).toBe("inside");
    await turn(1, { attemptId: randomUUID(), ...person("member") });
    await turn(2, woken(person("guest")));
    expect((await read()).attemptRequesters).toBe("outside");
  });

  for (const [name, carrying] of [
    ["a push's decision", pushDecided],
    ["a wait", woken],
  ] as const) {
    test(`started by ${name} for a routine, it is the workspace's own, and so is a member's turn after it`, async () => {
      await turn(1, routines());
      await turn(2, carrying(routines()));
      await turn(3, { status: "running", ...person("member") });
      expect(await read()).toEqual({
        turnId: "3",
        requesterSlackKind: "member",
        attemptRequesters: "inside",
      });
    });

    test(`started by ${name} whose requester was not kept, it is nobody known`, async () => {
      for (const set of [
        pushDecided(),
        carrying({ ...person("member"), requesterAuth: null }),
        carrying({
          requesterKind: null,
          requesterId: null,
          requesterAuth: null,
        }),
      ]) {
        await turn(1, { status: "running", ...set });
        expect(await read()).toEqual({
          turnId: "1",
          requesterSlackKind: "unknown",
          attemptRequesters: "outside",
        });
      }
    });
  }
});

describe("a routine's run", () => {
  const earlier = randomUUID();
  const after = {
    "the run": (run: Root) => run,
    "a turn of the agent's own after it": agentsOwn,
    "a turn its wait woke": woken,
    "a turn its push's decision started": pushDecided,
    "a turn that goes on from it": (run: Root) => ({
      ...run,
      requesterAuth: {
        ...run.requesterAuth,
        carried_from: { turn: "1", reason: "continuation" },
      },
    }),
  } satisfies Record<string, (run: Root) => object>;

  for (const [name, next] of Object.entries(after)) {
    test(`${name} counts as whoever wrote the instructions`, async () => {
      for (const [run, expected] of [
        [routineBy("guest"), "outside"],
        [routineBy("external"), "outside"],
        [routineBy("unknown"), "outside"],
        [routines(), "inside"],
      ] as const) {
        await turn(1, { attemptId: earlier, ...run });
        await turn(2, { status: "running", ...next(run) });
        expect((await read()).attemptRequesters).toBe(expected);
      }
    });
  }

  const setGuests = (enabled: boolean) =>
    db.update(schema.workspaces).set({
      settings: sql`jsonb_set(settings, '{slack_guest_enabled}', to_jsonb(${enabled}::boolean))`,
    });

  test("one from before that was kept counts as its routine's maker, for what goes on from it too", async () => {
    // The routine is gone, so its maker is who one could be by the setting.
    await setGuests(false);
    for (const next of [after["the run"], woken, pushDecided]) {
      const run = routines();
      await turn(1, { attemptId: earlier, ...run });
      await turn(2, { status: "running", ...next(run) });
      expect(await read()).toMatchObject({
        requesterSlackKind: "unknown",
        attemptRequesters: "outside",
      });
    }
  });

  test("and what goes on from it is closed while the setting is off, unless a member wrote the instructions", async () => {
    const closed = (asked: Root) =>
      routineTurnClosed(db, world.workspaceId, asked);
    const member = {
      ...routines(),
      requesterAuth: { method: "routine", slack_user_kind: "member" },
    };
    const goingOn = (run: Root): Root[] => [
      run,
      woken(run),
      pushDecided(run),
      // A push asked for in a turn that a wait woke.
      pushDecided(woken(run)),
    ];
    for (const enabled of [false, true]) {
      await setGuests(enabled);
      for (const kind of ["guest", "external", "unknown"] as const) {
        for (const asked of goingOn(routineBy(kind))) {
          expect([kind, await closed(asked)]).toEqual([kind, !enabled]);
        }
      }
      for (const asked of [
        ...goingOn(member),
        person("member"),
        person("guest"),
        agentsOwn(),
      ]) {
        expect(await closed(asked)).toBe(false);
      }
    }
  });
});

describe("a turn given an earlier turn's input before its own", () => {
  const earlier = randomUUID();
  const given = (prependedTurn: number) => ({
    prependedTurn,
    prependSkipReason: null,
  });

  test("counts as the requester of both", async () => {
    for (const [kind, expected] of [
      ["guest", "outside"],
      ["external", "outside"],
      [undefined, "outside"],
      ["member", "inside"],
    ] as const) {
      await turn(1, { attemptId: earlier, status: "failed", ...person(kind) });
      await turn(2, { status: "running", ...person("member"), ...given(1) });
      expect(await read()).toEqual({
        turnId: "2",
        requesterSlackKind: "member",
        attemptRequesters: expected,
      });
      await turn(2, person("member"));
      await turn(3, person("member"));
      expect((await read()).attemptRequesters).toBe(expected);
    }
  });

  test("counts its own requester alone when that input was left out", async () => {
    await turn(1, { attemptId: earlier, status: "failed", ...person("guest") });
    for (const prependSkipReason of [
      "left_trace",
      "deleted_source",
      "edited_source",
      "unreadable_web_input",
      "emergency_stopped",
    ] as const) {
      await turn(2, {
        status: "running",
        ...person("member"),
        prependedTurn: 1,
        prependSkipReason,
      });
      expect((await read()).attemptRequesters).toBe("inside");
    }
  });

  for (const again of ["continuation", "retry"] as const) {
    test(`counts with all a cut-off turn was given when it takes that turn up again: ${again}`, async () => {
      const cut = { attemptId: earlier, status: "failed" };
      const takes = {
        status: "running",
        ...person("member"),
        prependedTurn: 2,
        prependSkipReason: again,
      };
      for (const [first, second, expected] of [
        ["member", "guest", "outside"],
        ["guest", "member", "outside"],
        ["member", "member", "inside"],
      ] as const) {
        await turn(1, { ...cut, ...person(first) });
        await turn(2, { ...cut, ...person(second), ...given(1) });
        await turn(3, takes);
        expect((await read()).attemptRequesters).toBe(expected);
      }
    });
  }

  test("is given the turn's own input, not the one that turn was given", async () => {
    await turn(1, { attemptId: earlier, status: "failed", ...person("guest") });
    await turn(2, {
      attemptId: earlier,
      status: "failed",
      ...person("member"),
      ...given(1),
    });
    await turn(3, { status: "running", ...person("member"), ...given(2) });
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("counts whoever the agent's own turn it was given carries on", async () => {
    await turn(1, { attemptId: earlier, ...person("guest") });
    await turn(2, { attemptId: earlier, status: "failed", ...agentsOwn() });
    await turn(3, { status: "running", ...person("member"), ...given(2) });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("counts for the agent's own turn that carries it on", async () => {
    await turn(1, { attemptId: earlier, status: "failed", ...person("guest") });
    await turn(2, { attemptId: earlier, ...person("member"), ...given(1) });
    await turn(3, { status: "running", ...agentsOwn() });
    expect((await read()).attemptRequesters).toBe("outside");
  });
});

describe("a turn that goes on from another", () => {
  const earlier = randomUUID();
  type Asked = { requesterAuth: Record<string, unknown> };
  const from = <T extends Asked>(
    asked: T,
    sequence: number,
    reason: string,
    rest: Record<string, unknown> = {},
  ) => ({
    ...asked,
    requesterAuth: {
      ...asked.requesterAuth,
      carried_from: { turn: String(sequence), reason, ...rest },
    },
  });
  const CARRIES = [
    ["parked", () => person("member"), "continuation"],
    ["stopped at a boundary", () => person("member"), "boundary_stop"],
    [
      "that asked for a push",
      () => pushDecided(person("member")),
      "push_follow_up",
    ],
    ["that armed a wait", () => woken(person("member")), "wait"],
  ] as const;

  for (const [name, asked, reason] of CARRIES) {
    test(`${name} counts with what that one was given, one step on and two`, async () => {
      for (const [kind, expected] of [
        ["guest", "outside"],
        ["member", "inside"],
      ] as const) {
        await turn(1, {
          attemptId: earlier,
          status: "failed",
          ...person(kind),
        });
        await turn(2, {
          attemptId: earlier,
          ...person("member"),
          prependedTurn: 1,
          prependSkipReason: null,
        });
        await turn(3, { status: "running", ...from(asked(), 2, reason) });
        expect((await read()).attemptRequesters).toBe(expected);
        await turn(3, { attemptId: earlier, ...from(asked(), 2, reason) });
        await turn(4, { status: "running", ...from(asked(), 3, reason) });
        expect((await read()).attemptRequesters).toBe(expected);
      }
    });
  }

  test("of another session, or later than itself, counts its own requester alone", async () => {
    await turn(1, { attemptId: earlier, ...person("guest") });
    await turn(3, { attemptId: earlier, ...person("guest") });
    const elsewhere = { session_id: randomUUID() };
    for (const set of [
      from(person("member"), 1, "continuation", elsewhere),
      from(person("member"), 3, "continuation"),
    ]) {
      await turn(2, { status: "running", ...set });
      expect((await read()).attemptRequesters).toBe("inside");
    }
    const here = { session_id: world.sessionId };
    await turn(2, {
      status: "running",
      ...from(person("member"), 1, "continuation", here),
    });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("counts with what that one was given when it was itself given to the next", async () => {
    const given = (prependedTurn: number) => ({
      prependedTurn,
      prependSkipReason: null,
    });
    const cut = { attemptId: earlier, status: "failed" };
    await turn(1, { ...cut, ...person("guest") });
    await turn(2, { attemptId: earlier, ...person("member"), ...given(1) });
    await turn(3, { ...cut, ...from(person("member"), 2, "continuation") });
    await turn(4, { status: "running", ...person("member"), ...given(3) });
    expect((await read()).attemptRequesters).toBe("outside");
  });
});

describe("turns of another session at the same places", () => {
  const earlier = randomUUID();
  let other: { sessionId: string; attemptId: string };
  beforeEach(async () => {
    const { sessionId } = await newPartitionedSession(db, "routines");
    other = { sessionId, attemptId: randomUUID() };
  });

  test("are no input the agent's own turn carries on", async () => {
    await turn(1, { attemptId: earlier, ...person("guest") });
    await turn(2, { ...other, ...person("member") });
    await turn(3, { status: "running", ...agentsOwn() });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("say nothing of what a turn here was given", async () => {
    await turn(1, { attemptId: earlier, ...person("guest") });
    await turn(2, { status: "running", ...person("member") });
    await turn(2, {
      ...other,
      ...person("member"),
      prependedTurn: 1,
      prependSkipReason: null,
    });
    expect((await read()).attemptRequesters).toBe("inside");
  });

  test("do not count beside a turn here", async () => {
    await turn(1, { status: "running", ...person("member") });
    await turn(1, { ...other, ...person("guest") });
    expect((await read()).attemptRequesters).toBe("inside");
  });
});

describe("whoever answers what a turn asked", () => {
  const earlier = randomUUID();
  const answered = async (
    sequence: number,
    answeredByKind: typeof pendingRequests.$inferInsert.answeredByKind,
    set: Partial<typeof pendingRequests.$inferInsert> = {},
  ) => {
    const [asker] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
      );
    if (!asker) throw new Error("no turn asked");
    await db.insert(pendingRequests).values({
      requestId: randomUUID(),
      sessionId: world.sessionId,
      turnId: asker.id,
      attemptId: attempt,
      kind: "question",
      payload: { kind: "question", questions: [] },
      inputHash: "hash",
      expiresAt: new Date(),
      answeredAt: new Date(),
      answeredByKind,
      ...set,
    });
  };
  const askedFromOutside = async (sequence: number) => {
    const [asked] = await db
      .select({ id: turns.id, sessionId: turns.sessionId })
      .from(turns)
      .where(
        and(eq(turns.sessionId, world.sessionId), eq(turns.sequence, sequence)),
      );
    if (!asked) throw new Error("no turn asked");
    return turnAskedFromOutside(db, asked);
  };
  /** The turn that goes on from `sequence`, asked for by the same person. */
  const goesOn = (
    sequence: number,
    reason: string,
    from = person("member"),
  ) => ({
    ...from,
    requesterAuth: {
      ...from.requesterAuth,
      carried_from: { turn: String(sequence), reason },
    },
  });

  test("counts beside the turn's requester, with the others who answered", async () => {
    for (const [kind, expected] of [
      ["member", "inside"],
      ["guest", "outside"],
      ["external", "outside"],
      ["unknown", "outside"],
      // Neither the kind nor the person was kept.
      [null, "outside"],
    ] as const) {
      await db.delete(pendingRequests);
      await turn(1, { status: "running", ...person("member") });
      await answered(1, "member");
      await answered(1, kind);
      expect(await read()).toEqual({
        turnId: "1",
        requesterSlackKind: "member",
        attemptRequesters: expected,
      });
      // The turn that goes on from it is judged the same before it runs.
      await turn(2, {
        status: "queued",
        attemptId: null,
        ...goesOn(1, "continuation"),
      });
      expect(await askedFromOutside(2)).toBe(expected === "outside");
    }
  });

  test("an answer that kept no kind counts its answerer whatever their role", async () => {
    const { workspaceId, agentId } = world;
    const userId = idOf(await member(db, workspaceId, "admin"));
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, world.sessionId));
    await turn(1, { status: "running", ...person("member") });
    await answered(1, null, {
      answeredBy: { actor_user_id: userId },
      answerSurface: "web",
      answerDecisionId: randomUUID(),
    });
    expect((await read()).attemptRequesters).toBe("inside");
    expect(await askedFromOutside(1)).toBe(false);
    const kind = "external";
    await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
    expect((await read()).attemptRequesters).toBe("outside");
    expect(await askedFromOutside(1)).toBe(true);
  });

  test("an answer that kept no kind counts its answerer by what they are now", async () => {
    const id = randomUUID();
    await db
      .insert(users)
      .values({ id, email: `${id}@example.invalid`, displayName: "p" });
    await db
      .insert(memberships)
      .values({ workspaceId: world.workspaceId, userId: id, role: "member" });
    await db
      .update(sessions)
      .set({ workspaceId: world.workspaceId })
      .where(eq(sessions.id, world.sessionId));
    await turn(1, { status: "running", ...person("member") });
    await answered(1, null, {
      answeredBy: { actor_user_id: id },
      answerSurface: "web",
      answerDecisionId: randomUUID(),
    });
    expect((await read()).attemptRequesters).toBe("inside");
    const here = eq(memberships.userId, id);
    await db.update(memberships).set({ disabledAt: new Date() }).where(here);
    expect((await read()).attemptRequesters).toBe("outside");
    await db.update(memberships).set({ disabledAt: null }).where(here);
    const [install] = await db
      .select({ teamId: slackInstallations.teamId })
      .from(slackInstallations)
      .where(eq(slackInstallations.id, world.installationId));
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      userId: id,
      provider: "slack",
      externalTenant: install?.teamId ?? "",
      externalUserId: "U0ANSWERER",
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
    await db.insert(slackPeopleKinds).values({
      installationId: world.installationId,
      slackUserId: "U0ANSWERER",
      kind: "guest",
      seenAt: new Date(),
    });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("a web input a turn was given counts whoever wrote it, by what they are now", async () => {
    const { workspaceId, agentId } = world;
    const userId = idOf(await member(db, workspaceId, "admin"));
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, world.sessionId));
    await turn(1, {
      status: "running",
      ...person("member"),
      textAuthors: [{ kind: "user", id: userId }],
    });
    expect((await read()).attemptRequesters).toBe("inside");
    const kind = "external";
    await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("a question nobody answered counts nobody", async () => {
    await turn(1, { status: "running", ...person("member") });
    await answered(1, null, { answeredAt: null });
    expect((await read()).attemptRequesters).toBe("inside");
  });

  for (const reason of ["continuation", "boundary_stop"]) {
    test(`counts for the turns that go on from it (${reason}), however many`, async () => {
      await turn(1, { attemptId: earlier, ...person("member") });
      await turn(2, { attemptId: earlier, ...goesOn(1, reason) });
      await turn(3, { status: "running", ...goesOn(2, reason) });
      await answered(1, "member");
      expect((await read()).attemptRequesters).toBe("inside");
      await answered(1, "guest");
      expect((await read()).attemptRequesters).toBe("outside");
    });
  }

  test("a turn that goes on from another counts what that one was delivered with", async () => {
    await turn(1, { attemptId: earlier, status: "failed", ...person("guest") });
    await turn(2, {
      attemptId: earlier,
      ...person("member"),
      prependedTurn: 1,
      prependSkipReason: null,
    });
    await turn(3, { status: "running", ...goesOn(2, "continuation") });
    expect((await read()).attemptRequesters).toBe("outside");
  });

  test("an answer to an earlier turn nothing here goes on from does not count", async () => {
    await turn(1, { attemptId: earlier, ...person("member") });
    await answered(1, "guest");
    await turn(2, { status: "running", ...person("member") });
    expect((await read()).attemptRequesters).toBe("inside");
  });
});

test("the place a session answers in reads alike in a turn and after it ended", async () => {
  const place = () =>
    slackSessionPlaceParticipation.place(db, {
      sessionId: world.sessionId,
      agentId: world.agentId,
      parentConversationId: null,
    });
  const both = async (set: Partial<typeof surfaceBindings.$inferInsert>) => {
    await db
      .update(surfaceBindings)
      .set(set)
      .where(eq(surfaceBindings.agentId, world.agentId));
    await turn(1, { status: "running", ...person("member") });
    const during = await place();
    await turn(1, person("member"));
    return [during, await place()];
  };
  expect(
    await both({ externalShared: false, externalSharedAt: new Date() }),
  ).toEqual(["internal", "internal"]);
  expect(
    await both({ externalShared: true, externalSharedAt: new Date() }),
  ).toEqual(["external", "external"]);
});
