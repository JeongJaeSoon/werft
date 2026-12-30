import { expect, test } from "bun:test";
import { lookAroundUnreadNotice } from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardProposal,
  SurfaceOutboxBody,
  SurfaceOutboxClaim,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import type { RowDelivery } from "./outbox-delivery.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { slackOutboxFoot } from "./slack-outbox-foot.ts";
import { slackOutboxText } from "./slack-outbox-render.ts";
import {
  slackRoutineProposalBody,
  slackRoutineProposalRowBlocks,
} from "./slack-routine-proposal.ts";

// A row may carry a line for the company's members alone. Who reads the
// channel is asked as the row is sent, and never holds the row back.

type Deps = Parameters<typeof drainSlackOutbox>[0];
type Outsiders = Awaited<ReturnType<NonNullable<Deps["outsidersIn"]>>>;

const row = (
  id: string,
  body: SurfaceOutboxBody,
  channelId = "C0ROOM",
): SurfaceOutboxClaim => ({
  id,
  claimToken: crypto.randomUUID(),
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "app-1",
  installationId: "install-1",
  kind: "failure_notice",
  channelId,
  threadTs: "1700000000.000100",
  surfaceUserId: null,
  sessionId: null,
  sessionLinkId: null,
  body,
  dedupeKey: id,
});

const PLAIN = { text: "Paused.", locale: "en" } as const;
const NAMED = { ...PLAIN, for_members: "Paused by Kim." };

async function drain(
  batches: SurfaceOutboxClaim[][],
  over: Partial<
    Pick<
      Deps,
      | "sharingOf"
      | "outsidersIn"
      | "readByMembersOnly"
      | "readersUntold"
      | "membersWaitMs"
      | "slack"
    >
  > & { cards?: Deps["outbox"]["cards"] } = {},
) {
  const posted: SurfaceOutboxBody[] = [];
  const asked: string[] = [];
  const left = [...batches];
  const send = async (input: Parameters<RowDelivery["direct"]>[0]) => {
    posted.push(input.row.body);
    return { kind: "sent" as const, ref: "1700000000.000200" };
  };
  const none = async () => [];
  const outbox = {
    advanceAnswered: async () => 0,
    unpostedInstructions: none,
    unmirroredInputs: none,
    unansweredTurns: none,
    afterTurnReplies: none,
    unpromptedRequests: none,
    expireSending: none,
    closeFinishedLinks: async () => 0,
    closeUnaddressed: none,
    closeOverdueHeld: async () => 0,
    untoldUncertain: none,
    claim: async () => left.shift() ?? [],
    beginSend: async () => true,
    settle: async () => true,
  } as unknown as SurfaceOutboxStore;
  const { outsidersIn = async () => "absent" as const, cards, ...rest } = over;
  const drained = await drainSlackOutbox({
    outbox: cards ? { ...outbox, cards } : outbox,
    slack: {} as Deps["slack"],
    botToken: async () => "bot",
    delivery: {
      direct: send,
      notifiable: { notify: send },
      approvable: { requestDecision: send },
    } as unknown as RowDelivery,
    sharingOf: async () => "internal",
    readByMembersOnly: async () => true,
    ...rest,
    outsidersIn: (channel) => {
      asked.push(channel.channelId);
      return outsidersIn(channel);
    },
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 30_000,
  });
  return { posted, asked, drained };
}

/** A channel the agent answers in, that is not the company's alone. */
const besides =
  (sharing: "external" | null): Deps["sharingOf"] =>
  (_row, use) =>
    Promise.resolve(use === "call" ? "internal" : sharing);

const texts = (sent: { posted: SurfaceOutboxBody[] }) =>
  sent.posted.map((body) => body.text);
const never = () => new Promise<Outsiders>(() => {});

test("the line for members goes out where they alone read the channel, under the answer it belongs to", async () => {
  const sent = await drain([
    [
      row("notice", NAMED),
      row("plain", { text: "Nothing to add." }),
      row("answer", {
        text: "done\n\nSome addresses were blocked.",
        tail: "Some addresses were blocked.",
        for_members: "Blocked: `db.internal:5432`.",
      }),
    ],
  ]);
  expect(sent.posted).toEqual([
    { text: "Paused by Kim.", locale: "en" },
    { text: "Nothing to add." },
    {
      text: "done\n\nBlocked: `db.internal:5432`.",
      tail: "Blocked: `db.internal:5432`.",
    },
  ]);
});

