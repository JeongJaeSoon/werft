import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { IdentityStore, LoginMethodStore } from "@werft-ai/platform";
import { readPersonalNotices } from "./personal-notices.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

const read = async (
  changes: LoginMethodStore["changes"],
  newAdminsToldTo: IdentityStore["newAdminsToldTo"] = async () => [],
) => {
  const warned: string[] = [];
  const { login_methods_changed: changed, owners_added: added } =
    await readPersonalNotices(
      {
        identity: {
          primaryOwnerNamedAt: async () => null,
          teamManagersMadeAt: async () => null,
          keysRevokedByAdmin: async () => [],
          primaryOwnerGivenBy: async () => null,
          noticesEndedByOthers: async () => null,
          newAdminsToldTo,
        },
        loginMethods: { changes },
        logger: { warn: (message) => warned.push(message) },
      },
      { workspaceId: randomUUID(), userId: randomUUID() },
      { primaryOwner: false, teams: false },
    );
  return { changed, warned, ...(added && { added }) };
};

test("changes to the ways to sign in are read 14 days back, and left out when there are none", async () => {
  let since: Date | undefined;
  const at = new Date();
  const some = await read(async (_workspace, _user, from) => {
    since = from;
    return [{ at, change: "unlinked", method: null }];
  });
  expect(some.changed).toEqual([
    { at: at.toISOString(), change: "unlinked", method: null },
  ]);
  const back = Date.now() - (since?.getTime() ?? 0);
  expect(Math.round(back / DAY_MS)).toBe(14);
  expect(await read(async () => [])).toEqual({
    changed: undefined,
    warned: [],
  });
});

test("admins added are read 14 days back, and left out when they cannot be read", async () => {
  let since: Date | undefined;
  const at = new Date();
  const facts = { owner_name: "Kim", by_name: "Park", via: "invite" } as const;
  const some = await read(
    async () => [],
    async (_workspace, _user, from) => {
      since = from;
      return [{ ...facts, at }];
    },
  );
  expect(some.added).toEqual([{ ...facts, at: at.toISOString() }]);
  const back = Date.now() - (since?.getTime() ?? 0);
  expect(Math.round(back / DAY_MS)).toBe(14);
  expect(
    await read(
      async () => [],
      async () => {
        throw new Error("receipts unreadable");
      },
    ),
  ).toEqual({ changed: undefined, warned: ["New admin notice not read"] });
});

test("changes that cannot be read are logged and left out", async () => {
  expect(
    await read(async () => {
      throw new Error("receipts unreadable");
    }),
  ).toEqual({ changed: undefined, warned: ["Login method notice not read"] });
});
