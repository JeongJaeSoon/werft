// An import cycle shows only in the process that enters it first: a test run
// that already loaded the modules in another order passes over it. So each
// program the migrate service runs is loaded alone in a fresh process.
import { expect, test } from "bun:test";

const ROOT = new URL("../../../../", import.meta.url).pathname;

test.each([
  "packages/db/src/migrate.ts",
  "packages/db/src/app-role.ts",
  "packages/db/src/sessions/audit-export-key.ts",
  "apps/control-host/src/wiring/installation-config-carry.ts",
  "apps/control-host/src/cli/settings.ts",
])(
  "%s loads on its own",
  async (entry) => {
    const child = Bun.spawn(
      [process.execPath, "-e", `await import("${ROOT}${entry}")`],
      { stdout: "ignore", stderr: "pipe" },
    );
    const errors = await new Response(child.stderr).text();
    expect({ errors, code: await child.exited }).toEqual({
      errors: "",
      code: 0,
    });
  },
  60_000,
);
