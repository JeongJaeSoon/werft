import { afterAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const source = await Bun.file(
  join(root, "scripts/verify/slack-event.ts"),
).text();

// A copy run as a file resolves its relative imports from its own folder, as
// the copy in the API container's /app does.
const copyDir = mkdtempSync(join(tmpdir(), "verify-slack-event-"));
const copy = join(copyDir, "verify-slack-event.ts");
writeFileSync(copy, source);
symlinkSync(join(root, "apps"), join(copyDir, "apps"));
symlinkSync(join(root, "node_modules"), join(copyDir, "node_modules"));
afterAll(() => rmSync(copyDir, { recursive: true, force: true }));

// No database answers on port 1: a run that read its arguments gets as far as
// connecting and fails there.
async function run(head: string[], cwd: string, agentId: string) {
  const child = Bun.spawn(
    [process.execPath, ...head, agentId, "mention", "C0VERIFY", "1"],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? "",
        DATABASE_URL: "postgres://verify@127.0.0.1:1/none",
        PLATFORM_SECRET_KEY: randomBytes(32).toString("hex"),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stderr, code] = await Promise.all([
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stderr };
}

describe("verify slack-event.ts arguments", () => {
  test("run as `bun -e` source, the first argument is the agent", async () => {
    const result = await run(["-e", source], root, randomUUID());
    expect(result.stderr).not.toContain("agent UUID required");
    expect(result.stderr).toContain("ECONNREFUSED");
  });

  test("run as a file, the first argument after the file is the agent", async () => {
    const result = await run([copy], copyDir, randomUUID());
    expect(result.stderr).not.toContain("agent UUID required");
    expect(result.stderr).toContain("ECONNREFUSED");
  });

  test("an agent that is not a UUID is refused before the database", async () => {
    const result = await run([copy], copyDir, "not-an-agent");
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("agent UUID required");
    expect(result.stderr).not.toContain("ECONNREFUSED");
  });
});
