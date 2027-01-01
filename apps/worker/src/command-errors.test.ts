import { describe, expect, test } from "bun:test";
import type { ToldError } from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import { commandErrors, STOPPED_LINE } from "./command-errors.ts";

const told = (address: string, ...names: string[]): ToldError => ({
  error: agentError("ADDRESS_NOT_ALLOWED", { fill: { host: address } }),
  names,
});
const host = told("api.example.com", "api.example.com");
const under = (...errors: ToldError[]) =>
  [STOPPED_LINE, ...errors.map(({ error }) => agentErrorJson(error))].join(
    "\n",
  );

const after = (errors: ToldError[], command: string, output = "") =>
  commandErrors(async () => ({ errors }), { command, output, tookMs: 40 });

describe("what goes under a command's result", () => {
  test("is what was stopped at the address it called, once", async () => {
    expect(
      await after([host, host], "curl -sf https://api.example.com/v1"),
    ).toBe(under(host));
    expect(await after([host], "make", "connect api.example.com: 403")).toBe(
      under(host),
    );
  });

  test("is nothing when nothing was stopped", async () => {
    expect(await after([], "curl https://api.example.com")).toBeUndefined();
  });

  test.each([
    ["another address", "curl https://example.org"],
    ["a longer host", "curl https://eu.api.example.com"],
    [
      "a host that only begins the same",
      "curl https://api.example.com.evil.test",
    ],
    ["no address at all", "ls -la"],
  ])("is nothing for a command that names %s", async (_, command) => {
    expect(await after([host], command)).toBeUndefined();
  });

  test("a package's version is named by both, however a client writes them", async () => {
    const version = told("x", "left_pad", "1.3.0");
    for (const command of [
      "npm i left-pad@1.3.0",
      "pip download https://files.example.org/left_pad-1.3.0-py3-none-any.whl",
      "curl -O https://files.example.org/left-pad-1.3.0.tgz",
    ]) {
      expect(await after([version], command)).toBe(under(version));
    }
    expect(await after([version], "npm i left-pad@1.2.0")).toBeUndefined();
  });

  test("is there under an output that shows the same error too", async () => {
    const command = "curl https://api.example.com";
    for (const shown of [agentErrorJson(host.error), host.error.message]) {
      expect(await after([host], command, shown)).toBe(under(host));
    }
  });

  test("says that it ran, not that Werft stopped it, with why an address was not reached", async () => {
    const down: ToldError = {
      error: agentError("ADDRESS_NOT_CONNECTED", {
        fill: { host: "api.example.com" },
      }),
      names: ["api.example.com"],
    };
    const line = await after([down], "curl -s https://api.example.com");
    expect(line).toBe(
      `[Werft] While this command ran:\n${agentErrorJson(down.error)}`,
    );
    expect(line).toContain('"type":"network_error"');
  });

  test("looks back over the command's own time", async () => {
    let since = 0;
    await commandErrors(
      async (sinceMs) => {
        since = sinceMs;
        return { errors: [] };
      },
      { command: "sleep 60", output: "", tookMs: 60_000.4 },
    );
    expect(since).toBeGreaterThan(60_000);
    expect(Number.isInteger(since)).toBe(true);
  });

  test("a read that fails, is not there or takes too long leaves the result as it is", async () => {
    const command = {
      command: "curl https://api.example.com",
      output: "",
      tookMs: 1,
    };
    for (const read of [
      async () => {
        throw new Error("404");
      },
      async () => undefined,
      () => new Promise<never>(() => {}),
    ]) {
      expect(await commandErrors(read, command, 10)).toBeUndefined();
    }
  });
});
