import { describe, expect, test } from "bun:test";
import {
  type ChannelOwners,
  type ConversationAct,
  type ConversationActor,
  type ConversationParties,
  conversationRefusal,
  copyGoesWith,
  listsHidden,
  mayCallOff,
} from "./conversation-authority.ts";

const person = "person";
const actors = {
  person: { userId: person, owner: false, primaryOwner: false },
  member: { userId: "member", owner: false, primaryOwner: false },
  owner: { userId: "owner", owner: true, primaryOwner: false },
  primary: { userId: "primary", owner: true, primaryOwner: true },
} satisfies Record<string, Omit<ConversationActor, "sees">>;
type Who = keyof typeof actors;
const everyone = Object.keys(actors) as Who[];

const own: ConversationParties = {
  kind: "personal",
  personUserId: person,
  departed: false,
};
const left: ConversationParties = { ...own, departed: true };
const closed: ConversationParties = { kind: "closed_talk" };
const shared = (owners: boolean): ConversationParties => ({
  kind: "shared",
  owners,
});
const team = (channelOwners: ChannelOwners | null): ConversationParties => ({
  kind: "team",
  channelOwners,
});

/** What each is answered; "yes" for who may. */
const answers = (
  act: ConversationAct,
  parties: ConversationParties,
  sees: (who: Who) => boolean,
) =>
  Object.fromEntries(
    everyone.map((who) => [
      who,
      conversationRefusal(act, parties, {
        ...actors[who],
        sees: sees(who),
      }) ?? "yes",
    ]),
  );
const nobody = () => false;
const all = () => true;

describe("who hides and who deletes", () => {
  test("a person's own conversation: they hide it, an owner deletes it", () => {
    const sees = (who: Who) => who === "person";
    expect(answers("hide", own, sees)).toEqual({
      person: "yes",
      member: "not_found",
      owner: "unseen",
      primary: "unseen",
    });
    expect(answers("delete", own, sees)).toEqual({
      person: "owner_only",
      member: "not_found",
      owner: "yes",
      primary: "yes",
    });
  });

  test("a departed person's: the primary owner", () => {
    for (const act of ["hide", "delete"] as const) {
      expect(answers(act, left, nobody)).toEqual({
        person: "not_found",
        member: "not_found",
        owner: "primary_owner_only",
        primary: "yes",
      });
    }
  });

  test("a team's or a channel's: an owner who sees it", () => {
    for (const act of ["hide", "delete"] as const) {
      for (const owners of [null, "some", "none", "unknown"] as const) {
        expect(answers(act, team(owners), all)).toEqual({
          person: "owner_only",
          member: "owner_only",
          owner: "yes",
          primary: "yes",
        });
      }
      expect(answers(act, team(null), nobody)).toEqual({
        person: "not_found",
        member: "not_found",
        owner: "not_found",
        primary: "not_found",
      });
    }
  });

  test("a team's closed talk: an owner deletes it, and nobody hides it", () => {
    const refusals = (owners: string) => ({
      person: "not_found",
      member: "not_found",
      owner: owners,
      primary: owners,
    });
    expect(answers("hide", closed, nobody)).toEqual(refusals("unseen"));
    expect(answers("delete", closed, nobody)).toEqual(refusals("yes"));
  });

  test("a session shown to people chosen for it: an owner among them, and any owner deletes it where none is", () => {
    const among = (who: Who) => who === "member" || who === "owner";
    for (const act of ["hide", "delete"] as const) {
      expect(answers(act, shared(true), among)).toEqual({
        person: "not_found",
        member: "owner_only",
        owner: "yes",
        primary: act === "hide" ? "unseen" : "owner_in_share",
      });
    }
    const sees = (who: Who) => who === "member";
    expect(answers("hide", shared(false), sees)).toEqual({
      person: "not_found",
      member: "owner_only",
      owner: "unseen",
      primary: "unseen",
    });
    expect(answers("delete", shared(false), sees)).toEqual({
      person: "not_found",
      member: "owner_only",
      owner: "yes",
      primary: "yes",
    });
  });

  test.each([
    ["none", "yes"],
    ["some", "owner_in_channel"],
    ["unknown", "channel_unknown"],
  ] as const)(
    "a private channel's an owner does not see, with %s of the owners in it",
    (owners, deletes) => {
      expect(answers("hide", team(owners), nobody)).toMatchObject({
        member: "not_found",
        owner: "unseen",
        primary: "unseen",
      });
      expect(answers("delete", team(owners), nobody)).toMatchObject({
        member: "not_found",
        owner: deletes,
        primary: deletes,
      });
    },
  );
});

