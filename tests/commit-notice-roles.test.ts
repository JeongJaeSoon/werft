import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { typescriptFiles } from "./typescript-files.ts";

/**
 * A NOTIFY inside a transaction makes its commit wait for a lock the whole
 * server shares. The roles that serve the product (api, scheduler, slack,
 * reconciler) therefore hold only databases that send their notices after
 * commit (packages/db/src/commit-notices.ts). A database opened any other
 * way tells inside its transactions, which is fine for a command an operator
 * runs once and for a reader: each of those is named here with why. A new
 * one fails this test until it is wrapped or named.
 */

const ROOT = join(import.meta.dir, "..");
const SCANNED = ["apps/control-host/src", "packages/db/src"];

// What opens a database that tells inside its transactions.
const OPENERS = new Set([
  "drizzle",
  "openJobDatabase",
  "withJobDatabase",
  "openJobConnections",
]);
// A database handed straight to one of these sends after commit.
const WRAPPERS = new Set(["sendNoticesAfterCommit", "sendNoticesAs"]);

/**
 * Where each product role opens its database, and what gives it one. The
 * api's comes from api/databases.ts, which wraps every pool it opens.
 */
const ROLES: Record<string, string> = {
  "apps/control-host/src/api/assembly/databases.ts": "apiDatabases",
  "apps/control-host/src/reconciler/main.ts": "withRoleDatabase",
  "apps/control-host/src/scheduler/main.ts": "withRoleDatabase",
  "apps/control-host/src/slack/role.ts": "sendNoticesAfterCommit",
};

/** The files that open a database that tells inside, how often, and why. */
const TELLS_INSIDE: Record<string, [opens: number, why: string]> = {
  "apps/control-host/src/api/address-reports.ts": [
    1,
    "a role's own address rows, on a pool of its own; tells nothing",
  ],
  "apps/control-host/src/cli/checkpoint-gc.ts": [1, "one-shot job"],
  "apps/control-host/src/cli/database-command.ts": [
    1,
    "the shared entry of the operator commands that open a database",
  ],
  "apps/control-host/src/cli/demo-accounts.ts": [1, "operator command"],
  "apps/control-host/src/cli/demo-data.ts": [1, "operator command"],
  "apps/control-host/src/cli/forget-lost-checkpoints.ts": [
    1,
    "operator command",
  ],
  "apps/control-host/src/cli/one-shot-job.ts": [
    1,
    "openJobConnections itself: a one-shot job's database",
  ],
  "apps/control-host/src/cli/session-archive.ts": [1, "one-shot job"],
  "apps/control-host/src/cli/session-purge.ts": [2, "one-shot job"],
  "apps/control-host/src/cli/test-support/failed-query.ts": [
    1,
    "a test fixture: an in-memory database that fails one query",
  ],
  "apps/control-host/src/cli/upgrade-check.ts": [5, "operator command"],
  "apps/control-host/src/job-database.ts": [
    3,
    "openJobDatabase itself, withJobDatabase over it, and withRoleDatabase, which wraps what it opens",
  ],
  "apps/control-host/src/metrics/server.ts": [1, "a reader: writes nothing"],
  "apps/control-host/src/scheduler/migrate-workspace.ts": [
    1,
    "operator command",
  ],
  "apps/control-host/src/slack/test-support/agent-stage.ts": [
    1,
    "a test fixture: an in-memory database for one agent's Slack",
  ],
  "apps/control-host/src/slack/test-support/outbox-stack.ts": [
    1,
    "a test fixture: an in-memory database for each outbox test",
  ],
  "apps/control-host/src/slack/test-support/slack-thread-work.ts": [
    1,
    "a test fixture: an in-memory database for each Slack thread test",
  ],
  "apps/control-host/src/wiring/installation-config-carry.ts": [
    1,
    "operator command",
  ],
  "apps/control-host/src/wiring/monitoring.ts": [
    1,
    "a reader of the figures sent to a monitoring tool, on a read-only pool of its own",
  ],
  "apps/control-host/src/wiring/role-telemetry.ts": [
    1,
    "a role's own sender token, on a pool open for that one statement; tells nothing",
  ],
  "packages/db/src/migrate.ts": [
    1,
    "one-shot job: notes a new database, tells nothing",
  ],
};

const calleeName = (call: ts.CallExpression) =>
  ts.isIdentifier(call.expression) ? call.expression.text : undefined;

/** The names `source` calls, and how many of its opens no wrapper takes. */
function read(source: ts.SourceFile): { calls: Set<string>; opens: number } {
  const calls = new Set<string>();
  let opens = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (name !== undefined) calls.add(name);
      const parent = node.parent;
      const wrapped =
        ts.isCallExpression(parent) &&
        WRAPPERS.has(calleeName(parent) ?? "") &&
        parent.arguments[0] === node;
      if (name !== undefined && OPENERS.has(name) && !wrapped) opens += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { calls, opens };
}

async function scan() {
  const found = new Map<string, ReturnType<typeof read>>();
  for (const directory of SCANNED) {
    const files = await typescriptFiles(
      join(ROOT, directory),
      (name) => !/\.(test|e2e|conformance)\.tsx?$/.test(name),
    );
    for (const file of files) {
      const path = relative(ROOT, file);
      // Fixtures open what a test asks for.
      if (/^(packages\/db|apps\/control-host)\/src\/testing\//.test(path))
        continue;
      found.set(
        path,
        read(
          ts.createSourceFile(
            path,
            readFileSync(file, "utf8"),
            ts.ScriptTarget.Latest,
            true,
          ),
        ),
      );
    }
  }
  return found;
}

describe("the product roles send their notices after commit", () => {
  test("only the named commands and readers open a database that tells inside its transactions", async () => {
    const opens: Record<string, number> = {};
    for (const [path, { opens: count }] of await scan()) {
      if (count > 0) opens[path] = count;
    }
    expect(opens).toEqual(
      Object.fromEntries(
        Object.entries(TELLS_INSIDE).map(([path, [count]]) => [path, count]),
      ),
    );
  });

  test("each product role gets its database from what sends after commit, and opens no other", async () => {
    const found = await scan();
    const given: Record<string, boolean> = {};
    for (const [path, giver] of Object.entries(ROLES)) {
      given[path] =
        found.get(path)?.calls.has(giver) === true && !(path in TELLS_INSIDE);
    }
    expect(given).toEqual({
      "apps/control-host/src/api/assembly/databases.ts": true,
      "apps/control-host/src/reconciler/main.ts": true,
      "apps/control-host/src/scheduler/main.ts": true,
      "apps/control-host/src/slack/role.ts": true,
    });
  });
});
