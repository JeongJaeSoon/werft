import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeControlApi } from "@werft-ai/testkit/fakes/control-api";
import { deleteMadeAgents, e2eStack } from "./e2e/client.ts";

/** A tool that makes an agent deletes it, so no stack keeps it after the run. */
const root = join(import.meta.dir, "..");
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fakeApi(options?: Parameters<typeof createFakeControlApi>[0]) {
  const api = createFakeControlApi(options);
  cleanups.push(api.stop);
  return api;
}

const deletes = (requests: string[]) =>
  requests.filter((request) => request.startsWith("DELETE "));

/** A stack setup of the suites against `url`, in this process. */
async function setUpStack(url: string) {
  const env = {
    E2E_API_URL: url,
    E2E_API_KEY: crypto.randomUUID(),
    E2E_OWNER_SECRET: crypto.randomUUID(),
  };
  for (const [name, value] of Object.entries(env)) {
    const before = process.env[name];
    cleanups.push(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
    process.env[name] = value;
  }
  await e2eStack({ needsMessages: false, connectionId: "fake" });
}

test("the agents a stack setup makes are deleted once, and one it found stays", async () => {
  const api = fakeApi();
  // Left without a release by an earlier run: this setup releases it.
  const found = crypto.randomUUID();
  api.agents.set(found, { slug: "e2e-fake-norepo" });

  await setUpStack(api.url);
  expect(api.agents.size).toBe(2);
  await deleteMadeAgents();
  await deleteMadeAgents();

  expect([...api.agents.keys()]).toEqual([found]);
  expect(deletes(api.requests)).toHaveLength(1);
});

test("a delete the API refuses fails the cleanup", async () => {
  const api = fakeApi({ deleteStatus: 500 });
  await setUpStack(api.url);

  await expect(deleteMadeAgents()).rejects.toThrow("answered 500");
});

/**
 * Runs a tool as a command, with `sysctl` and `docker` answered by stubs, and
 * returns its exit code.
 */
async function runTool(
  argv: (dir: string) => string[],
  env: (dir: string) => Record<string, string>,
) {
  const dir = mkdtempSync(join(tmpdir(), "agent-cleanup-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const stubs = {
    sysctl: 'case "$2" in hw.ncpu) echo 8 ;; *) echo "{ 0 0 0 }" ;; esac',
    docker: "exit 0",
  };
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  const child = Bun.spawn([process.execPath, ...argv(dir)], {
    cwd: root,
    env: { PATH: `${dir}:${process.env.PATH}`, ...env(dir) },
    stdout: "ignore",
    stderr: "ignore",
  });
  return child.exited;
}

describe("a tool whose run fails after it made an agent still deletes it", () => {
  test("stop-resume.mjs", async () => {
    const api = fakeApi({ releaseStatus: 500 });
    const id = crypto.randomUUID();

    const exit = await runTool(
      (dir) => {
        const run = join(dir, id);
        mkdirSync(join(run, "keys"), { recursive: true });
        writeFileSync(
          join(run, "state.env"),
          `COMPOSE_PROJECT_NAME=verify-ap-${id}\nEXECUTION_INSTALLATION_ID=verify-ap-${id}\nVERIFY_API=${api.url}\n`,
        );
        writeFileSync(join(run, "keys", "owner"), crypto.randomUUID());
        writeFileSync(join(run, "cookie.owner"), "owner");
        return ["scripts/verify/stop-resume.mjs", id, "a"];
      },
      (dir) => ({ VERIFY_AP_ROOT: dir }),
    );

    expect(exit).not.toBe(0);
    expect(deletes(api.requests)).toHaveLength(1);
    expect(api.agents.size).toBe(0);
  }, 30_000);

  test("seat-load", async () => {
    const scenario = "scripts/seat-load/scenarios/d-s4.json";
    const { slots } = JSON.parse(readFileSync(join(root, scenario), "utf8"));
    const api = fakeApi({ releaseStatus: 500, slots });

    const exit = await runTool(
      (dir) => [
        "scripts/seat-load/main.ts",
        "--scenario",
        scenario,
        "--out",
        join(dir, "result.json"),
      ],
      () => ({
        E2E_API_URL: api.url,
        E2E_COMPOSE_PROJECT: "e2e-cleanup",
        E2E_OWNER_SECRET: crypto.randomUUID(),
      }),
    );

    expect(exit).not.toBe(0);
    expect(deletes(api.requests)).toHaveLength(1);
    expect(api.agents.size).toBe(0);
  }, 30_000);
});

describe("every tool that makes an agent cleans up", () => {
  const sources = [
    ...new Bun.Glob("{tests,scripts}/**/*.{ts,mjs}").scanSync(root),
  ]
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => [file, readFileSync(join(root, file), "utf8")] as const);

  test("a suite that makes one deletes it in an afterAll", () => {
    const suites = sources.filter(
      ([file, text]) =>
        /\.(e2e|conformance)\.ts$/.test(file) &&
        /\b(e2eStack|pushAgent|deleteAtEnd)\(/.test(text),
    );
    expect(suites.length).toBeGreaterThan(10);
    expect(
      suites
        .filter(([, text]) => !text.includes("afterAll(deleteMadeAgents)"))
        .map(([file]) => file),
    ).toEqual([]);
  });

  test("a file that posts an agent records it for deletion", () => {
    const makers = sources.filter(([, text]) =>
      /["']\/v1\/agents["'],/.test(text),
    );
    expect(makers.map(([file]) => file)).toContain("scripts/seat-load/main.ts");
    expect(
      makers
        .filter(
          ([, text]) =>
            !/deleteAtEnd\(|v1\/agents\/\$\{agentId\}`, \{ method: "DELETE"/.test(
              text,
            ),
        )
        .map(([file]) => file),
    ).toEqual([]);
  });
});
