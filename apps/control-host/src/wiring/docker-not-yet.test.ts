import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { installedIsolation } from "@werft-ai/platform";

const removeIt =
  "This version can now start sessions with Docker: delete packages/contracts/src/agents/docker-not-yet.ts with every text that uses it, the same sentence in the docs, and this test.";

test("no setting makes this version start a session with Docker, as the console says", () => {
  // Any name read from it is set, a new one too.
  const everythingSet = new Proxy<Record<string, string>>(
    {},
    { get: () => "reduced" },
  );
  const installed = installedIsolation(everythingSet);
  expect(installed.highest).toBe(true);
  expect(installed.docker, removeIt).toBeUndefined();
});

test("the scheduler and the api add nothing to what the settings say", () => {
  const scheduler = new URL("../scheduler/main.ts", import.meta.url);
  const api = new URL("../api/catalog-config.ts", import.meta.url);
  for (const [file, line] of [
    [scheduler, "installedIsolation: installedIsolation(environment),"],
    [api, "const installed = installedIsolation(env);"],
    [api, "installedIsolation: () => installed,"],
  ] as const) {
    const source = readFileSync(file, "utf8");
    expect(source.split(line).length, `${line} ${removeIt}`).toBe(2);
  }
});