test("[보안] it does not wherever anyone else reads the channel, or that is not known", async () => {
  const cases: Record<string, Parameters<typeof drain>[1]> = {
    "an outsider is there": { outsidersIn: async () => "present" },
    "who is there is not known": { outsidersIn: async () => "unknown" },
    "Slack could not be asked": {
      outsidersIn: async () => {
        throw new Error("no answer");
      },
    },
    "another organization shares it": { sharingOf: besides("external") },
    "its sharing is not known": { sharingOf: besides(null) },
    "the stored list is not of members alone": {
      readByMembersOnly: async () => false,
    },
  };
  for (const [name, over] of Object.entries(cases)) {
    const sent = await drain([[row("notice", NAMED)]], over);
    expect({ name, texts: texts(sent), sent: sent.drained.sent }).toEqual({
      name,
      texts: ["Paused."],
      sent: 1,
    });
  }
});

test.each([
  ["internal", { ...PLAIN, thread_if_refused: true }],
  ["external", PLAIN],
  [null, PLAIN],
] as const)(
  "a line for one person falls back to the thread only where a post goes: %s",
  async (sharing, body) => {
    const line = {
      ...row("1", { ...PLAIN, thread_if_refused: true }),
      kind: "notice" as const,
      surfaceUserId: "U0KIM",
    };
    const sent = await drain([[line]], { sharingOf: async () => sharing });
    expect(sent.posted).toEqual([body]);
  },
);

test("a row with no such line asks nothing", async () => {
  const sent = await drain([[row("notice", PLAIN)]], { outsidersIn: never });
  expect(sent.asked).toEqual([]);
  expect(texts(sent)).toEqual(["Paused."]);
});

test("the rows of one channel ask once, and every channel of a batch is asked before the first is sent", async () => {
  let asking = 0;
  const together = Promise.withResolvers<Outsiders>();
  const sent = await drain(
    [
      [
        row("a1", NAMED, "C0A"),
        row("a2", NAMED, "C0A"),
        row("b1", NAMED, "C0B"),
      ],
    ],
    {
      outsidersIn: () => {
        asking += 1;
        if (asking === 2) together.resolve("absent");
        return together.promise;
      },
    },
  );
  expect(sent.asked).toEqual(["C0A", "C0B"]);
  expect(texts(sent)).toEqual([
    "Paused by Kim.",
    "Paused by Kim.",
    "Paused by Kim.",
  ]);
});

test("where no answer comes the rows go out on time, in order and without the line, and the channel is not asked about again for a while", async () => {
  const readersUntold = new Map([["install-1/C0LONGAGO", 0]]);
  const outsidersIn: Deps["outsidersIn"] = ({ channelId }) =>
    channelId === "C0ROOM" ? never() : Promise.resolve("absent");
  const began = Date.now();
  const sent = await drain(
    [
      [
        row("1", NAMED),
        row("2", { ...PLAIN, text: "Next." }),
        row("3", { ...NAMED, text: "Ended." }),
        row("4", NAMED, "C0KNOWN"),
      ],
      [row("5", { ...PLAIN, text: "Last.", for_members: "Last, by Kim." })],
    ],
    { outsidersIn, readersUntold, membersWaitMs: 20 },
  );
  expect(texts(sent)).toEqual([
    "Paused.",
    "Next.",
    "Ended.",
    "Paused by Kim.",
    "Last.",
  ]);
  // One short wait for the one channel that never answered.
  expect(Date.now() - began).toBeLessThan(2_000);
  expect(sent.asked).toEqual(["C0ROOM", "C0KNOWN"]);
  expect([...readersUntold.keys()]).toEqual(["install-1/C0ROOM"]);

  const nextPass = await drain([[row("6", NAMED)]], { readersUntold });
  expect(nextPass.asked).toEqual([]);
  expect(texts(nextPass)).toEqual(["Paused."]);
  // The time over, it is asked again.
  for (const key of readersUntold.keys()) readersUntold.set(key, Date.now());
  const later = await drain([[row("7", NAMED)]], { readersUntold });
  expect(texts(later)).toEqual(["Paused by Kim."]);
});

