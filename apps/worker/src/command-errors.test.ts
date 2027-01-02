import { describe, expect, test } from "bun:test";
import type { ToldError } from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import { commandErrors, STOPPED_LINE, WAITING_LINE } from "./command-errors.ts";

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

  describe("for a range no listed version is in, as its package manager says it", () => {
    const pip = (range: string) =>
      `ERROR: Could not find a version that satisfies the requirement demo_pkg${range} (from versions: 1.0)\nERROR: No matching distribution found for demo_pkg${range}`;
    const npm = (range: string) =>
      `npm error code ETARGET\nnpm error notarget No matching version found for demo-pkg@${range}.\nnpm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.`;
    const bundler = (range: string) =>
      `Could not find gem 'demo-pkg (${range})' in rubygems repository\nhttp://127.0.0.1:1/ or installed locally.\n\nThe source contains the following gems matching 'demo-pkg':\n  * demo-pkg-1.0.0`;
    const through = (range: string) =>
      `Because every version of bar depends on demo-pkg ${range}\nand demo-pkg ${range} could not be found in rubygems\nrepository http://127.0.0.1:1/ or installed locally,\n  bar cannot be used.`;
    const waiting = (version: string, from: string): ToldError => ({
      error: agentError("RELEASE_TOO_NEW", {
        fill: {
          package: "demo-pkg",
          version,
          date: "d",
          days: 7,
          from,
          note: "",
        },
        retryAfter: from,
      }),
      names: ["demo-pkg", version],
    });
    const first = waiting("2.0.1", "2027-01-05T00:00:00.000Z");
    const highest = waiting("2.1.0", "2027-01-07T00:00:00.000Z");
    const errors = [highest, first];

    test.each([
      pip("<3,>=2"),
      pip("~=2.0"),
      pip("[extra]==2.*"),
      npm("^2.0.0"),
      npm(">=2 <3"),
      npm("2"),
      bundler("~> 2.0, >= 2.0.1"),
      through(">= 2, < 3"),
    ])("is the version left out that can be had first: %s", async (output) => {
      expect(await after(errors, "make install", output)).toBe(under(first));
    });

    describe.each([
      ["pip", pip(">=2")],
      ["npm", npm(">=2 <3")],
      ["Bundler", bundler("~> 2.0")],
    ])("%s", (_, output) => {
      const about = { package: "demo-pkg@2.0.0" };
      test.each<[string, ToldError["error"]]>([
        [
          "known to be malicious",
          agentError("PACKAGE_MALICIOUS", {
            fill: { ...about, advisory: "MAL-1", other: "" },
          }),
        ],
        [
          "with no time it can be had",
          agentError("PACKAGE_NOT_CHECKED", { fill: { ...about, why: "w" } }),
        ],
        [
          "to ask for again in a while",
          agentError("PACKAGE_NOT_CHECKED", {
            fill: { ...about, why: "w" },
            retryAfter: 60,
          }),
        ],
      ])(
        "is the first that has such a time beside one %s",
        async (_, error) => {
          const other = { error, names: ["demo-pkg", "2.0.0"] };
          for (const all of [
            [other, ...errors],
            [...errors, other],
          ]) {
            expect(await after(all, "make install", output)).toBe(under(first));
          }
          // Nothing else would do: what is said of it is said.
          expect(await after([other], "make install", output)).toBe(
            under(other),
          );
        },
      );

      test("is among the ten lines kept, whatever else the command named", async () => {
        const later = Array.from({ length: 12 }, (_, at) =>
          told(`h${at}.example.com`, `h${at}.example.com`),
        );
        const command = `curl ${later.map(({ names }) => names[0]).join(" ")}`;
        expect(await after([first, ...later], command, output)).toBe(
          under(first, ...later.slice(-9)),
        );
      });
    });

    test("is read in little time under a very long line", async () => {
      const started = performance.now();
      for (const long of [
        "a".repeat(300_000),
        "satisfies the requirement a>1 ".repeat(20_000),
      ]) {
        expect(
          await after(errors, "make install", `${long}\n${npm("^2.0.0")}`),
        ).toBe(under(first));
      }
      expect(
        await after(errors, "make", `demo-pkg@^2.0.0${"1".repeat(300_000)}`),
      ).toBeUndefined();
      expect(performance.now() - started).toBeLessThan(2_000);
    });

    test.each([
      pip("==9.9.9"),
      pip("~=2.5"),
      pip("!=2.*,>=2"),
      npm("^9.0.0"),
      npm("2.0.2"),
      bundler("~> 3.0"),
      bundler("= 2.0.2"),
      through("> 2.1"),
    ])(
      "is the highest that waits when none left out is in it: %s",
      async (output) => {
        expect(await after(errors, "make install", output)).toBe(
          `${under(highest)}\n${WAITING_LINE}`,
        );
      },
    );

    test.each([
      ["npm view demo-pkg versions", "[ '1.0.0' ]"],
      ["npm i demo-pkg@latest", "added 1 package"],
      [
        "npm outdated",
        "Package   Current  Wanted  Latest\ndemo-pkg  0.9.0 1.0.0 1.0.0",
      ],
      ["pip index versions demo_pkg", "demo_pkg (1.0)"],
      ["curl -s https://registry.npmjs.org/demo-pkg", "{}"],
      // A client whose words for it name no range that is read.
      ["bun add demo-pkg@9.9.9", 'error: No version matching "9.9.9" found'],
      ["cargo add demo-pkg", "failed to select a version for the requirement"],
    ])(
      "is the highest that waits for one that looks at a package's versions: %s",
      async (command, output) => {
        for (const all of [errors, [...errors].reverse()]) {
          expect(await after(all, command, output)).toBe(
            `${under(highest)}\n${WAITING_LINE}`,
          );
        }
      },
    );

    test("is no release that waits, when the one looked at is another, a prerelease or malicious", async () => {
      const looks = "npm view demo-pkg versions";
      expect(await after(errors, "npm view demo versions")).toBeUndefined();
      expect(
        await after([waiting("3.0.0-rc.1", "2027-01-05T00:00:00.000Z")], looks),
      ).toBeUndefined();
      const malicious = agentError("PACKAGE_MALICIOUS", {
        fill: { package: "demo-pkg@3.0.0", advisory: "MAL-1", other: "" },
      });
      expect(
        await after(
          [{ error: malicious, names: ["demo-pkg", "3.0.0"] }],
          looks,
        ),
      ).toBeUndefined();
    });

    test("is nothing of a prerelease, another package, or an install that went well", async () => {
      const early = waiting("2.0.0rc1", "2027-01-05T00:00:00.000Z");
      expect(await after([early], "make", pip(">=2"))).toBeUndefined();
      expect(await after([early], "make", pip(">=2.0.0rc1"))).toBe(
        under(early),
      );
      const other = { ...first, names: ["demo", "2.0.1"] };
      expect(await after([other], "make", pip(">=2"))).toBeUndefined();
      expect(
        await after(errors, "pip install 'demo-pkg>=1'", "Collecting demo-pkg"),
      ).toBeUndefined();
    });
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
