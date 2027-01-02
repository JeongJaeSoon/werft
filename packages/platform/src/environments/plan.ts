import { choose, VERSION_FILES } from "@werft-ai/contracts/version-files";
import type { GitHubApi } from "../action/ports/github-api.ts";
import { usableEnv } from "../agents/werft-config/env.ts";
import { parseWerftConfig } from "../agents/werft-config/parse.ts";
import { isLockfile } from "../package-security/lockfiles.ts";
import { payloadHash } from "../payload-hash.ts";

const CONFIG_FILE = ".werft/config.yaml";
const SMALL_FILE_BYTES = 256 * 1024;

export type PreparedTool = { tool: string; version: string; file: string };

/** What a repository's branch says its environment is prepared with. */
export type EnvironmentPlan = {
  /** The setup lines that name no `when`; none means nothing to prepare. */
  commands: readonly string[];
  env: Readonly<Record<string, string>>;
  tools: readonly PreparedTool[];
  /** Changes with the commands, `env`, the tool versions and the lockfiles. */
  hash: string;
};

export type EnvironmentRepository = Pick<
  GitHubApi,
  "getBranchHead" | "readBlob" | "history"
>;

/**
 * The plan at the tip of `branch`, or null while that is still `known`. A
 * config that is missing or wrong has nothing to prepare: its sessions start
 * as they always have.
 */
export async function readEnvironmentPlan(
  repository: EnvironmentRepository,
  branch: string,
  known: string | null,
): Promise<{ commitSha: string; plan: EnvironmentPlan } | null> {
  const { commitSha } = await repository.getBranchHead(branch);
  if (commitSha === known) return null;
  const { files } = await repository.history.files(commitSha);
  const at = new Map(files.map((file) => [file.path, file]));
  const read = async (path: string) => {
    const file = at.get(path);
    return file === undefined ||
      file.size === null ||
      file.size > SMALL_FILE_BYTES
      ? undefined
      : repository.readBlob(file.sha);
  };
  const textOf = async (path: string) => {
    const bytes = await read(path);
    return bytes && new TextDecoder().decode(bytes);
  };
  const [config, versionFiles] = await Promise.all([
    read(CONFIG_FILE),
    Promise.all(
      VERSION_FILES.map(async ({ name, lock, read: parse }) => {
        const text = await textOf(name);
        if (text === undefined) return [];
        const locked = lock === undefined ? undefined : await textOf(lock);
        return [{ file: name, asked: parse(text, locked) }];
      }),
    ),
  ]);
  const parsed = config && parseWerftConfig(config);
  const { commands, env } =
    parsed?.kind === "ok"
      ? {
          commands: parsed.prepared,
          env: usableEnv(parsed.config.env, { connectionNames: new Set() }).env,
        }
      : { commands: [], env: {} };
  const tools = choose(versionFiles.flat()).wanted.map(
    ({ tool, version, file }) => ({ tool, version, file }),
  );
  const lockfiles = files
    .filter(({ path }) => isLockfile(path))
    .map(({ path, sha }) => [path, sha])
    .sort(([a = ""], [b = ""]) => (a < b ? -1 : 1));
  const hash = payloadHash({
    commands,
    env,
    tools: tools.map(({ tool, version }) => [tool, version]),
    lockfiles,
  });
  return { commitSha, plan: { commands, env, tools, hash } };
}

const escaped = (text: string) => text.replace(/[^\w]/g, "\\$&");

/**
 * The names of the workspace's secrets that the plan's commands or `env`
 * mention, each only as a whole word. Such a repository is not prepared: the
 * preparation has no secret, so each session runs the commands itself.
 */
export function secretsNamedIn(
  { commands, env }: Pick<EnvironmentPlan, "commands" | "env">,
  secretNames: readonly string[],
): string[] {
  const text = [...commands, ...Object.entries(env).flat()].join("\n");
  return secretNames.filter((name) =>
    new RegExp(`(?<![A-Za-z0-9_])${escaped(name)}(?![A-Za-z0-9_])`).test(text),
  );
}