test.each([
  ["members alone", {}, true],
  [
    "a guest too",
    { outsidersIn: async (): Promise<Outsiders> => "present" },
    false,
  ],
  [
    "who is not known",
    { outsidersIn: async (): Promise<Outsiders> => "unknown" },
    false,
  ],
  ["another company too", { sharingOf: besides("external") }, false],
  ["someone just joined", { readByMembersOnly: async () => false }, false],
] as const)(
  "a routine draft says which places cannot be read, and why, where its channel is read by members alone: %s",
  async (_who, over, told) => {
    const draft: SurfaceOutboxBody = {
      text: "Every morning.",
      locale: "en",
      routine_proposal: {
        id: crypto.randomUUID(),
        name: "rounds",
        instructions: "look",
        schedule: { kind: "daily", time: "09:00" as never },
        time_zone: "UTC",
        next_run_at: "2026-12-27T09:00:00.000Z",
        thread_ts: null,
        on_count: 1,
        runs_within_day: 1,
        run_token_max: null,
        sources: [
          { kind: "issues", name: "acme/app", unread: { lacks: ["Issues"] } },
          { kind: "ci", name: "acme/app", unread: "turned_off" },
        ],
      },
    };
    const { posted } = await drain([[row("1", draft)]], over);
    expect(posted).toHaveLength(1);
    const drawn = JSON.stringify(
      posted.map((body) =>
        slackRoutineProposalRowBlocks({ kind: "routine_proposal", body }),
      ),
    );
    expect(drawn.includes("It cannot be read now")).toBe(told);
    expect(drawn.includes("Some places cannot be read now")).toBe(!told);
    expect([
      drawn.includes("lacks read permission"),
      drawn.includes("is off in the agent's GitHub settings"),
    ]).toEqual([told, told]);
  },
);

test("a look-around's card names only the channels seen to be public as it is sent", async () => {
  const card = {
    ...row("card", {
      ...PLAIN,
      looked_at: ["C0OPEN", "C0SECRET", "C0DOWN"],
    }),
    kind: "look_around_proposal" as const,
  };
  const channelPlace: Deps["slack"]["channelPlace"] = async (_token, id) => {
    if (id === "C0DOWN") throw new Error("no answer");
    const kind = id === "C0OPEN" ? "public_channel" : "private_channel";
    return { kind, sharing: "internal", organizations: [] };
  };
  const looked = async (slack: object) =>
    (await drain([[card]], { slack: slack as Deps["slack"] })).posted[0]
      ?.looked_at;
  expect(await looked({ channelPlace })).toEqual(["C0OPEN", "", ""]);
  expect(await looked({})).toEqual(["", "", ""]);
});

test("[보안] a channel a look-around did not read is named only while it is seen to be public as the line is sent", async () => {
  const places = ["OPEN", "SECRET", "DOWN"].map((name) => ({
    kind: "channel" as const,
    name: `#${name.toLowerCase()}`,
    channelId: `C0${name}`,
  }));
  const news = {
    unread: places.map((place) => ({
      ...place,
      reason: "channel_off" as const,
    })),
    readable: [...places, { kind: "channel" as const, name: "#gone" }],
  };
  const plain = { ...PLAIN, text: "Some places.", for_members: "Unnamed." };
  const batch = () => [
    [
      row("own", { ...plain, look_around_news: { ...news, routine: "a & b" } }),
      row("under", {
        ...PLAIN,
        text: "Fix it.",
        foot: { text: "Some places.", for_members: "Unnamed." },
        look_around_news: news,
      }),
    ],
  ];
  const channelPlace: Deps["slack"]["channelPlace"] = async (_token, id) => {
    if (id === "C0DOWN") throw new Error("no answer");
    const kind = id === "C0OPEN" ? "public_channel" : "private_channel";
    return { kind, sharing: "internal", organizations: [] };
  };
  const sent = async (slack: object, over: Parameters<typeof drain>[1] = {}) =>
    (
      await drain(batch(), { slack: slack as Deps["slack"], ...over })
    ).posted.map((body) => body.foot?.text ?? body.text);
  const off = "a Slack channel (the agent is turned off there)";
  const one = "Slack channel #open";
  const lines = (first: string) =>
    [
      `${first} (the agent is turned off there), ${off}, ${off}`,
      `${first}, a Slack channel, a Slack channel, a Slack channel`,
    ] as const;
  const [unread, readable] = lines(one);
  expect(await sent({ channelPlace })).toEqual([
    `The 'a & b' look-around could not look at: ${unread} · The 'a & b' look-around can now look at: ${readable}`,
    `Not looked at this time: ${unread} · It can now look at: ${readable}`,
  ]);
  // Slack does not say.
  const [unseen, unseenReadable] = lines("a Slack channel");
  expect((await sent({}))[1]).toBe(
    `Not looked at this time: ${unseen} · It can now look at: ${unseenReadable}`,
  );
  expect(
    await sent({ channelPlace }, { outsidersIn: async () => "present" }),
  ).toEqual(["Some places.", "Some places."]);
});

