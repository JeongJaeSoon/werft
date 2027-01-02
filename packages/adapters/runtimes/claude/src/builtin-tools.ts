import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { ClaudeRuntimeConfig } from "./config.ts";

/** The engine writes its own memory with these, as it writes any file. */
const MEMORY_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write"]);

const WHAT_IT_DOES = [
  { tools: ["Bash"], words: "running shell commands" },
  { tools: ["Edit", "Write", "NotebookEdit"], words: "changing files" },
  { tools: ["WebFetch", "WebSearch"], words: "the web" },
];

export const FILES_BLOCKED =
  "This agent's settings turn off changing files: only the files of its memory are written here. Nothing was changed.";

/** Where a path ends once every link in it is followed; null for a broken one. */
async function placeOf(path: string): Promise<string | null> {
  const missing: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(await realpath(at), ...missing);
    } catch {
      const link = await lstat(at).catch(() => null);
      if (link !== null || dirname(at) === at) return null;
      missing.unshift(basename(at));
    }
  }
}

/**
 * What an agent's settings say of the engine's own tools: a blocked one is
 * not given, and a person is asked about each call of an asked one. An agent
 * with a memory writes it whatever they say of changing files, so a file tool
 * then stays, for that folder alone.
 */
export class BuiltinToolValues {
  private readonly ask: ReadonlySet<string>;
  private readonly block: ReadonlySet<string>;
  /** Blocked ones the engine is not given at all. */
  readonly gone: readonly string[];

  constructor(
    private readonly config: Pick<
      ClaudeRuntimeConfig,
      "builtinTools" | "cwd" | "memoryDirectory"
    >,
  ) {
    this.ask = new Set(config.builtinTools?.ask);
    this.block = new Set(config.builtinTools?.block);
    this.gone = [...this.block].filter(
      (tool) => config.memoryDirectory === undefined || !MEMORY_TOOLS.has(tool),
    );
  }

  asks(tool: string): boolean {
    return this.ask.has(tool);
  }

  async judge(
    tool: string,
    input: Record<string, unknown>,
  ): Promise<"allow" | "ask" | "block"> {
    const value = this.block.has(tool)
      ? "block"
      : this.ask.has(tool)
        ? "ask"
        : "allow";
    return value !== "allow" && (await this.writesMemory(tool, input))
      ? "allow"
      : value;
  }

  private async writesMemory(
    tool: string,
    { file_path: path }: Record<string, unknown>,
  ): Promise<boolean> {
    const { cwd, memoryDirectory } = this.config;
    if (
      memoryDirectory === undefined ||
      !MEMORY_TOOLS.has(tool) ||
      typeof path !== "string"
    ) {
      return false;
    }
    const [folder, file] = await Promise.all([
      placeOf(memoryDirectory),
      placeOf(resolve(cwd, path)),
    ]);
    return folder !== null && file?.startsWith(`${folder}${sep}`) === true;
  }

  /**
   * What the model is told with each message: the tools are missing from its
   * list, which says neither why nor who can change it.
   */
  note(): string | undefined {
    const off = WHAT_IT_DOES.filter(({ tools }) =>
      tools.some((tool) => this.block.has(tool)),
    ).map(({ words }) => words);
    return off.length === 0
      ? undefined
      : `This agent's settings turn off ${off.join(" and ")}. If what the user asks cannot be done without it, say so and why, and that whoever manages this agent can change it under "Tools and isolation" ("도구와 격리", "ツールと分離") in the agent's settings.`;
  }
}
