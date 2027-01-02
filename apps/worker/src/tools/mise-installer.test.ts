import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import type { Version } from "@werft-ai/contracts/version-files";
import type { ToolName } from "@werft-ai/system/tools";
import { startLocalSite } from "@werft-ai/testkit/fakes/local-site";
import { type ToolInstaller, ToolUnavailable } from "./installer.ts";
import { miseInstaller } from "./mise-installer.ts";

/** A refusal as the egress proxy writes one on the npm route. */
const refusal = (error: AgentError) => ({ error: agentErrorJson(error) });
const asked = { package: "pnpm", version: "10.1.0" };
const tooNew = agentError("RELEASE_TOO_NEW", {
  fill: { ...asked, date: "then", days: 7, from: "later", note: "" },
});
const malicious = agentError("PACKAGE_MALICIOUS", {
  fill: { package: "pnpm@10.1.0", advisory: "MAL-1", other: "Others are not" },
});

const sha256 = createHash("sha256").update("a file").digest("hex");
const sha512 = createHash("sha512").update("a package").digest();

let folder = "";
const stops: (() => void)[] = [];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mise-installer-"));
});
afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await rm(folder, { recursive: true, force: true });
});

/**
 * An installer over a route that answers `answers` and a program in mise's
 * place, which keeps what it was run with and lays out `files`. What the real
 * one does with a lock is `.github/scripts/image-tools-session.ts`'s to see.
 */
async function installer(
  answers: Record<string, { status?: number; body: unknown }>,
  files: readonly string[] = [],
  script = "",
) {
  const asked: string[] = [];
  const server = startLocalSite((request) => {
    const path = new URL(request.url).pathname;
    asked.push(path);
    const answer = answers[path];
    return answer === undefined
      ? new Response("{}", { status: 404 })
      : Response.json(answer.body, { status: answer.status ?? 200 });
  });
  stops.push(server.stop);
  const root = join(folder, "root");
  const home = join(folder, "home");
  const kept = join(folder, "kept");
  for (const at of [root, home, kept]) await mkdir(at);
  const mise = join(folder, "mise");
  await Bun.write(
    mise,
    `#!/bin/sh
${script}
cp mise.toml mise.lock ${kept}/
echo "$@" > ${kept}/arguments
env > ${kept}/environment
${files
  .map(
    (file) =>
      `mkdir -p "$(dirname "$MISE_DATA_DIR/installs/${file}")"; echo x > "$MISE_DATA_DIR/installs/${file}"`,
  )
  .join("\n")}
`,
  );
  await Bun.$`chmod 755 ${mise}`.quiet();
  const packages = `http://127.0.0.1:${server.port}/packages`;
  const made: ToolInstaller = miseInstaller({
    mise,
    home,
    root,
    packages,
    platform: "linux-x64",
  });
  return {
    asked,
    root,
    packages,
    kept: (name: string) => Bun.file(join(kept, name)).text(),
    install: (tool: ToolName, version: string, signal?: AbortSignal) =>
      made.install(
        tool,
        version as Version,
        signal ?? AbortSignal.timeout(10_000),
      ),
  };
}

const why = (install: Promise<unknown>) =>
  install.then(
    () => "installed",
    (error: unknown) =>
      error instanceof ToolUnavailable ? error.because : String(error),
  );

test("[보안] mise is given the one listed file and its hash, and nothing of the worker's", async () => {
  const marker = randomBytes(8).toString("hex");
  process.env.SCENE_MARKER = marker;
  stops.push(() => delete process.env.SCENE_MARKER);
  const made = await installer(
    {
      "/packages/tools-github/python/3.13/linux-x64": {
        body: { version: "3.13.9", file: "cpython-3.13.9+1.tar.gz", sha256 },
      },
    },
    ["http-python/3.13.9/bin/python3"],
  );
  const got = await made.install("python", "3.13");
  // It looks for settings of its own no higher than the folder it was given.
  const given = (await made.kept("environment")).split("\n");
  expect(given).toContain(`MISE_CEILING_PATHS=${join(folder, "home")}`);
  expect(got).toEqual({
    version: "3.13.9",
    bin: [join(made.root, "installs/http-python/3.13.9/bin")],
  });
  const url = `${made.packages}/tools-github/python/3.13.9/linux-x64/cpython-3.13.9%2B1.tar.gz`;
  expect(Bun.TOML.parse(await made.kept("mise.lock"))).toEqual({
    lockfile_version: 5,
    tools: {
      "http:python": [
        {
          version: "3.13.9",
          backend: "http:python",
          specifiers: ["3.13.9"],
          options: { strip_components: "1" },
          "platforms.linux-x64": { checksum: `sha256:${sha256}`, url },
        },
      ],
    },
  });
  expect(Bun.TOML.parse(await made.kept("mise.toml"))).toEqual({
    tools: {
      "http:python": {
        version: "3.13.9",
        url,
        strip_components: 1,
        bin_path: "bin",
      },
    },
  });
  expect(await made.kept("arguments")).toBe("install --locked\n");
  expect(await made.kept("environment")).not.toContain(marker);
});