const READERS: [string, Parameters<typeof drain>[1], boolean][] = [
  ["members alone", {}, true],
  ["a guest too", { outsidersIn: async () => "present" }, false],
  ["another company too", { sharingOf: besides("external") }, false],
  ["who is not known", { outsidersIn: async () => "unknown" }, false],
];

/** Every place a look-around tells of what it did not read, of `count`. */
function told(count: number) {
  const places = Array.from({ length: count }, (_, n) => ({
    kind: "connector" as const,
    name: `tracker-${n}`,
  }));
  const unread = places.map((place) => ({
    ...place,
    reason: "failed" as const,
  }));
  const own = (news: Partial<Parameters<typeof lookAroundUnreadNotice>[1]>) => {
    const said = { unread: [], readable: [], ...news };
    const post = lookAroundUnreadNotice("en", said, "rounds");
    const under = lookAroundUnreadNotice("en", said);
    return [
      { ...PLAIN, text: post.text, for_members: post.forMembers },
      {
        ...PLAIN,
        text: "Fix it.",
        foot: { text: under.text, for_members: under.forMembers },
      },
    ];
  };
  const draft: SurfaceOutboxBody = {
    text: "Every morning.",
    locale: "en",
    routine_proposal: {
      id: "11111111-1111-4111-8111-111111111111",
      name: "rounds",
      instructions: "look",
      schedule: { kind: "daily", time: "09:00" as never },
      time_zone: "UTC",
      next_run_at: "2026-12-27T09:00:00.000Z",
      thread_ts: null,
      on_count: 1,
      runs_within_day: 1,
      run_token_max: null,
      // All of them on the list, `count` of them unread.
      sources: ["app", "web", "api"].map((name, n) => ({
        kind: "issues",
        name,
        ...(n < count && { unread: { lacks: ["Issues"] } }),
      })),
    },
  };
  return [...own({ unread }), ...own({ readable: places }), draft];
}
const drawnOf = (body: SurfaceOutboxBody) =>
  JSON.stringify([
    slackOutboxText(body),
    slackOutboxFoot(body),
    slackRoutineProposalRowBlocks({ kind: "routine_proposal", body }),
  ]);

test.each(READERS)(
  "[보안] places not looked at are named only where members alone read the channel: %s",
  async (_who, over, named) => {
    const said = async (count: number) =>
      (
        await drain([told(count).map((body, n) => row(`${n}`, body))], over)
      ).posted.map(drawnOf);
    const [one, three] = [await said(1), await said(3)];
    expect([one.length, three.length]).toEqual([5, 5]);
    // The same words for one place and for three: neither which nor how many.
    expect(one.map((text, n) => text === three[n])).toEqual(
      one.map(() => !named),
    );
    expect(three.slice(0, 4).map((text) => text.includes("tracker-"))).toEqual(
      Array(4).fill(named),
    );
    expect(three[4]?.includes("lacks read permission")).toBe(named);
  },
);

test.each(READERS)(
  "[보안] and the same as their cards are drawn again: %s",
  async (_who, over, named) => {
    const [, foot, , , draft] = told(3);
    const claim = (dedupeKey: string, body = {} as SurfaceOutboxBody) =>
      ({
        ...row(dedupeKey, body),
        install: { agentId: "agent-1", installationId: "install-1" },
        messageTs: "1700000000.000300",
        rendered: null,
        uncertainRev: 0,
        uncertain: false,
        inherited: false,
        attempts: 0,
      }) satisfies SurfaceCardClaim;
    const batches = [
      [
        claim("look_around_proposal:p", foot),
        claim("routine_proposal:p", draft),
      ],
    ];
    const cards = {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => batches.shift() ?? [],
      proposal: async (): Promise<SurfaceCardProposal> => ({
        state: "expired",
        sessionId: null,
        starterSlackUserId: null,
      }),
      beginSend: async () => new Date(0),
      finish: async () => true,
    } as never;
    const edits: string[] = [];
    await drain([], {
      ...over,
      cards,
      slack: {
        updateMessage: async (_token: string, message: unknown) => {
          edits.push(JSON.stringify(message));
        },
      } as never,
    });
    expect(edits).toHaveLength(2);
    expect(edits[0]?.includes("tracker-")).toBe(named);
    expect(edits[0]?.includes("Some places were not looked at")).toBe(!named);
    expect(edits[1]?.includes("lacks read permission")).toBe(named);
    expect(edits[1]?.includes("Some places cannot be read now")).toBe(!named);
  },
);

