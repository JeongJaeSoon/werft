import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Version } from "@werft-ai/contracts/version-files";
import {
  TOOL_VERSION,
  TOOLS,
  type ToolLayout,
  type ToolName,
  type ToolPlatform,
  type ToolVersionAnswer,
  toolRegistryOf,
  versionsNamed,
} from "@werft-ai/system/tools";
import { messageOf } from "../message-of.ts";
import { workerScratch } from "../workspace.ts";
import {
  type InstalledTool,
  type ToolInstaller,
  ToolUnavailable,
} from "./installer.ts";

/**
 * Installs with mise, which is told of one file and its hash by a lock this
 * writes and installs nothing else: its `http` backend downloads the address
 * in the lock, compares the hash and unpacks inside the folder it is given.
 * It never sees the repository: it runs in a folder of its own and looks for
 * no configuration above it.
 */
export type MiseOptions = {
  /** The program itself, which the worker image holds. */
  mise: string;
  /** Where its own settings go; no repository's file is above it. */
  home: string;
  /** Where the tools go: on the workspace volume, whose files may run. */
  root: string;
  /** The relay's packages route, which the egress proxy answers. */
  packages: string;
  platform: ToolPlatform;
  /** How mise names the platform; its own word for every one Werft runs on. */
  lockPlatform?: string;
};

type Source = {
  version: string;
  url: string;
  checksum: string;
  layout: ToolLayout;
  /** Commands whose file has another name, by the name they are called. */
  commands: Readonly<Record<string, string>>;
};

/** What mise must be told to do no more than the lock says. */
const ONLY_THE_LOCK = {
  MISE_YES: "1",
  MISE_LOCKFILE: "1",
  MISE_USE_VERSIONS_HOST: "0",
};

export function miseInstaller(options: MiseOptions): ToolInstaller {
  const { mise, home, root, packages, platform } = options;
  const sourceOf = (tool: ToolName, version: Version, signal: AbortSignal) =>
    TOOLS[tool].from === "npm"
      ? npmSource(packages, platform, tool, version, signal)
      : listedSource(packages, platform, tool, version, signal);
  return {
    async install(tool, version, signal) {
      const source = await sourceOf(tool, version, signal);
      const { strip, bin, command } = source.layout;
      const name = `http:${tool}`;
      const own = await mkdtemp(join(home, `${tool}-`));
      await Bun.write(
        join(own, "mise.toml"),
        Bun.TOML.stringify({
          tools: {
            [name]: {
              version: source.version,
              url: source.url,
              ...(strip === undefined ? {} : { strip_components: strip }),
              ...(bin === undefined ? {} : { bin_path: bin }),
              ...(command === undefined ? {} : { bin: command }),
            },
          },
        }),
      );
      await Bun.write(
        join(own, "mise.lock"),
        Bun.TOML.stringify({
          lockfile_version: 5,
          tools: {
            [name]: [
              {
                version: source.version,
                backend: name,
                specifiers: [source.version],
                ...(strip === undefined
                  ? {}
                  : { options: { strip_components: String(strip) } }),
                [`platforms.${options.lockPlatform ?? platform}`]: {
                  checksum: source.checksum,
                  url: source.url,
                },
              },
            ],
          },
        }),
      );
      signal.throwIfAborted();
      const child = Bun.spawn([mise, "install", "--locked"], {
        cwd: own,
        // Nothing of the worker's own environment.
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          HOME: own,
          MISE_CEILING_PATHS: home,
          MISE_TRUSTED_CONFIG_PATHS: own,
          MISE_CONFIG_DIR: join(own, "config"),
          MISE_SYSTEM_CONFIG_DIR: join(own, "system"),
          MISE_DATA_DIR: root,
          MISE_CACHE_DIR: join(root, "cache"),
          MISE_STATE_DIR: join(own, "state"),
          ...ONLY_THE_LOCK,
        },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        // A group of its own, so that what it started ends with it.
        detached: true,
      });
      const end = () => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // It had ended.
        }
      };
      signal.addEventListener("abort", end, { once: true });
      const said = await new Response(child.stderr).text();
      const code = await child.exited;
      signal.removeEventListener("abort", end);
      signal.throwIfAborted();
      const folder = join(root, "installs", `http-${tool}`, source.version);
      const commands = bin === undefined ? folder : join(folder, bin);
      if (code !== 0 || !(await isFolder(commands))) {
        const why = said.split("\n").find((line) => line.includes("ERROR"));
        throw new ToolUnavailable("failed", why?.slice(0, 300) ?? `${code}`);
      }
      return {
        version: source.version,
        bin: [
          ...(await renamed(root, tool, source, folder)),
          ...(Object.keys(source.commands).length === 0 ? [commands] : []),
        ],
        ...(tool === "node"
          ? // The image says where its own Node's headers are.
            { variables: { npm_package_config_node_gyp_nodedir: folder } }
          : {}),
      } satisfies InstalledTool;
    },
  };
}

/** Off `PATH`: what the agent finds there are tools it was meant to use. */
const IMAGE_MISE = "/usr/local/lib/werft/mise";

