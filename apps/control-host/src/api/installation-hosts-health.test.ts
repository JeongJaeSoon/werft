import { describe, expect, test } from "bun:test";
import {
  createInstallationHostsHealth,
  INSTALLATION_HOSTS_FIX,
} from "./installation-hosts-health.ts";

function watched() {
  let at = Date.parse("2026-11-30T00:00:00.000Z");
  const told: unknown[][] = [];
  const health = createInstallationHostsHealth({
    stuck: (cause, forMs) => told.push(["stuck", cause, forMs]),
    recovered: (forMs) => told.push(["recovered", forMs]),
    now: () => at,
    stuckAfterMs: 20_000,
  });
  return {
    health,
    told,
    pass: (ms: number) => {
      at += ms;
    },
  };
}

describe("the installation's hosts, watched", () => {
  test("a restart's window is not stuck: told again within it, nothing is said", () => {
    const { health, told, pass } = watched();
    health.listed(null);
    pass(1_600);
    health.tick();
    expect(health.isStuck()).toBe(false);
    health.listed(["api"]);
    expect(told).toEqual([]);
    expect(health.state()).toEqual({ state: "known" });
  });

  test("untold past the window is said once, with the latest cause, and its end once", () => {
    const { health, told, pass } = watched();
    health.noted("component_unresolved");
    health.listed(null);
    health.noted("egress_proxy_silent");
    pass(19_999);
    health.tick();
    expect(told).toEqual([]);
    pass(1);
    health.tick();
    health.listed(null);
    pass(5_000);
    health.tick();
    expect(told).toEqual([["stuck", "egress_proxy_silent", 20_000]]);
    expect(health.isStuck()).toBe(true);
    expect(health.state()).toEqual({
      state: "pending",
      reason_code: "installation_hosts_pending",
      cause: "egress_proxy_silent",
      since: "2026-11-30T00:00:00.000Z",
    });
    health.listed(["api"]);
    expect(told.at(-1)).toEqual(["recovered", 25_000]);
    expect(health.state()).toEqual({ state: "known" });
    // A later stretch is timed, and told, afresh, its cause unknown.
    health.listed(null);
    pass(20_000);
    health.tick();
    expect(told.at(-1)).toEqual(["stuck", null, 20_000]);
  });

  test("a cause seen while the list is told is not carried into the next stretch", () => {
    const { health, told, pass } = watched();
    health.noted("too_many_hosts");
    health.listed(["api"]);
    health.listed(null);
    pass(20_000);
    health.tick();
    expect(told).toEqual([["stuck", null, 20_000]]);
  });

  test("a cause that cleared gives way to one that stays, and one told again is the latest", () => {
    const { health, told, pass } = watched();
    health.listed(null);
    health.noted("egress_proxy_silent");
    health.noted("database_function_refused");
    // The database answers again; the proxy still does not.
    health.cleared("database_function_refused");
    pass(20_000);
    health.tick();
    expect(told).toEqual([["stuck", "egress_proxy_silent", 20_000]]);
    expect(health.state()).toMatchObject({ cause: "egress_proxy_silent" });
    health.noted("database_function_refused");
    health.noted("egress_proxy_silent");
    expect(health.state()).toMatchObject({ cause: "egress_proxy_silent" });
    health.cleared("egress_proxy_silent");
    expect(health.state()).toMatchObject({
      cause: "database_function_refused",
    });
    health.cleared("database_function_refused");
    expect(health.state()).toMatchObject({ state: "pending", cause: null });
  });

  test("every cause has a fix that names no value of the deployment", () => {
    for (const fix of Object.values(INSTALLATION_HOSTS_FIX)) {
      expect(fix).not.toMatch(/:\/\/|password|secret|token/i);
    }
  });
});
