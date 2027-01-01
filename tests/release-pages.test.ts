import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".github/scripts/release-pages.sh");

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "release-pages-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/**
 * The script over a gh that answers the dispatch with `id` and each read of
 * the run with the next of `states`; "" is a read that fails.
 */
function release(id: string, states: string[]) {
  states.forEach((state, at) => {
    writeFileSync(join(dir, `state-${at + 1}`), state);
  });
  writeFileSync(
    join(dir, "gh"),
    `#!/usr/bin/env bash
echo "$*" >>"${dir}/calls"
case "$*" in
  *"/dispatches "*) echo "${id}" ;;
  *)
    state="${dir}/state-$(grep -c "/runs/" "${dir}/calls")"
    [ -s "$state" ] || exit 1
    cat "$state" ;;
esac
`,
    { mode: 0o755 },
  );
  const result = Bun.spawnSync(["bash", script, "v9.8.7"], {
    env: {
      PATH: `${dir}:${Bun.env.PATH}`,
      GH_REPO: "owner/repo",
      PAGES_POLL_SECONDS: "0",
    },
    timeout: 10_000,
  });
  const calls = join(dir, "calls");
  return {
    code: result.exitCode,
    err: result.stderr.toString(),
    calls: existsSync(calls)
      ? readFileSync(calls, "utf8").trim().split("\n")
      : [],
  };
}

describe("release-pages.sh", () => {
  test("starts pages.yml at the tag and passes once that run has", () => {
    const { code, calls } = release("42", [
      "queued null",
      "in_progress null",
      "completed success",
    ]);
    expect(code).toBe(0);
    expect(calls).toHaveLength(4);
    expect(calls[0]).toContain(
      "-X POST repos/owner/repo/actions/workflows/pages.yml/dispatches -f ref=v9.8.7",
    );
    for (const call of calls.slice(1)) {
      expect(call).toContain("repos/owner/repo/actions/runs/42");
    }
  });

  test.each(["failure", "cancelled", "timed_out", "skipped"])(
    "a run that concluded %s fails the release's job and names the run",
    (conclusion) => {
      const { code, err } = release("42", [`completed ${conclusion}`]);
      expect(code).toBe(1);
      expect(err).toContain("::error::the docs site of v9.8.7 was not");
      expect(err).toContain(`actions/runs/42 concluded ${conclusion}`);
    },
  );

  test("one failed read of the run is asked again", () => {
    expect(release("42", ["", "completed success"]).code).toBe(0);
  });

  test("a dispatch that names no run fails and waits for nothing", () => {
    const { code, err, calls } = release("", []);
    expect(code).toBe(1);
    expect(err).toContain("names no run");
    expect(calls).toHaveLength(1);
  });
});
