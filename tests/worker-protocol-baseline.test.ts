import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as contracts from "@werft-ai/contracts";
import * as z from "zod";
import {
  describeProtocol,
  type Protocol,
} from "../scripts/lib/worker-protocol-compat.ts";
import {
  BASELINE_FILE,
  changesProtocol,
  checkBaseline,
} from "../scripts/worker-protocol-baseline.ts";

describe("worker-protocol-baseline.ts --check", () => {
  const released: Protocol = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
  const stale: Protocol = { ...released, release: "v0.0.0" };

  type Routes = typeof contracts.WORKER_PROTOCOL_ROUTES;
  const describeWith = (routes: Routes, commit: string) =>
    describeProtocol(
      { ...contracts, WORKER_PROTOCOL_ROUTES: routes } as never,
      z as never,
      { release: null, commit },
    );
  /** A pull request whose head has `routes`, on a base with today's. */
  const pullRequest = (routes: Routes) => () =>
    changesProtocol("base", async (revision) =>
      revision === "base"
        ? describeWith(contracts.WORKER_PROTOCOL_ROUTES, "a")
        : describeWith(routes, "b"),
    );

  const check = (committed: Protocol, changes?: () => Promise<boolean>) =>
    checkBaseline(committed, released, "v1.2.3", changes);

  test("a stale baseline fails on main, where there is no base", async () => {
    expect(await check(stale)).toBe(1);
  });

  test("a stale baseline only notes itself on a pull request that changes other contracts", async () => {
    expect(
      await check(stale, pullRequest(contracts.WORKER_PROTOCOL_ROUTES)),
    ).toBe(0);
  });

  test("a stale baseline fails a pull request that changes a worker protocol field", async () => {
    const [path, route] = Object.entries(contracts.WORKER_PROTOCOL_ROUTES)[0]!;
    const routes = {
      ...contracts.WORKER_PROTOCOL_ROUTES,
      [path]: {
        ...route,
        request: z.intersection(route.request, z.object({ added: z.string() })),
      },
    } as Routes;
    expect(await check(stale, pullRequest(routes))).toBe(1);
  });

  test.each(["base", "HEAD"])(
    "a stale baseline fails when the protocol of %s cannot be read",
    async (broken) => {
      const changes = () =>
        changesProtocol("base", async (revision) => {
          if (revision === broken) throw new Error("unreadable");
          return released;
        });
      expect(await check(stale, changes)).toBe(1);
    },
  );

  test("a current baseline passes without reading the pull request", async () => {
    const changes = async (): Promise<boolean> => {
      throw new Error("not to be read");
    };
    expect(await check(released)).toBe(0);
    expect(await check(released, changes)).toBe(0);
  });

  test("the workflow names a base on a pull request and none on main", () => {
    const workflow = readFileSync(
      join(import.meta.dir, "../.github/workflows/worker-baseline.yml"),
      "utf8",
    );
    expect(workflow).toContain("fetch-depth: 2");
    expect(workflow).toContain(
      "SINCE: ${{ github.event_name == 'pull_request' && 'HEAD^1' || '' }}",
    );
    expect(workflow).toContain('--check ${SINCE:+--changed-since "$SINCE"}');
  });
});
