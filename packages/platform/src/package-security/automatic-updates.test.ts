import { expect, test } from "bun:test";
import { createAuthorizationPolicy } from "../access-control/policy.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";
import { createPackageUpdates } from "./automatic-updates.ts";
import type { RepositoryUpdateRow } from "./ports/package-security-store.ts";

const ADMIN = crypto.randomUUID();
const ROUTINE = {
  workspaceId: crypto.randomUUID(),
  createdByUserId: ADMIN,
  updatesRepositoryId: "app",
};
const ROW: RepositoryUpdateRow = {
  repositoryId: "app",
  name: "acme/app",
  packages: [
    {
      registry: "npm",
      name: "lib",
      version: "2.3.0",
      severity: "high",
      fixed: "2.3.2",
      advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
    },
  ],
  lastAgentId: null,
  session: null,
  automatic: null,
};

function harness(rows: RepositoryUpdateRow[], underWay = false) {
  const viewers: SessionViewer[] = [];
  return {
    viewers,
    updates: createPackageUpdates({
      authorization: createAuthorizationPolicy({
        identity: {
          reread: async (s) => ({ status: "ok", principal: s.principal }),
        },
      }),
      store: {
        updateUnderWay: async () => underWay,
        updates: async ({ viewer }) => {
          viewers.push(viewer);
          return rows;
        },
      },
    }),
  };
}

test("tells what to update as whoever made the routine sees it", async () => {
  const { updates, viewers } = harness([ROW]);
  const told = await updates(ROUTINE);
  expect(told).toContain("acme/app");
  expect(told).toContain("2.3.2");
  expect(viewers).toMatchObject([{ userId: ADMIN }]);
});

test("has nothing to do without packages, with an update under way, or once the maker is gone", async () => {
  expect(await harness([]).updates(ROUTINE)).toBeNull();
  expect(await harness([{ ...ROW, packages: [] }]).updates(ROUTINE)).toBeNull();
  expect(await harness([ROW], true).updates(ROUTINE)).toBeNull();
  expect(
    await harness([ROW]).updates({ ...ROUTINE, createdByUserId: null }),
  ).toBeNull();
});