const HIDDEN_WORDS =
  /rounds|look at it|C0FOUND|Every morning|acme|\[Start\]|proposal\.start/;
const hiddenDraft = (): SurfaceOutboxBody => {
  const { routine_proposal: card, ...body } = told(0)[4] as SurfaceOutboxBody;
  if (card === undefined) throw new Error("no draft");
  return {
    ...body,
    routine_proposal: {
      ...card,
      instructions: "look at it",
      members_only: true,
      sources: undefined,
      found_by_search: { search: [{ id: "C0FOUND" }] } as never,
    },
  };
};

test.each(READERS)(
  "[보안] a draft no guest is to know of is on its card where members alone read the channel, and elsewhere only that there is one: %s",
  async (_who, over, shown) => {
    const { posted } = await drain([[row("1", hiddenDraft())]], over);
    const [body] = posted.map(slackRoutineProposalBody);
    if (body === undefined) throw new Error("not sent");
    const blocks = slackRoutineProposalRowBlocks({
      kind: "routine_proposal",
      body,
    });
    if (shown) {
      expect(JSON.stringify(blocks)).toContain("look at it");
      expect(JSON.stringify(blocks)).toContain("routine_proposal.start");
      return;
    }
    expect(slackOutboxText(body)).toBe("Proposed a routine");
    expect(JSON.stringify(blocks)).not.toMatch(HIDDEN_WORDS);
    expect(blocks).toMatchObject([
      { type: "section", text: { text: "Proposed a routine" } },
      {
        type: "actions",
        elements: [
          {
            action_id: "routine_proposal.view",
            text: { text: "View" },
            value: JSON.stringify({ p: body.routine_proposal?.id }),
          },
        ],
      },
    ]);
  },
);

test.each(
  READERS.flatMap(([who, over, shown]) =>
    (["started", "expired"] as const).map(
      (state) => [state, who, over, shown] as const,
    ),
  ),
)(
  "[보안] and once it is %s, its card tells it to members alone: %s",
  async (state, _who, over, shown) => {
    const claim = {
      ...row("routine_proposal:p", hiddenDraft()),
      kind: "routine_proposal" as const,
      install: { agentId: "agent-1", installationId: "install-1" },
      messageTs: "1700000000.000300",
      rendered: null,
      uncertainRev: 0,
      uncertain: false,
      inherited: false,
      attempts: 0,
    } satisfies SurfaceCardClaim;
    const batches = [[claim]];
    const edits: string[] = [];
    await drain([], {
      ...over,
      cards: {
        expireInflight: async () => 0,
        markDue: async () => 0,
        claim: async () => batches.shift() ?? [],
        proposal: async (): Promise<SurfaceCardProposal> => ({
          state,
          sessionId: null,
          starterSlackUserId: "U0KIM",
        }),
        beginSend: async () => new Date(0),
        finish: async () => true,
      } as never,
      slack: {
        updateMessage: async (_token: string, message: unknown) => {
          edits.push(JSON.stringify(message));
        },
      } as never,
    });
    expect(edits).toHaveLength(1);
    expect(edits[0]?.includes("look at it")).toBe(shown);
    if (shown) return;
    expect(edits[0]).toContain("Proposed a routine");
    expect(edits[0]).not.toMatch(HIDDEN_WORDS);
    expect(edits[0]).not.toMatch(
      /U0KIM|Started|expired|routine_proposal\.view/,
    );
  },
);

test.each(READERS)(
  "[보안] a line about a routine no guest is to know of goes up where members alone read the channel: %s",
  async (who, over, shown) => {
    // Another organization's people are outsiders too, as its members list says.
    const outsidersIn: Deps["outsidersIn"] =
      who === "another company too" ? async () => "present" : undefined;
    const line = {
      ...row("1", { ...PLAIN, members_only: true as const }),
      kind: "routine_notice" as const,
    };
    const { posted } = await drain([[line]], {
      ...over,
      ...(outsidersIn && { outsidersIn }),
    });
    expect(posted).toHaveLength(shown ? 1 : 0);
  },
);