/** The image's mise; null without one, or without a volume to install on. */
export async function imageInstaller(
  home: string,
  workspaceRoot: string,
  packages: string | undefined,
): Promise<ToolInstaller | null> {
  if (packages === undefined || !existsSync(IMAGE_MISE)) return null;
  const root = await workerScratch(workspaceRoot, "tools");
  if (root === undefined) return null;
  const own = join(home, "tool-versions");
  await mkdir(own, { recursive: true });
  return miseInstaller({
    mise: IMAGE_MISE,
    home: own,
    root,
    packages: `${packages}/packages`,
    platform: process.arch === "arm64" ? "linux-arm64" : "linux-x64",
  });
}

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/** A folder of links for the commands whose file is not called as they are. */
async function renamed(
  root: string,
  tool: ToolName,
  { version, commands }: Source,
  folder: string,
): Promise<string[]> {
  if (Object.keys(commands).length === 0) return [];
  const links = join(root, "commands", `${tool}-${version}`);
  await mkdir(links, { recursive: true });
  for (const [command, file] of Object.entries(commands)) {
    const target = join(folder, file);
    // An npm package's own scripts need not be marked as programs.
    await chmod(target, 0o755).catch((error: unknown) => {
      throw new ToolUnavailable("failed", messageOf(error));
    });
    await symlink(target, join(links, command)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
  }
  return [links];
}

/** A file of the list the egress proxy holds: it says which, and serves it. */
async function listedSource(
  packages: string,
  platform: ToolPlatform,
  tool: ToolName,
  asked: Version,
  signal: AbortSignal,
): Promise<Source> {
  const route = toolRegistryOf(tool);
  const { from } = TOOLS[tool];
  if (route === null || from === "npm" || from === "unverifiable") {
    throw new ToolUnavailable("no_checksum");
  }
  const at = (version: string) =>
    `${packages}/${route}/${tool}/${encodeURIComponent(version)}/${platform}`;
  const response = await fetch(at(asked), { signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ToolUnavailable(
      response.status === 403 ? "address_closed" : "failed",
      `${response.status} for ${tool}`,
    );
  }
  const answer = (await response.json()) as ToolVersionAnswer;
  if ("because" in answer) throw new ToolUnavailable(answer.because);
  if (
    !TOOL_VERSION.test(answer.version) ||
    !/^[0-9a-f]{64}$/.test(answer.sha256)
  ) {
    throw new ToolUnavailable("failed", "the answer names no version");
  }
  const { layout } = TOOLS[tool] as { layout: ToolLayout };
  return {
    version: answer.version,
    url: `${at(answer.version)}/${encodeURIComponent(answer.file)}`,
    checksum: `sha256:${answer.sha256}`,
    layout,
    // Bun acts as bunx when it is called that.
    commands: tool === "bun" ? { bun: "bun", bunx: "bun" } : {},
  };
}

/** Which npm package holds a release, which its first number decides. */
function npmPackage(
  tool: ToolName,
  version: string,
  platform: ToolPlatform,
): { name: string; released: string; commands: Record<string, string> } {
  const major = Number.parseInt(version, 10);
  if (tool === "yarn") {
    const name = major < 2 ? "yarn" : "@yarnpkg/cli-dist";
    const file = "bin/yarn.js";
    return { name, released: name, commands: { yarn: file, yarnpkg: file } };
  }
  // From 12 on pnpm is a program of its own, one package per platform.
  return major < 12
    ? {
        name: "pnpm",
        released: "pnpm",
        commands: { pnpm: "bin/pnpm.cjs", pnpx: "bin/pnpx.cjs" },
      }
    : {
        name: `@pnpm/exe.${platform}`,
        released: "pnpm",
        commands: { pnpm: "pnpm" },
      };
}

/**
 * A package manager is a package: the npm route's own checks, the wait and
 * the malicious list among them, are its checks.
 */
async function npmSource(
  packages: string,
  platform: ToolPlatform,
  tool: ToolName,
  asked: Version,
  signal: AbortSignal,
): Promise<Source> {
  const { name, released, commands } = npmPackage(tool, asked, platform);
  const read = async (path: string) => {
    const response = await fetch(`${packages}/npm/${path}`, {
      headers: { accept: "application/json" },
      signal,
    });
    if (response.ok) return (await response.json()) as unknown;
    // An agent error as npm shows one: JSON in the text of `error`.
    const said = (await response.text()).replaceAll("\\", "");
    const [, code] = /"code":"(\w+)"/.exec(said) ?? [];
    throw new ToolUnavailable(
      response.status === 404
        ? "no_such_version"
        : code === "release_too_new"
          ? "too_new"
          : code === "package_malicious"
            ? "refused"
            : response.status === 403
              ? "address_closed"
              : "failed",
      `${response.status} for ${tool}`,
    );
  };
  let version: string = asked;
  // Three numbers name a release; fewer, the newest one the route lists.
  if (!/^\d+\.\d+\.\d+/.test(asked)) {
    const document = (await read(released)) as { versions?: object };
    const [newest] = versionsNamed(Object.keys(document.versions ?? {}), asked);
    if (newest === undefined) throw new ToolUnavailable("no_such_version");
    version = newest;
  }
  const manifest = (await read(`${name}/${version}`)) as {
    dist?: { integrity?: unknown };
  };
  const integrity = String(manifest.dist?.integrity ?? "");
  const [, hash] = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity) ?? [];
  if (hash === undefined) throw new ToolUnavailable("no_checksum");
  const file = `${name.slice(name.indexOf("/") + 1)}-${version}.tgz`;
  return {
    version,
    url: `${packages}/npm/${name}/-/${file}`,
    checksum: `sha512:${Buffer.from(hash, "base64").toString("hex")}`,
    layout: { strip: 1 },
    commands,
  };
}
