import { describe, expect, test } from "bun:test";
import {
  MEMORY_ACCESS_VALUES,
  MEMORY_FOLDER_KIND_VALUES,
  type MemoryAccess,
  REQUESTER_KIND_VALUES,
  SLACK_USER_KIND_VALUES,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  MEMORY_FOLDER_DIRECTORIES,
  type MemoryFolderKey,
  memoryFolderKeyText,
} from "../../memory/index.ts";
import {
  MEMORY_FOLDER_TABLE,
  type MemoryAudience,
  type MemoryTurnReach,
  memoryAccessOfPlan,
  memoryFoldersFor,
  memoryPlanOf,
  memorySavingOf,
} from "./memory-rules.ts";

const channel = { slackTeamId: "T1", channelId: "C1" };
const other = { slackTeamId: "T1", channelId: "C2" };

/** Each audience with its row of the design's table, folders by their key. */
const ROWS: [
  name: string,
  audience: MemoryAudience,
  reads: string[],
  writes: string | null,
][] = [
  ["a public channel", { kind: "workspace" }, ["everyone"], "everyone"],
  [
    "a session the managing team alone sees",
    { kind: "managing_team", teamId: "a" },
    ["everyone", "team:a"],
    "team:a",
  ],
  [
    "one of the managing team, alone",
    { kind: "person", userId: "u", teamId: "a" },
    ["everyone", "team:a", "person:u"],
    "person:u",
  ],
  [
    "another member, alone",
    { kind: "person", userId: "v", teamId: null },
    ["everyone", "person:v"],
    "person:v",
  ],
  [
    "whoever the assistant works for",
    { kind: "assistant", userId: "u" },
    ["person:u"],
    "person:u",
  ],
  [
    "a private channel",
    { kind: "channel", ...channel },
    ["everyone", "channel:T1:C1"],
    "channel:T1:C1",
  ],
  [
    "another private channel",
    { kind: "channel", ...other },
    ["everyone", "channel:T1:C2"],
    "channel:T1:C2",
  ],
  [
    "a channel with someone from outside",
    { kind: "shared_channel", ...channel },
    ["shared_channel:T1:C1"],
    "shared_channel:T1:C1",
  ],
  [
    "people or teams it was shared with",
    { kind: "members" },
    ["everyone"],
    null,
  ],
  ["readers not known", { kind: "unknown" }, [], null],
];

const texts = (keys: readonly MemoryFolderKey[]) =>
  keys.map(memoryFolderKeyText);
const textOf = (key: MemoryFolderKey | null) =>
  key === null ? null : memoryFolderKeyText(key);

const audienceArb = fc.constantFrom(...ROWS.map(([, audience]) => audience));
const rowOf = (audience: MemoryAudience) => {
  const row = ROWS.find(([, one]) => one === audience);
  if (row === undefined) throw new Error("no row");
  return { reads: row[2], writes: row[3] };
};

const DOMAINS = {
  agentAccess: MEMORY_ACCESS_VALUES,
  ceiling: MEMORY_ACCESS_VALUES,
  requesterKind: [...REQUESTER_KIND_VALUES, "unknown"],
  askerKind: [...SLACK_USER_KIND_VALUES, "unknown", null],
  preview: [false, true],
  conversation: [false, true],
} as const;

const reachArb = fc.record({
  agentAccess: fc.constantFrom(...DOMAINS.agentAccess),
  ceiling: fc.constantFrom(...DOMAINS.ceiling),
  requesterKind: fc.constantFrom(...DOMAINS.requesterKind),
  askerKind: fc.constantFrom(...DOMAINS.askerKind),
  preview: fc.boolean(),
  conversation: fc.boolean(),
  audiences: fc.array(audienceArb, { maxLength: 3 }),
  taken: fc.oneof(
    fc.constant("unknown" as const),
    fc.array(
      fc.constantFrom<MemoryFolderKey>(
        { kind: "everyone" },
        { kind: "team", teamId: "a" },
        { kind: "team", teamId: "b" },
        { kind: "person", userId: "u" },
        { kind: "channel", ...channel },
        { kind: "shared_channel", ...channel },
      ),
      { maxLength: 3 },
    ),
  ),
  keptFromGuests: fc.boolean(),
}) satisfies fc.Arbitrary<MemoryTurnReach>;

const rank = (access: MemoryAccess) => MEMORY_ACCESS_VALUES.indexOf(access);

