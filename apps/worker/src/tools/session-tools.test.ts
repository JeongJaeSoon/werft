import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_UNAVAILABLE } from "@werft-ai/contracts";
import type { ToolName } from "@werft-ai/system/tools";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  type InstalledTool,
  type ToolInstaller,
  ToolUnavailable,
} from "./installer.ts";
import {
  imageVersions,
  sessionTools,
  type ToolReport,
} from "./session-tools.ts";

let folder = "";
let root = "";
let commandsFile = "";
const git = isolatedGit(() => folder);
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "session-tools-"));
  root = join(folder, "workspace");
  commandsFile = join(folder, "home", "commands.sh");
  await mkdir(root);
  await git(root, "init", "-q");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const write = (name: string, text: string) => Bun.write(join(root, name), text);

/** A session's tools over an image with Node 26 and uv, and a made installer. */
function started(
  install: ToolInstaller["install"] = async (tool, version) => ({
    version: `${version}.0`,
    bin: [`/tools/${tool} ${version}/bin`],
  }),
  withinMs = 60_000,
) {
  const asked: string[] = [];
  const reports: ToolReport[] = [];
  const uv: (string | null)[] = [];
  const image: Partial<Record<ToolName, string>> = {
    node: "26.15.1",
    uv: "0.14.0",
  };
  const tools = sessionTools({
    root,
    commandsFile,
    installer: async () => ({
      install: (tool, version, signal) => {
        asked.push(`${tool}@${version}`);
        return install(tool, version, signal);
      },
    }),
    imageVersion: async (tool) => image[tool] ?? null,
    uvRuns: async (version) => void uv.push(version),
    warn: () => {},
    withinMs,
  });
  return {
    asked,
    reports,
    uv,
    tools,
    async message() {
      tools.turnStarts((told) => void reports.push(told));
      await tools.beforeCommand();
      return reports.at(-1);
    },
    commands: () =>
      Bun.file(commandsFile)
        .text()
        .catch(() => null),
  };
}

test("a repository that names no version: nothing is got, said or written", async () => {
  await write("package.json", '{"name":"x"}');
  const session = started();
  await session.message();
  expect(session.asked).toEqual([]);
  expect(session.reports).toEqual([]);
  expect(await session.commands()).toBeNull();
});

test("a version the image has is not got again, and nothing is said of it", async () => {
  await write(".nvmrc", "26\n");
  const session = started();
  await session.message();
  expect(session.asked).toEqual([]);
  expect(session.reports).toEqual([]);
});

test("a command runs with what was installed, in front of the image's", async () => {
  await write(".nvmrc", "22.20\n");
  const session = started(async () => ({
    version: "22.20.0",
    bin: ["/tools/it's/bin"],
    variables: { NODE_HEADERS: "/tools/it's" },
  }));
  const told = await session.message();
  expect(told?.outcomes).toEqual([
    {
      kind: "used",
      tool: "node",
      file: ".nvmrc",
      asked: "22.20",
      version: "22.20.0",
      from: "installed",
    },
  ]);
  expect(told?.note).toContain("node 22.20 (.nvmrc): 22.20.0 runs.");
  const shell = Bun.spawnSync([
    "/bin/sh",
    "-c",
    `PATH=/image; . '${commandsFile}'; echo "$PATH|$NODE_HEADERS"`,
  ]);
  expect(shell.stdout.toString()).toBe("/tools/it's/bin:/image|/tools/it's\n");
});

test("a branch that asks for another version has it from the next message, and it is got once", async () => {
  await write(".nvmrc", "22\n");
  const session = started();
  await session.message();
  await session.message();
  expect(session.reports).toHaveLength(1);

  await write(".nvmrc", "24\n");
  expect(await session.commands()).toContain("node 22/bin");
  await session.message();
  expect(await session.commands()).toContain("node 24/bin");

  await rm(join(root, ".nvmrc"));
  const back = await session.message();
  expect(await session.commands()).toBe("");
  expect(back?.note).toContain("no other tool versions");

  await write(".nvmrc", "22\n");
  await session.message();
  expect(await session.commands()).toContain("node 22/bin");
  expect(session.asked).toEqual(["node@22", "node@24"]);
});

