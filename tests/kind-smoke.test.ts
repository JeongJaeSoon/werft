import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// deploy/kind's scripts with a fake up.sh, kind and kubectl: how a run that
// fails ends, without a cluster.

const kindDir = join(import.meta.dir, "..", "deploy/kind");
let dir = "";

function fake(path: string, body: string) {
  writeFileSync(join(dir, path), `#!/usr/bin/env bash\n${body}\n`, {
    mode: 0o755,
  });
}

function run(script: string) {
  const result = Bun.spawnSync(["bash", join(dir, "deploy/kind", script)], {
    env: {
      PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
      HOME: dir,
      STATE_DIR: join(dir, "state"),
    },
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kind-smoke-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "deploy/kind"), { recursive: true });
  for (const name of ["smoke.sh", "netpol.sh", "lib.sh"]) {
    copyFileSync(join(kindDir, name), join(dir, "deploy/kind", name));
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("smoke.sh keeps the failed step's exit code through long, failing diagnostics", () => {
  // The cluster exists: no failed-install step and no teardown.
  fake("bin/kind", "echo werft-smoke");
  // up.sh's helm must never be this machine's.
  fake("bin/helm", "exit 99");
  fake("deploy/kind/up.sh", 'mkdir -p "$STATE_DIR"; : >"$KUBECONFIG"; exit 7');
  fake("bin/kubectl", 'seq 1 20000; echo "end of: $*"; exit 141');

  const { code, err } = run("smoke.sh");

  expect(err).toContain("state after the failure (step install, exit 7)");
  expect(err).toContain(
    "end of: -n werft logs deploy/werft-egress-proxy --tail=150 --all-containers",
  );
  expect(code).toBe(7);
});

test("netpol.sh finds the proxy beside the headless Service of the same label", () => {
  fake("bin/kind", ":");
  fake("deploy/kind/up.sh", ":");
  // Two Services answer the label, the second after a reader of one line left.
  fake(
    "bin/kubectl",
    `case "$*" in
  *"get svc -l "*) echo service/werft-egress-proxy; sleep 0.2; echo service/werft-proxy-pods ;;
  *"delete pod netpol-worker --ignore"*) exit 7 ;;
  *) echo 10.0.0.1 ;;
esac`,
  );

  // 7: it resolved every address and reached the first probe Pod.
  expect(run("netpol.sh").code).toBe(7);
});