/** A member's turn with nothing against it, for one thing changed at a time. */
const OPEN: MemoryTurnReach = {
  agentAccess: "read_write",
  ceiling: "read_write",
  audiences: [{ kind: "managing_team", teamId: "a" }],
  requesterKind: "user",
  askerKind: "member",
  preview: false,
  conversation: false,
  taken: [],
  keptFromGuests: false,
};

describe("the folders of a turn's readers", () => {
  test.each(ROWS)("%s", (_name, audience, reads, writes) => {
    const folders = memoryFoldersFor([audience]);
    expect(texts(folders.read)).toEqual(reads);
    expect(textOf(folders.write)).toBe(writes);
  });

  test("every audience has a row, and every kind of folder is written by one", () => {
    expect(new Set(ROWS.map(([, { kind }]) => kind))).toEqual(
      new Set(Object.keys(MEMORY_FOLDER_TABLE)) as never,
    );
    expect(
      new Set(
        Object.values(MEMORY_FOLDER_TABLE).flatMap(({ writes }) =>
          writes === null ? [] : [writes],
        ),
      ),
    ).toEqual(new Set(MEMORY_FOLDER_KIND_VALUES));
    expect(new Set(Object.keys(MEMORY_FOLDER_DIRECTORIES))).toEqual(
      new Set(MEMORY_FOLDER_KIND_VALUES),
    );
  });

  test("nobody known to read it is nothing to read", () => {
    expect(memoryFoldersFor([])).toEqual({ read: [], write: null });
  });

  test("readers in several places are handed what each of them may read, and write only where they are the same", () => {
    assertProperty(
      fc.property(
        fc.array(audienceArb, { minLength: 1, maxLength: 3 }),
        (audiences) => {
          const { read, write } = memoryFoldersFor(audiences);
          const rows = audiences.map(rowOf);
          const [first] = rows;
          const shared = first?.reads.filter((key) =>
            rows.every(({ reads }) => reads.includes(key)),
          );
          const same = audiences.every((one) => one === audiences[0]);
          return (
            JSON.stringify(texts(read)) === JSON.stringify(shared) &&
            textOf(write) === (same ? (first?.writes ?? null) : null)
          );
        },
      ),
    );
  });

  test("no two folders read together have one directory", () => {
    for (const [, audience] of ROWS) {
      const directories = memoryFoldersFor([audience]).read.map(
        ({ kind }) => MEMORY_FOLDER_DIRECTORIES[kind],
      );
      expect(new Set(directories).size).toBe(directories.length);
    }
  });
});

