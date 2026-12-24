import { describe, test } from "bun:test";
import {
  MEMORY_ACCESS_VALUES,
  type MemoryAccess,
  REQUESTER_KIND_VALUES,
  SESSION_SHARE_SCOPE_VALUES,
  SLACK_USER_KIND_VALUES,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { type MemoryTurnPlace, turnMemoryAccess } from "./memory-access.ts";

const DOMAINS = {
  agentAccess: MEMORY_ACCESS_VALUES,
  ceiling: MEMORY_ACCESS_VALUES,
  scope: [...SESSION_SHARE_SCOPE_VALUES, "unknown"],
  requesterKind: [...REQUESTER_KIND_VALUES, "unknown"],
  slackUserKind: [...SLACK_USER_KIND_VALUES, "unknown", null],
  companyOnly: [false, true],
  askedInside: [false, true],
  turnOrigin: ["direct_message", "other"],
  preview: [false, true],
  conversation: [false, true],
  earlierBelowReadWrite: [false, true],
} as const satisfies {
  [K in keyof MemoryTurnPlace]: readonly MemoryTurnPlace[K][];
};

function* everyPlace(): Generator<MemoryTurnPlace> {
  const keys = Object.keys(DOMAINS) as (keyof MemoryTurnPlace)[];
  const walk = function* (
    at: number,
    partial: Partial<MemoryTurnPlace>,
  ): Generator<MemoryTurnPlace> {
    const key = keys[at];
    if (key === undefined) {
      yield partial as MemoryTurnPlace;
      return;
    }
    for (const value of DOMAINS[key]) {
      yield* walk(at + 1, { ...partial, [key]: value });
    }
  };
  yield* walk(0, {});
}

const placeArb = fc.record(
  Object.fromEntries(
    Object.entries(DOMAINS).map(([key, values]) => [
      key,
      fc.constantFrom(...values),
    ]),
  ) as { [K in keyof MemoryTurnPlace]: fc.Arbitrary<MemoryTurnPlace[K]> },
);

const rank = (access: MemoryAccess) => MEMORY_ACCESS_VALUES.indexOf(access);

// The design's table, read row by row: the first row that names the place
// decides, and the agent's setting and the ceiling cap whatever it says.
function expected(place: MemoryTurnPlace): MemoryAccess {
  const cap = Math.min(rank(place.agentAccess), rank(place.ceiling));
  const offBecause = [
    cap === 0,
    place.scope === "unknown",
    place.slackUserKind === "guest" || place.slackUserKind === "external",
    place.slackUserKind === "unknown",
    !place.companyOnly, // read by someone outside, or not known not to be
    !place.askedInside, // asked by someone outside the agent, or by nobody known
  ];
  if (offBecause.some(Boolean)) return "off";
  const readOnlyBecause = [
    place.scope !== "workspace", // private, private_channel, people, team
    place.turnOrigin === "direct_message",
    place.conversation,
    place.preview,
    place.requesterKind !== "user", // no person, an API key or a bot
    place.earlierBelowReadWrite,
  ];
  const verdict = readOnlyBecause.some(Boolean) ? 1 : 2;
  return MEMORY_ACCESS_VALUES[Math.min(cap, verdict)] as MemoryAccess;
}

const cells = [...everyPlace()].map((place) => [place] as [MemoryTurnPlace]);

describe("the memory access a turn is handed", () => {
  test("every cell of the place table judges as the table says", () => {
    // 3 x 3 x 6 x 6 x 5 x 2 x 2 x 2 x 2 x 2 x 2: the whole table, not a sample.
    if (cells.length !== 103_680) throw new Error(`${cells.length} cells`);
    assertProperty(
      fc.property(
        placeArb,
        (place) => turnMemoryAccess(place) === expected(place),
      ),
      { examples: cells, runs: 0 },
    );
  });

  test("a turn is never handed more than the agent's setting and the workspace ceiling allow", () => {
    assertProperty(
      fc.property(placeArb, (place) => {
        const access = rank(turnMemoryAccess(place));
        return (
          access <= rank(place.agentAccess) && access <= rank(place.ceiling)
        );
      }),
    );
  });

  test("once a turn of a session is below read-write, no later turn of it writes", () => {
    assertProperty(
      fc.property(
        placeArb,
        (place) =>
          turnMemoryAccess({ ...place, earlierBelowReadWrite: true }) !==
          "read_write",
      ),
    );
  });

  test("only a member's turn in a session the whole workspace sees, with no one from outside, writes", () => {
    assertProperty(
      fc.property(placeArb, (place) => {
        const open = {
          ...place,
          agentAccess: "read_write",
          ceiling: "read_write",
          scope: "workspace",
          requesterKind: "user",
          companyOnly: true,
          askedInside: true,
          turnOrigin: "other",
          preview: false,
          conversation: false,
          earlierBelowReadWrite: false,
        } satisfies MemoryTurnPlace;
        const writes = turnMemoryAccess(open) === "read_write";
        return (
          writes ===
          (place.slackUserKind === null || place.slackUserKind === "member")
        );
      }),
    );
  });
});
