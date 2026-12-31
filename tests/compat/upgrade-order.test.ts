import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  firstUpgrade,
  orderBroken,
  ownerWriteAnswer,
  stopsFirst,
  upgradeOrder,
} from "./upgrade-order.ts";

const section = (body: string, older = "") =>
  `# 변경 기록\n\n## 쓰는 방식\n\n순서는 web, migrate이다.\n\n## v0.7.0\n\n${body}\n\n## v0.6.15\n\n${older}\n`;

describe("upgradeOrder", () => {
  test("reads the newest release's sentence, an item's parenthesis and all", () => {
    expect(
      upgradeOrder(
        section(
          "- **순서는 migrate, control-host(api)와 scheduler·reconciler·slack(같은 판으로), egress proxy, conversation runtime과 worker 이미지, web이다.**",
        ),
      ),
    ).toEqual(["migrate", "control-host", "egress-proxy", "worker", "web"]);
  });

  test("an older release's sentence is not the newest's order", () => {
    expect(
      upgradeOrder(
        section("- 바뀐 것 없음.", "- 순서는 egress proxy, api이다."),
      ),
    ).toBeUndefined();
  });

  test("the proxy first reads as the proxy first", () => {
    expect(
      upgradeOrder(section("- 순서는 migrate, egress proxy, api, worker이다.")),
    ).toEqual(["migrate", "egress-proxy", "control-host", "worker"]);
  });

  test("this checkout's CHANGELOG.md has an order or none, never a throw", () => {
    const order = upgradeOrder(
      readFileSync(join(import.meta.dir, "../../CHANGELOG.md"), "utf8"),
    );
    expect(order === undefined || order.length > 0).toBe(true);
  });
});

describe("orderBroken", () => {
  const order = [
    "migrate",
    "control-host",
    "egress-proxy",
    "worker",
    "web",
  ] as const;

  test("a run that brought up the parts it replaced in the order passes", () => {
    expect(
      orderBroken(order, ["migrate", "control-host", "egress-proxy"]),
    ).toBeUndefined();
  });

  test("a run that brought up the proxy before the control-host fails, naming both orders", () => {
    expect(
      orderBroken(order, ["migrate", "egress-proxy", "control-host"]),
    ).toBe(
      "the run brought up migrate, egress-proxy, control-host; CHANGELOG.md's order is migrate, control-host, egress-proxy",
    );
  });

  test("no order holds a run to none", () => {
    expect(orderBroken(undefined, ["egress-proxy", "migrate"])).toBeUndefined();
  });

  // Comparing only what ran would pass a run that skipped one of the two.
  test("a run that never brought up the control-host fails, naming it", () => {
    expect(orderBroken(order, ["migrate", "egress-proxy"])).toBe(
      "the run never brought up control-host, which CHANGELOG.md's order names",
    );
  });

  test("a run that brought up nothing fails, naming both", () => {
    expect(orderBroken(order, [])).toBe(
      "the run never brought up control-host, egress-proxy, which CHANGELOG.md's order names",
    );
  });
});

describe("stopsFirst", () => {
  const MIGRATIONS = join(import.meta.dir, "../../packages/db/migrations");
  const MARKED = "20261228185001_workspace_owner_team_manager.sql";
  const release = (names: readonly string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "stops-first-"));
    for (const name of names) writeFileSync(join(dir, name), "SELECT 1;\n");
    return dir;
  };

  test("a release without the marked migration stops its servers before it", () => {
    const old = release(["20261226193415_baseline.sql"]);
    try {
      expect(stopsFirst(old, MIGRATIONS)).toContain(MARKED);
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });

  test("a release that has it is tested on the new schema again, with nothing taken back", () => {
    const old = release([MARKED]);
    try {
      expect(stopsFirst(old, MIGRATIONS)).not.toContain(MARKED);
      expect(stopsFirst(MIGRATIONS, MIGRATIONS)).toEqual([]);
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });

  test("a new migration that does not say so stops nothing", () => {
    const old = release([]);
    const now = release(["20270101000000_other.sql"]);
    try {
      expect(stopsFirst(old, now)).toEqual([]);
    } finally {
      rmSync(old, { recursive: true, force: true });
      rmSync(now, { recursive: true, force: true });
    }
  });
});

describe("ownerWriteAnswer", () => {
  const answer = (names: readonly string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "owner-write-"));
    for (const name of names) writeFileSync(join(dir, name), "SELECT 1;\n");
    try {
      return ownerWriteAnswer(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("numbered migrations without 0417 are from before the merge", () => {
    expect(answer(["0416_a.sql"])).toBe(403);
  });

  test("0417, or the baseline that took it in, is after it", () => {
    expect(answer(["0416_a.sql", "0417_merge_owner_into_admin.sql"])).toBe(200);
    expect(answer(["20261226193415_baseline.sql"])).toBe(200);
    expect(
      ownerWriteAnswer(join(import.meta.dir, "../../packages/db/migrations")),
    ).toBe(200);
  });

  test("anything else is not guessed at", () => {
    for (const names of [[], ["20270101000000_other.sql"]]) {
      expect(() => answer(names)).toThrow("cannot tell");
    }
  });
});

describe("firstUpgrade", () => {
  test("an order naming both brings up the one it names first", () => {
    expect(
      firstUpgrade(["migrate", "control-host", "egress-proxy"]).first,
    ).toBe("control-host");
    expect(
      firstUpgrade(["migrate", "egress-proxy", "control-host"]).first,
    ).toBe("egress-proxy");
  });

  test("an order naming only one brings up the proxy first and says so", () => {
    expect(firstUpgrade(["migrate", "control-host", "worker"])).toEqual({
      first: "egress-proxy",
      why: "CHANGELOG.md's order names only control-host, so the proxy first",
    });
  });

  test("no order brings up the proxy first and says so", () => {
    expect(firstUpgrade(undefined)).toEqual({
      first: "egress-proxy",
      why: "none told, so the proxy first",
    });
  });

  // run.sh reads `first` under set -euo pipefail: a CHANGELOG with no
  // sentence must still print a part and exit 0, or run.sh dies unexplained.
  test("`first` on a CHANGELOG.md with no order prints the proxy and exits 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "upgrade-order-"));
    try {
      const changelog = join(dir, "CHANGELOG.md");
      writeFileSync(changelog, section("- 바뀐 것 없음."));
      const run = Bun.spawnSync([
        "bun",
        join(import.meta.dir, "upgrade-order.ts"),
        "first",
        changelog,
      ]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe("egress-proxy\n");
      expect(run.stderr.toString()).toContain(
        "== upgrade order: none told, so the proxy first",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("run.sh branches on what `first` prints", () => {
    const script = readFileSync(join(import.meta.dir, "run.sh"), "utf8");
    expect(script).toContain(
      'first="$(bun tests/compat/upgrade-order.ts first CHANGELOG.md)"',
    );
    expect(script).toMatch(
      /control-host\) upgrade_control_host; upgrade_proxy ;;\n\s+egress-proxy\) upgrade_proxy; upgrade_control_host ;;/,
    );
  });
});