describe("the memory a turn is handed", () => {
  test("a member's turn reads and writes as its readers' row says", () => {
    for (const [, audience, reads, writes] of ROWS) {
      const plan = memoryPlanOf({ ...OPEN, audiences: [audience] });
      expect(texts(plan.read)).toEqual(reads);
      expect(textOf(plan.write)).toBe(writes);
    }
  });

  test("[보안] one that holds what is kept from guests reads as any does, and writes only the folder of its person or of a channel with none of them in it", () => {
    for (const [, audience, reads, writes] of ROWS) {
      const reach = {
        ...OPEN,
        audiences: [audience],
        keptFromGuests: true,
      };
      const plan = memoryPlanOf(reach);
      expect(texts(plan.read)).toEqual(reads);
      const own = ["person", "assistant", "channel"].includes(audience.kind);
      expect(textOf(plan.write)).toBe(own ? writes : null);
      // Whoever asks for something to be remembered is told where it would be.
      expect(memorySavingOf(reach, "member")).toBe(
        own ? "here" : writes === null ? "nowhere" : "update",
      );
    }
  });

  test("a turn is never handed more than the agent's setting, the workspace ceiling and its readers allow, and writes only what it reads", () => {
    assertProperty(
      fc.property(reachArb, (reach) => {
        const plan = memoryPlanOf(reach);
        const access = rank(memoryAccessOfPlan(plan));
        const allowed = texts(memoryFoldersFor(reach.audiences).read);
        const read = texts(plan.read);
        return (
          access <= rank(reach.agentAccess) &&
          access <= rank(reach.ceiling) &&
          read.every((key) => allowed.includes(key)) &&
          (plan.write === null ||
            read.includes(memoryFolderKeyText(plan.write)))
        );
      }),
    );
  });

  test("a turn some reader of which is not known is handed nothing, whoever asked", () => {
    assertProperty(
      fc.property(reachArb, (reach) => {
        const { read } = memoryPlanOf({
          ...reach,
          audiences: [...reach.audiences, { kind: "unknown" }],
        });
        return read.length === 0;
      }),
    );
  });

  test.each(["guest", "external", "unknown"] as const)(
    "a turn asked by someone %s is handed nothing but a shared channel's own folder",
    (askerKind) => {
      for (const [, audience, reads] of ROWS) {
        const { read, write } = memoryPlanOf({
          ...OPEN,
          audiences: [audience],
          askerKind,
        });
        const shared = audience.kind === "shared_channel";
        expect(texts(read)).toEqual(shared ? reads : []);
        expect(write !== null).toBe(shared && askerKind !== "unknown");
      }
    },
  );

  test.each<[string, Partial<MemoryTurnReach>]>([
    ["an agent whose memory is read only", { agentAccess: "read_only" }],
    ["a workspace whose ceiling is read only", { ceiling: "read_only" }],
    ["a conversation turn", { conversation: true }],
    ["a preview", { preview: true }],
    ["a turn an API key asked", { requesterKind: "api_key" }],
    ["a requester not known", { requesterKind: "unknown" }],
    [
      "a routine a guest made",
      { requesterKind: "routine", askerKind: "guest" },
    ],
    [
      "a routine of nobody known",
      { requesterKind: "routine", askerKind: "unknown" },
    ],
    ["a session that took in what no folder names", { taken: "unknown" }],
    [
      "a session that took in a folder its readers may not read",
      { taken: [{ kind: "person", userId: "u" }] },
    ],
  ])("%s reads the same folders and writes none", (_name, changed) => {
    const plan = memoryPlanOf({ ...OPEN, ...changed });
    expect(texts(plan.read)).toEqual(["everyone", "team:a"]);
    expect(plan.write).toBeNull();
  });

  test("a member's routine writes, and so does a session that took in only folders its readers may read", () => {
    for (const changed of [
      { requesterKind: "routine" },
      {
        taken: [{ kind: "everyone" }, { kind: "team", teamId: "a" }],
      },
    ] satisfies Partial<MemoryTurnReach>[]) {
      expect(textOf(memoryPlanOf({ ...OPEN, ...changed }).write)).toBe(
        "team:a",
      );
    }
  });

  test.each<
    [
      string,
      Partial<MemoryTurnReach>,
      asker: MemoryTurnReach["askerKind"],
      ReturnType<typeof memorySavingOf>,
    ]
  >([
    ["a turn that writes", {}, "member", "here"],
    [
      "a session that took in what no folder names",
      { taken: "unknown" },
      "member",
      "new_thread",
    ],
    [
      "a member's turn with another's words",
      { askerKind: "guest" },
      "member",
      "new_thread",
    ],
    ["a guest's own turn", { askerKind: "guest" }, "guest", "nowhere"],
    [
      "an agent that only reads",
      { agentAccess: "read_only", taken: "unknown" },
      "member",
      "nowhere",
    ],
    [
      "a session shared with some",
      { audiences: [{ kind: "members" }] },
      "member",
      "nowhere",
    ],
    [
      "a session with a package update's words",
      { keptFromGuests: true },
      "member",
      "update",
    ],
    [
      "one person's with them",
      {
        keptFromGuests: true,
        audiences: [{ kind: "person", userId: "a", teamId: "a" }],
      },
      "member",
      "here",
    ],
    [
      "one with them that would not save anyway",
      { keptFromGuests: true, taken: "unknown" },
      "member",
      "new_thread",
    ],
    ["a preview", { preview: true }, "member", "nowhere"],
    ["an agent whose memory is off", { agentAccess: "off" }, "member", null],
    ["a workspace whose ceiling is off", { ceiling: "off" }, "member", null],
  ])(
    "asked to remember something, %s says where that is saved",
    (_name, changed, asker, saving) => {
      expect(memorySavingOf({ ...OPEN, ...changed }, asker)).toBe(saving);
    },
  );

  test("a turn writes only for a person or their routine, whatever else is so", () => {
    assertProperty(
      fc.property(
        reachArb,
        (reach) =>
          memoryPlanOf(reach).write === null ||
          reach.requesterKind === "user" ||
          reach.requesterKind === "routine",
      ),
    );
  });
});
