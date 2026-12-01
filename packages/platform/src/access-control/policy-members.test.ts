import { describe, expect, test } from "bun:test";
import type { MemberVerdict, WorkspaceRole } from "@werft-ai/contracts";
import {
  assignableRoles,
  type MemberAction,
  memberActions,
  memberVerdict,
} from "./member-rules.ts";

const A = { allowed: true } as const;
const U = { allowed: false, reason: "unchanged" } as const;
const S = { allowed: false, reason: "self_protected" } as const;
const M = { allowed: false, reason: "member_disabled" } as const;
const C = { allowed: false, reason: "account_disabled" } as const;

const states = {
  live: { membershipDisabled: false, accountDisabled: false },
  "membership off": { membershipDisabled: true, accountDisabled: false },
  "account off": { membershipDisabled: false, accountDisabled: true },
  "both off": { membershipDisabled: true, accountDisabled: true },
} as const;

type Row = readonly [
  target: WorkspaceRole | "self",
  state: keyof typeof states,
  changeAdmin: MemberVerdict,
  changeMember: MemberVerdict,
  disable: MemberVerdict,
  enable: MemberVerdict,
];

// The actor is an admin. Columns are change to admin/member, disable, enable.
const rows = [
  ["self", "live", S, S, S, S],
  ["admin", "live", U, A, A, U],
  ["admin", "membership off", M, M, U, A],
  ["admin", "account off", C, C, A, C],
  ["admin", "both off", C, C, U, C],
  ["member", "live", A, U, A, U],
  ["member", "membership off", M, M, U, A],
  ["member", "account off", C, C, A, C],
  ["member", "both off", C, C, U, C],
] as const satisfies readonly Row[];

const actions: readonly MemberAction[] = [
  { kind: "change_role", role: "admin" },
  { kind: "change_role", role: "member" },
  { kind: "disable" },
  { kind: "enable" },
];

describe("member policy truth table", () => {
  for (const [subject, state, ...expected] of rows) {
    const name = subject === "self" ? "self" : `${subject} (${state})`;
    test(`admin → ${name}`, () => {
      const actor = { userId: "actor", role: "admin" } as const;
      const target = {
        userId: subject === "self" ? "actor" : "target",
        role: subject === "self" ? actor.role : subject,
        ...states[state],
      };
      const [admin, member, disable, enable] = expected;
      expect(memberActions(actor, target)).toEqual({
        change_role: {
          admin,
          member,
          owner: { allowed: false, reason: "owner_protected" },
        },
        disable,
        enable,
      });
      expect(
        actions.map((action) => memberVerdict(actor, target, action)),
      ).toEqual([...expected]);
    });
  }

  test("an admin may assign every role", () => {
    expect(assignableRoles()).toEqual(["admin", "member"]);
  });
});