test("Node's own headers are said, over the image's", async () => {
  const made = await installer(
    {
      "/packages/tools-node/node/22/linux-x64": {
        body: { version: "22.20.0", file: "node.tar.gz", sha256 },
      },
    },
    ["http-node/22.20.0/bin/node"],
  );
  const { variables } = await made.install("node", "22");
  expect(variables).toEqual({
    npm_package_config_node_gyp_nodedir: join(
      made.root,
      "installs/http-node/22.20.0",
    ),
  });
});

describe("a package manager comes from the npm route", () => {
  const integrity = `sha512-${sha512.toString("base64")}`;
  const manifest = { body: { dist: { integrity } } };
  test.each([
    {
      tool: "pnpm",
      asked: "10.34.11",
      version: "10.34.11",
      name: "pnpm",
      tarball: "pnpm/-/pnpm-10.34.11.tgz",
      commands: { pnpm: "bin/pnpm.cjs", pnpx: "bin/pnpx.cjs" },
    },
    {
      tool: "pnpm",
      asked: "12",
      version: "12.31.0",
      name: "@pnpm/exe.linux-x64",
      tarball: "@pnpm/exe.linux-x64/-/exe.linux-x64-12.31.0.tgz",
      commands: { pnpm: "pnpm" },
    },
    {
      tool: "yarn",
      asked: "1.22.22",
      version: "1.22.22",
      name: "yarn",
      tarball: "yarn/-/yarn-1.22.22.tgz",
      commands: { yarn: "bin/yarn.js", yarnpkg: "bin/yarn.js" },
    },
    {
      tool: "yarn",
      asked: "4.12",
      version: "4.12.0",
      name: "@yarnpkg/cli-dist",
      tarball: "@yarnpkg/cli-dist/-/cli-dist-4.12.0.tgz",
      commands: { yarn: "bin/yarn.js", yarnpkg: "bin/yarn.js" },
    },
  ] as const)("$tool $asked", async (scene) => {
    const { tool, asked, version, name, tarball, commands } = scene;
    const document = { body: { versions: { [version]: {}, "0.1.0": {} } } };
    const made = await installer(
      {
        "/packages/npm/pnpm": document,
        "/packages/npm/@yarnpkg/cli-dist": document,
        [`/packages/npm/${name}/${version}`]: manifest,
      },
      Object.values(commands).map((file) => `http-${tool}/${version}/${file}`),
    );
    const got = await made.install(tool, asked);
    expect(got.version).toBe(version);
    for (const [command, file] of Object.entries(commands)) {
      expect(await readlink(join(got.bin[0] ?? "", command))).toBe(
        join(made.root, "installs", `http-${tool}`, version, file),
      );
    }
    const lock = await made.kept("mise.lock");
    expect(lock).toContain(`sha512:${sha512.toString("hex")}`);
    expect(lock).toContain(`${made.packages}/npm/${tarball}`);
  });

  test.each([
    ["no_checksum", 200, { dist: { shasum: "abc" } }],
    ["too_new", 403, refusal(tooNew)],
    ["refused", 403, refusal(malicious)],
    ["address_closed", 403, refusal(agentError("PACKAGES_OFF"))],
    ["no_such_version", 404, {}],
    ["failed", 503, {}],
  ])("or not at all: %s", async (because, status, body) => {
    const made = await installer({
      "/packages/npm/pnpm/10.1.0": { status, body },
    });
    expect(await why(made.install("pnpm", "10.1.0"))).toBe(because);
  });
});

describe("a tool that is not installed", () => {
  const route = "/packages/tools-github/just/1.60.0/linux-x64";
  test.each([
    ["no_such_version", 200, { because: "no_such_version" }],
    ["no_checksum", 200, { because: "no_checksum" }],
    ["too_new", 200, { because: "too_new", from: "2027-01-05T00:00:00Z" }],
    ["address_closed", 403, {}],
    ["failed", 503, {}],
    // What the route answers goes into a lock: only a version and a hash do.
    ["failed", 200, { version: "../1", file: "x", sha256 }],
    ["failed", 200, { version: "1.60.0", file: "x", sha256: "none" }],
  ])("says why, and mise is not run: %s", async (because, status, body) => {
    const made = await installer({ [route]: { status, body } });
    expect(await why(made.install("just", "1.60.0"))).toBe(because);
    expect(existsSync(join(folder, "kept/arguments"))).toBe(false);
  });

  test("is one whose maker publishes no checksum, and nothing is asked for", async () => {
    const made = await installer({});
    expect(await why(made.install("shellcheck", "0.11.0"))).toBe("no_checksum");
    expect(await why(made.install("protoc", "33.0"))).toBe("no_checksum");
    expect(made.asked).toEqual([]);
  });

  const listed = {
    [route]: { body: { version: "1.60.0", file: "just.tar.gz", sha256 } },
  };
  test("is one mise refused", async () => {
    const made = await installer(
      listed,
      [],
      'echo "mise ERROR Checksum mismatch" >&2; exit 1',
    );
    expect(await why(made.install("just", "1.60.0"))).toBe("failed");
  });

  test("is one that took too long, and mise does not go on", async () => {
    const made = await installer(listed, [], "sleep 30");
    const began = performance.now();
    await why(made.install("just", "1.60.0", AbortSignal.timeout(200)));
    expect(performance.now() - began).toBeLessThan(5_000);
  });
});
