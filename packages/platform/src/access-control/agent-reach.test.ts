import { describe, expect, test } from "bun:test";
import {
  type AgentStanding,
  decideReach,
  type ReachQuestion,
  standingOf,
} from "./agent-reach.ts";
import type { UsageFacts } from "./agent-usage-decision.ts";

// The letters are, in order, someone inside the agent, someone its usage lets
// in, and someone outside both: o allowed, r role, p agent_private, n
// not_found, d dm_off.
const LETTERS = {
  role: "r",
  agent_private: "p",
  not_found: "n",
  dm_off: "d",
} as const;
const RELATIONS: readonly AgentStanding[] = ["team_viewer", "member", null];

type Row = Omit<ReachQuestion, "relation">;

const letters = (question: Row) =>
  RELATIONS.map((relation) => {
    const reach = decideReach({ ...question, relation });
    return reach.allowed ? "o" : LETTERS[reach.reason];
  }).join("");

const session = (
  scope: "workspace" | "private_channel" | "private" | "people",
  as: { owns?: true; named?: true; heldAgent?: true } = {},
) => ({ scope, owns: false, named: false, heldAgent: false, ...as });
const member = { place: "private_channel", channelMember: true } as const;
const stranger = { place: "private_channel", channelMember: false } as const;
const ownDm = { place: "dm", dm: { own: true, enabled: true } } as const;
const offDm = { place: "dm", dm: { own: true, enabled: false } } as const;

describe("decideReach", () => {
  test.each<[string, Row, string]>([
    [
      "public_channel × start",
      { place: "public_channel", act: "start" },
      "oop",
    ],
    [
      "public_channel × change_channel",
      { place: "public_channel", act: "change_channel" },
      "orp",
    ],
    [
      "private_channel × change_channel",
      { ...member, act: "change_channel" },
      "orp",
    ],
    [
      "public_channel × continue, another's session",
      {
        place: "public_channel",
        act: "continue",
        session: session("workspace"),
      },
      "oop",
    ],
    [
      "public_channel × view_session, another's session",
      {
        place: "public_channel",
        act: "view_session",
        session: session("workspace"),
      },
      "oon",
    ],
    [
      "public_channel × view_session, narrowed to people",
      {
        place: "public_channel",
        act: "view_session",
        session: session("people"),
      },
      "nnn",
    ],
    [
      "public_channel × view_session, only me",
      {
        place: "public_channel",
        act: "view_session",
        session: session("private"),
      },
      "nnn",
    ],
    [
      "public_channel × interrupt, another's session",
      {
        place: "public_channel",
        act: "interrupt",
        session: session("workspace"),
      },
      "oon",
    ],
    [
      "public_channel × control, another's session",
      {
        place: "public_channel",
        act: "control",
        session: session("workspace"),
      },
      "orn",
    ],
    [
      "private_channel × interrupt",
      { ...member, act: "interrupt", session: session("private_channel") },
      "oon",
    ],
    [
      "private_channel × control",
      { ...member, act: "control", session: session("private_channel") },
      "oon",
    ],
    [
      "web × interrupt, another's session",
      { place: "web", act: "interrupt", session: session("workspace") },
      "onn",
    ],
    ["private_channel × start", { ...member, act: "start" }, "oop"],
    [
      "private_channel × start, not a member",
      { ...stranger, act: "start" },
      "nnn",
    ],
    [
      "private_channel × continue",
      { ...member, act: "continue", session: session("private_channel") },
      "oop",
    ],
    [
      "private_channel × view_session",
      { ...member, act: "view_session", session: session("private_channel") },
      "oon",
    ],
    [
      "private_channel × view_session, not a member",
      { ...stranger, act: "view_session", session: session("private_channel") },
      "nnn",
    ],
    ["dm × start from Slack", { place: "dm", act: "start" }, "oop"],
    ["dm × start, off", { ...offDm, act: "start" }, "ddd"],
    ["dm × continue, the own web DM", { ...ownDm, act: "continue" }, "oon"],
    ["dm × continue, the own web DM off", { ...offDm, act: "continue" }, "ddn"],
    ["dm × continue from Slack", { place: "dm", act: "continue" }, "oop"],
    [
      "dm × view_session, another person's",
      {
        place: "dm",
        dm: { own: false, enabled: true },
        act: "view_session",
        session: session("private"),
      },
      "nnn",
    ],
    ["web × start", { place: "web", act: "start" }, "oop"],
    [
      "web × view_session, another's session",
      { place: "web", act: "view_session", session: session("workspace") },
      "onn",
    ],
    [
      "web × view_session, named on it",
      {
        place: "web",
        act: "view_session",
        session: session("people", { named: true }),
      },
      "ooo",
    ],
    [
      "web × continue, named on it",
      {
        place: "web",
        act: "continue",
        session: session("people", { named: true }),
      },
      "oop",
    ],
    ["web × list_manage", { place: "web", act: "list_manage" }, "onn"],
    ["web × list_callable", { place: "web", act: "list_callable" }, "oon"],
  ])("%s", (_name, question, expected) => {
    expect(letters(question)).toBe(expected);
  });

  // Before publication everyone but its admins reads as outside.
  test("someone outside is allowed nothing anywhere", () => {
    const places = ["public_channel", "private_channel", "dm", "web"] as const;
    const acts = [
      "list_manage",
      "list_callable",
      "start",
      "change_channel",
      "continue",
      "view_session",
      "interrupt",
      "control",
    ] as const;
    for (const place of places) {
      for (const act of acts) {
        const got = letters({ place, act, channelMember: true })[2];
        expect([place, act, got === "o"]).toEqual([place, act, false]);
      }
    }
  });

  test("a session's own rows: who made it, and a held agent's", () => {
    const view = (
      place: "web" | "private_channel",
      as: NonNullable<Row["session"]>,
    ) =>
      letters({ place, channelMember: true, act: "view_session", session: as });
    expect(view("web", session("private", { owns: true }))).toBe("ooo");
    expect(view("web", session("private"))).toBe("nnn");
    expect(view("web", session("workspace", { heldAgent: true }))).toBe("ooo");
    // The door of a private channel wants the agent's use, whoever made it.
    expect(view("private_channel", session("private", { owns: true }))).toBe(
      "oon",
    );
    expect(view("private_channel", session("private"))).toBe("nnn");
  });
});

describe("standingOf", () => {
  const none: UsageFacts = {
    scope: "private",
    agentKey: false,
    personless: false,
    workspaceAdmin: false,
    named: false,
    usageTeams: [],
    teams: [],
  };
  const inTeam = (relation: "manager" | "team_member" | "team_viewer") => ({
    teams: [{ teamId: "t", relation }],
  });

  test.each<[string, Partial<UsageFacts>, AgentStanding]>([
    ["the agent's key", { agentKey: true }, "team_viewer"],
    ["a workspace admin", { workspaceAdmin: true }, "team_viewer"],
    ["one named on it", { named: true }, "manager"],
    ["one a team makes its manager", inTeam("manager"), "manager"],
    ["one of a team it is on", inTeam("team_member"), "team_member"],
    ["one of the holding team", inTeam("team_viewer"), "team_viewer"],
    [
      "one in two teams, by the stronger",
      { teams: [...inTeam("team_member").teams, ...inTeam("manager").teams] },
      "manager",
    ],
    ["a member of a usage team", { usageTeams: ["t"] }, "member"],
    ["anyone, the agent open", { scope: "workspace" }, "member"],
    ["no one the agent lists", {}, null],
  ])("%s", (_name, facts, expected) => {
    expect(standingOf({ ...none, ...facts })).toBe(expected);
  });
});
