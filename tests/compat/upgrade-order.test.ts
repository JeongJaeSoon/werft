import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { orderBroken, upgradeOrder } from "./upgrade-order.ts";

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
});