describe("a version that cannot be had", () => {
  test.each(TOOL_UNAVAILABLE.filter((one) => one !== "too_slow"))(
    "leaves the image's, and both are told why: %s",
    async (because) => {
      await write("mise.toml", '[tools]\nnode = "22"\njust = "1.60"\n');
      const session = started(async () => {
        throw new ToolUnavailable(because);
      });
      const told = await session.message();
      const of = { kind: "kept", file: "mise.toml", because } as const;
      expect(told?.outcomes).toEqual([
        { ...of, tool: "node", asked: "22", version: "26.15.1" },
        { ...of, tool: "just", asked: "1.60", version: null },
      ]);
      expect(told?.note).toContain("26.15.1 runs instead");
      expect(told?.note).toContain("There is none here");
      expect(await session.commands()).toBeNull();
      // The same files are not tried again with every message.
      await session.message();
      expect(session.asked).toHaveLength(2);
    },
  );

  test("does not take from the tools that can", async () => {
    await write(".tool-versions", "nodejs 22\njust 1.60\n");
    const session = started(async (tool, version) => {
      if (tool === "just") throw new ToolUnavailable("no_such_version");
      return { version, bin: ["/tools/node/bin"] };
    });
    const told = await session.message();
    expect(told?.outcomes.map(({ kind }) => kind)).toEqual(["used", "kept"]);
    expect(await session.commands()).toContain("/tools/node/bin");
  });

  test("a download that never ends is given up on, all of them together", async () => {
    await write(
      "mise.toml",
      '[tools]\nnode = "22"\npython = "3.12"\nruby = "3.4"\njust = "1"\nfd = "10"\ntask = "3"\n',
    );
    const session = started(
      (_tool, _version, signal) =>
        new Promise<InstalledTool>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          if (signal.aborted) reject(signal.reason);
        }),
      50,
    );
    const began = performance.now();
    const told = await session.message();
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(
      told?.outcomes.map((one) => one.kind === "kept" && one.because),
    ).toEqual(Array(6).fill("too_slow"));
  });
});

test("what is not installed for its words is told too", async () => {
  await write(
    "mise.toml",
    '[tools]\nterraform = "1.9"\nnode = "lts"\npython = ["3.13", "3.12"]\n',
  );
  const told = await started().message();
  expect(
    told?.outcomes.map((one) => [
      one.tool,
      one.kind === "used" ? one.version : one.because,
    ]),
  ).toEqual([
    ["python", "3.13.0"],
    ["terraform", "not_listed"],
    ["node", "not_a_version"],
    ["python", "second_version"],
  ]);
});

test("a folder that asks for another version is told that one runs everywhere", async () => {
  await write(".nvmrc", "22\n");
  await write("apps/old/.nvmrc", "20\n");
  await write("apps/same/.nvmrc", "22\n");
  await write("apps/uv/mise.toml", '[tools]\nuv = "0.13"\n');
  await git(root, "add", "-A");
  const told = await started().message();
  expect(told?.outcomes).toHaveLength(1);
  expect(told?.note).toContain("node 20 (apps/old/.nvmrc): not used");
  expect(told?.note).toContain("that is 22.0");
  expect(told?.note).toContain("uv 0.13 (apps/uv/mise.toml): not used");
  expect(told?.note).not.toContain("apps/same");
});

test("[보안] a file that is a link out of the repository is not read", async () => {
  await Bun.write(join(folder, "outside"), "22\n");
  await symlink(join(folder, "outside"), join(root, ".nvmrc"));
  const session = started();
  await session.message();
  expect(session.asked).toEqual([]);
});

test("the uv that runs is told, and the image's again once it does", async () => {
  await write(".tool-versions", "uv 0.13\n");
  const session = started();
  await session.message();
  await write(".tool-versions", "just 1.60\n");
  await session.message();
  expect(session.uv).toEqual(["0.13.0", null]);
});

test("the image's version is its own command's word, never one the session put there", async () => {
  const say = async (at: string, words: string) => {
    await Bun.write(join(folder, at), `#!/bin/sh\necho '${words}'\n`);
    await Bun.$`chmod 755 ${join(folder, at)}`.quiet();
  };
  await say("home/bin/node", "v1.0.0");
  await say("image/node", "v26.15.1");
  await say("image/uv", "uv 0.14.0 (abc 2026-12-01)");
  await say("image/rg", "ripgrep 16.0.0 (rev 1)");
  const versions = imageVersions(
    `${join(folder, "home/bin")}:${join(folder, "image")}:/bin`,
    [join(folder, "home")],
  );
  expect(await versions("node")).toBe("26.15.1");
  expect(await versions("uv")).toBe("0.14.0");
  expect(await versions("ripgrep")).toBe("16.0.0");
  expect(await versions("hugo")).toBeNull();
});
