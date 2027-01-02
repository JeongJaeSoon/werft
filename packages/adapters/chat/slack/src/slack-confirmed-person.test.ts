import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole } from "@werft-ai/contracts";
import type { LinkedSubject } from "@werft-ai/platform";
import {
  confirmSlackPerson,
  consoleCallerOf,
} from "./slack-confirmed-person.ts";

const WORKSPACE = randomUUID();
const USER = randomUUID();
const TEAM = "T0TEAM";
const PERSON = "U0PERSON";

const linked: LinkedSubject = {
  status: "linked",
  linkedAccount: { id: randomUUID(), revision: 1 },
  userId: USER,
  workspaceId: WORKSPACE,
  role: "member",
};

async function confirm(input: {
  user?: Record<string, unknown> | Error;
  link?: LinkedSubject;
}) {
  const asked: unknown[] = [];
  const person = await confirmSlackPerson(
    {
      slack: {
        userInfo: async () => {
          if (input.user instanceof Error) throw input.user;
          return { id: PERSON, team_id: TEAM, ...input.user };
        },
      },
      links: {
        resolveLinkedSubject: async (account) => {
          asked.push(account);
          return input.link ?? linked;
        },
      },
      logger: { warn() {} },
    },
    {
      workspaceId: WORKSPACE,
      teamId: TEAM,
      slackUserId: PERSON,
      botToken: "bot-credential",
    },
  );
  return { person, asked };
}

describe("who is behind a Slack account", () => {
  test("a member of the team with a live link is confirmed, by the account Slack named", async () => {
    const { person, asked } = await confirm({});
    expect(person).toEqual({ kind: "confirmed", userId: USER, role: "member" });
    expect(asked).toEqual([
      { provider: "slack", externalTenant: TEAM, externalUserId: PERSON },
    ]);
  });

  test.each([
    ["a guest", { is_restricted: true }, "outsider"],
    ["a single-channel guest", { is_ultra_restricted: true }, "outsider"],
    ["a person of another organization", { is_stranger: true }, "outsider"],
    ["one of another team", { team_id: "T0ELSE" }, "outsider"],
    ["a bot", { is_bot: true }, "outsider"],
    ["one whose account was closed", { deleted: true }, "outsider"],
    ["another person than the one asked of", { id: "U0ELSE" }, "unconfirmed"],
    ["one Slack does not tell of", new Error("ratelimited"), "unconfirmed"],
  ])("%s is not, and no link is read", async (_who, user, kind) => {
    const { person, asked } = await confirm({ user });
    expect(person.kind as string).toBe(kind);
    expect(asked).toEqual([]);
  });

  test.each([
    [{ status: "unlinked" }, "unlinked"],
    [{ ...linked, status: "stale" }, "stale"],
    [{ ...linked, status: "revoked" }, "unconfirmed"],
    [{ ...linked, status: "disabled" }, "unconfirmed"],
    [{ ...linked, workspaceId: randomUUID() }, "outsider"],
    [{ ...linked, status: "stale", workspaceId: randomUUID() }, "outsider"],
  ] as [LinkedSubject, string][])(
    "a link that reads %p is %s",
    async (link, kind) => {
      expect((await confirm({ link })).person.kind as string).toBe(kind);
    },
  );

  test("acts as the console's own caller, with the rights of their role", () => {
    expect(
      consoleCallerOf(
        { kind: "confirmed", userId: USER, role: "member" },
        WORKSPACE,
        "request-1",
      ),
    ).toMatchObject({
      ownerId: WORKSPACE,
      requestId: "request-1",
      subject: {
        actor_user_id: USER,
        principal: {
          kind: "user",
          id: USER,
          workspace_id: WORKSPACE,
          role: "member",
          scopes: [...scopesForRole("member")],
        },
        surface: { kind: "web" },
      },
    });
  });
});