describe("a hidden conversation", () => {
  const having = (
    ask: (actor: ConversationActor) => boolean,
    sees: (who: Who) => boolean,
  ) => everyone.filter((who) => ask({ ...actors[who], sees: sees(who) }));

  test("is listed to its person, the owners who see it, and once its deletion is booked to who booked it and the primary owner", () => {
    const lists = (
      parties: ConversationParties,
      sees: (who: Who) => boolean,
      bookedBy?: string,
    ) =>
      having(
        (actor) =>
          listsHidden(
            parties,
            actor,
            bookedBy === undefined ? null : { bookedBy },
          ),
        sees,
      );
    expect(lists(own, (who) => who === "person")).toEqual(["person"]);
    expect(lists(own, (who) => who === "person", "owner")).toEqual([
      "person",
      "owner",
      "primary",
    ]);
    expect(lists(own, nobody, "another")).toEqual(["person", "primary"]);
    expect(lists(left, nobody)).toEqual([]);
    expect(lists(team(null), all)).toEqual(["owner", "primary"]);
    expect(lists(team("none"), nobody)).toEqual([]);
    expect(lists(team("none"), nobody, "another")).toEqual(["primary"]);
    expect(lists(closed, nobody)).toEqual([]);
    expect(lists(closed, nobody, "owner")).toEqual(["owner", "primary"]);
    expect(lists(shared(false), nobody)).toEqual([]);
    expect(lists(shared(false), nobody, "another")).toEqual(["primary"]);
    expect(lists(shared(true), (who) => who !== "primary")).toEqual(["owner"]);
  });

  test("keeps its deletion booked but for an owner who has it listed or may delete it", () => {
    const off = (parties: ConversationParties, bookedBy: string) =>
      having((actor) => mayCallOff(parties, actor, { bookedBy }), nobody);
    expect(off(own, "another")).toEqual(["owner", "primary"]);
    expect(off(closed, "another")).toEqual(["owner", "primary"]);
    expect(off(shared(false), "another")).toEqual(["owner", "primary"]);
    expect(off(shared(true), "another")).toEqual(["primary"]);
    expect(off(left, "another")).toEqual(["primary"]);
    expect(off(team("some"), "another")).toEqual(["primary"]);
    expect(off(team("some"), "owner")).toEqual(["owner", "primary"]);
    expect(off(team("unknown"), "another")).toEqual(["owner", "primary"]);
    // Who booked it is an owner no more.
    expect(off(team("some"), "member")).toEqual(["primary"]);
  });
});

test.each([
  ["their own copy only they see", own, true, person, false, true],
  ["another person's copy", own, true, "member", false, false],
  ["a copy of nobody known", own, true, null, false, false],
  ["their copy the team sees", own, false, person, true, false],
  ["a team copy the owner sees", team(null), false, person, true, true],
  ["a team copy they do not see", team(null), false, person, false, false],
  ["a copy only one person sees", team(null), true, "owner", true, false],
] as const)(
  "%s: whether it is hidden with the conversation",
  (_, parties, personal, personUserId, sees, goes) => {
    expect(copyGoesWith(parties, { personal, personUserId, sees })).toBe(goes);
  },
);
