import { describe, expect, test } from "bun:test";
import {
  RELATION_VALUES,
  RELATIONS,
  type RelationKind,
  relationHolds,
} from "./relations.ts";

const KINDS = Object.keys(RELATIONS) as RelationKind[];

/** Of any kind: here the needed one comes from the kind's own list. */
const holds = relationHolds as (
  kind: RelationKind,
  held: Parameters<typeof relationHolds>[1],
  needed: string,
) => boolean;

const heldBy = (kind: RelationKind) =>
  Object.fromEntries(
    RELATION_VALUES[kind].map((held) => [
      held,
      RELATION_VALUES[kind].filter((needed) => holds(kind, held, needed)),
    ]),
  );

describe("relationHolds", () => {
  test("a relation holds itself and what it is written to hold, all the way down", () => {
    expect(heldBy("workspace")).toEqual({
      primary_owner: ["primary_owner", "owner", "member"],
      owner: ["owner", "member"],
      member: ["member"],
    });
    expect(heldBy("team")).toEqual({
      manager: ["manager", "member"],
      member: ["member"],
    });
    expect(heldBy("agent")).toEqual({
      manager: ["manager", "team_member", "team_viewer", "member"],
      team_member: ["team_member", "team_viewer", "member"],
      team_viewer: ["team_viewer", "member"],
      member: ["member"],
    });
  });

  test("a name that is no relation holds nothing", () => {
    const unknown = [
      null,
      undefined,
      "",
      "admin",
      "lead",
      "Owner",
      "root",
      "toString",
      "__proto__",
      ["lead", "root"],
      [],
    ];
    for (const kind of KINDS) {
      for (const needed of RELATION_VALUES[kind]) {
        for (const held of unknown) {
          expect([held, holds(kind, held, needed)]).toEqual([held, false]);
        }
      }
    }
  });

  test("of several, any one is enough", () => {
    expect(relationHolds("agent", ["unknown", "manager"], "team_member")).toBe(
      true,
    );
    expect(relationHolds("agent", ["member"], "team_member")).toBe(false);
  });

  test("the list names every relation", () => {
    for (const kind of KINDS) {
      expect(new Set<string>(RELATION_VALUES[kind])).toEqual(
        new Set(Object.keys(RELATIONS[kind])),
      );
    }
  });
});
