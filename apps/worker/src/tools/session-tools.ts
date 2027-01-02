import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { TOOL_VERSIONS_SUBTYPE, type ToolOutcome } from "@werft-ai/contracts";
import { TOOLS, type ToolName } from "@werft-ai/system/tools";
import type { EngineNotes } from "../engine-notes.ts";
import type { EventPublisher } from "../event-publisher.ts";
import { messageOf } from "../message-of.ts";
import { runGit } from "../workspace.ts";
import {
  choose,
  FILES_IN_ORDER,
  meets,
  type ReadFile,
  type Wanted,
} from "./choose.ts";
import {
  type InstalledTool,
  type ToolInstaller,
  ToolUnavailable,
} from "./installer.ts";
import { type FolderAsks, outcomesNote } from "./outcomes-note.ts";
import { VERSION_FILES } from "./version-files.ts";

/**
 * All a message's commands wait for, from its start: reading the files and
 * every tool together. Then the image's own run instead.
 */
export const TOOLS_WITHIN_MS = 60_000;
/** Read by the shell before each of the agent's commands. */
export const toolCommandsFile = (home: string) =>
  join(home, "tool-versions", "commands.sh");
/** Each is a process that unpacks to disk; the worker's memory is shared. */
const AT_ONCE = 4;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_FOLDERS_READ = 50;
/** Past the tools there are: an event that is too large is not shown at all. */
const OUTCOMES_SHOWN = Object.keys(TOOLS).length + 20;

export type ToolReport = {
  /** For the conversation: what was installed or could not be had. */
  outcomes: readonly ToolOutcome[];
  /** How many more there are, none of them acted on. */
  more: number;
  /** For the agent; null when it has nothing to hear. */
  note: string | null;
};

/** The versions the repository checked out now asks for, for its commands. */
export interface SessionTools {
  /** Starts on what the message's repository asks for; waits for nothing. */
  turnStarts(report: (told: ToolReport) => void): void;
  /** Resolves once the command can run with what was asked for, or without. */
  beforeCommand(): Promise<void>;
  stop(): void;
}

export type SessionToolsOptions = {
  root: string;
  commandsFile: string;
  /** Null when there is nowhere to put a tool: a workspace without git. */
  installer(): Promise<ToolInstaller | null>;
  /** The version of a tool the image has; null without one. */
  imageVersion(tool: ToolName): Promise<string | null>;
  /** Called when the uv that runs is another one. */
  uvRuns(version: string | null): Promise<void>;
  warn(message: string, fields: Record<string, unknown>): void;
  withinMs?: number;
};

export function sessionTools(options: SessionToolsOptions): SessionTools {
  const { root, commandsFile, warn } = options;
  const installed = new Map<string, InstalledTool>();
  const stopped = new AbortController();
  let last = "";
  let settling: Promise<void> = Promise.resolve();
  let installer: Promise<ToolInstaller | null> | undefined;

  /** One tool: the image's when that is what was asked for, or a new one. */
  async function settle(
    wanted: Wanted,
    signal: AbortSignal,
  ): Promise<{ outcome: ToolOutcome; tool?: InstalledTool }> {
    const { tool, version: asked, file } = wanted;
    const image = await before(signal, options.imageVersion(tool)).catch(
      () => null,
    );
    const of = { tool, file, asked };
    if (meets(asked, image)) {
      const outcome = { ...of, kind: "used", version: image } as const;
      return { outcome: { ...outcome, from: "image" } };
    }
    const key = `${tool}@${asked}`;
    try {
      installer ??= options.installer();
      const by = await before(signal, installer);
      if (by === null) throw new ToolUnavailable("failed", "no place for it");
      const got =
        installed.get(key) ??
        (await before(signal, by.install(tool, asked, signal)));
      installed.set(key, got);
      const outcome = { ...of, kind: "used", version: got.version } as const;
      return { outcome: { ...outcome, from: "installed" }, tool: got };
    } catch (error) {
      const because = signal.aborted
        ? "too_slow"
        : error instanceof ToolUnavailable
          ? error.because
          : "failed";
      if (!stopped.signal.aborted) {
        warn("worker.tools.not_installed", {
          tool,
          version: asked,
          because,
          reason: messageOf(error),
        });
      }
      return { outcome: { ...of, kind: "kept", version: image, because } };
    }
  }

  async function prepare(
    report: (told: ToolReport) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const { wanted, skipped } = choose(
      await before(signal, versionFilesIn(root)),
    );
    const asks = JSON.stringify([wanted, skipped]);
    if (asks === last) return;
    const first = last === "";
    last = asks;
    const settled = await atMost(AT_ONCE, wanted, (one) => settle(one, signal));
    if (stopped.signal.aborted) return;
    const tools = settled.flatMap(({ tool }) => (tool ? [tool] : []));
    if (!first || tools.length > 0) {
      await writeCommands(commandsFile, tools);
      const uv = settled.find(({ outcome }) => outcome.tool === "uv")?.outcome;
      await options.uvRuns(uv?.kind === "used" ? uv.version : null);
    }
    const outcomes = [...settled.map(({ outcome }) => outcome), ...skipped];
    const told = outcomes.filter(
      (one) => one.kind !== "used" || one.from !== "image",
    );
    const note = outcomesNote(
      told,
      await before(
        signal,
        otherInFolders(root, outcomes, options.imageVersion, signal),
      ).catch(() => []),
      !first,
    );
    if (told.length > 0 || note !== null) {
      // What was acted on comes first, and is at most one for each tool.
      const shown = told.slice(0, OUTCOMES_SHOWN);
      report({ outcomes: shown, more: told.length - shown.length, note });
    }
  }

  return {
    turnStarts(report) {
      // From here on, so that a command waits no longer for the message
      // before it either.
      const signal = AbortSignal.any([
        stopped.signal,
        AbortSignal.timeout(options.withinMs ?? TOOLS_WITHIN_MS),
      ]);
      settling = settling.then(() =>
        prepare(report, signal).catch((error: unknown) =>
          warn("worker.tools.not_read", { reason: messageOf(error) }),
        ),
      );
    },
    beforeCommand: () => settling,
    stop: () => stopped.abort(),
  };
}

/** Starts on a turn's tools, and hands what came of it to the agent and the conversation. */
export function startTools(
  { tools }: { tools?: SessionTools },
  turnId: string,
  heartbeat: { notes: Pick<EngineNotes, "tell"> } | undefined,
  publisher: Pick<EventPublisher, "publish"> | undefined,
): void {
  tools?.turnStarts(({ outcomes, more, note }) => {
    if (note !== null) heartbeat?.notes.tell(note);
    if (outcomes.length === 0) return;
    const type = "system" as const;
    const data = { type, subtype: TOOL_VERSIONS_SUBTYPE, outcomes, more };
    publisher?.publish(
      [{ id: `tools:${turnId}`, event: "system", data }],
      null,
    );
  });
}

/** The workspace's own files at its top; a link in place of one is not read. */
async function versionFilesIn(root: string): Promise<ReadFile[]> {
  const top = await realpath(root);
  const read = async (name: string) => {
    const path = join(top, name);
    if ((await realpath(path).catch(() => null)) !== path) return undefined;
    return textOf(path);
  };
  const files = await Promise.all(
    VERSION_FILES.map(async ({ name, lock, read: parse }) => {
      const text = await read(name);
      if (text === undefined) return [];
      const locked = lock === undefined ? undefined : await read(lock);
      return [{ file: name, asked: parse(text, locked) }];
    }),
  );
  return files.flat();
}

/** A regular file's text; undefined for anything else or a larger one. */
async function textOf(path: string): Promise<string | undefined> {
  // A pipe is not opened at all: that waits until somebody writes to it. One
  // put there since is opened without waiting, and then seen for what it is.
  if (!(await lstat(path).catch(() => null))?.isFile()) return undefined;
  const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY } = constants;
  const file = await open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW).catch(
    () => null,
  );
  if (file === null) return undefined;
  try {
    if (!(await file.stat()).isFile()) return undefined;
    // A byte past the most there may be tells a larger one, or one that grows.
    const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
    let size = 0;
    for (let read = -1; read !== 0 && size < bytes.length; size += read) {
      read = (await file.read(bytes, size, bytes.length - size, size))
        .bytesRead;
    }
    return size > MAX_FILE_BYTES ? undefined : bytes.toString("utf8", 0, size);
  } finally {
    await file.close();
  }
}

/** What `work` gives, or the signal's reason once that is over before it. */
function before<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const over = () => reject(signal.reason);
    if (signal.aborted) over();
    signal.addEventListener("abort", over, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", over));
  });
}

/**
 * The folders whose own file asks for another version than runs: one version
 * runs everywhere, so the agent is told of them.
 */
async function otherInFolders(
  root: string,
  outcomes: readonly ToolOutcome[],
  imageVersion: SessionToolsOptions["imageVersion"],
  signal: AbortSignal,
): Promise<FolderAsks[]> {
  const names = FILES_IN_ORDER.filter(
    (name) => name !== "package.json" && name !== ".werft/config.yaml",
  );
  const listed = await runGit(
    ["ls-files", "-z", "--", ...names.map((name) => `:(glob)*/**/${name}`)],
    {
      cwd: root,
      network: null,
      overrides: [],
      redact: (text: string) => text,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      maxStdoutBytes: MAX_FILE_BYTES,
    },
  );
  const top = await realpath(root);
  const other: FolderAsks[] = [];
  const paths = listed.stdout.split("\0").filter((path) => path !== "");
  for (const path of paths.slice(0, MAX_FOLDERS_READ)) {
    const at = join(top, path);
    const name = path.slice(path.lastIndexOf("/") + 1);
    const file = VERSION_FILES.find((one) => one.name === name);
    if ((await realpath(at).catch(() => null)) !== at) continue;
    const text = await textOf(at);
    if (file === undefined || text === undefined) continue;
    for (const { tool, version } of choose([
      { file: name, asked: file.read(text) },
    ]).wanted) {
      const chosen = outcomes.find((one) => one.tool === tool);
      const runs =
        chosen !== undefined && "version" in chosen
          ? chosen.version
          : await imageVersion(tool);
      if (!meets(version, runs)) {
        other.push({ tool, file: path, asked: version, runs });
      }
    }
  }
  return other;
}

const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Renamed into place: a command never reads half of it. */
async function writeCommands(
  path: string,
  tools: readonly InstalledTool[],
): Promise<void> {
  const folders = tools.flatMap(({ bin }) => bin);
  const variables = tools.flatMap(({ variables }) =>
    Object.entries(variables ?? {}),
  );
  const lines = [
    ...(folders.length === 0
      ? []
      : [`export PATH=${folders.map(quoted).join(":")}:"$PATH"`]),
    ...variables.map(([name, value]) => `export ${name}=${quoted(value)}`),
  ];
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(`${path}.next`, lines.map((line) => `${line}\n`).join(""), {
    mode: 0o600,
  });
  await rename(`${path}.next`, path);
}

async function atMost<T, R>(
  count: number,
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries();
  await Promise.all(
    Array.from({ length: count }, async () => {
      for (const [index, item] of queue) results[index] = await run(item);
    }),
  );
  return results;
}

/** The version the image's own command of a tool says it is. */
export function imageVersions(path: string, apart: readonly string[]) {
  // What the session itself put on PATH is not the image's.
  const folders = path
    .split(":")
    .filter((folder) => !apart.some((root) => folder.startsWith(root)));
  const known = new Map<ToolName, Promise<string | null>>();
  const ask = async (tool: ToolName) => {
    const found = TOOLS[tool].commands
      .map((command) => Bun.which(command, { PATH: folders.join(":") }))
      .find((command) => command !== null);
    if (found === undefined) return null;
    const child = Bun.spawn([found, "--version"], {
      env: { PATH: folders.join(":") },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5_000,
    });
    const said = await new Response(child.stdout).text();
    return /(?:^|[\s(v])(\d+\.\d+(?:\.\d+)*)/.exec(said)?.[1] ?? null;
  };
  return (tool: ToolName): Promise<string | null> => {
    const version = known.get(tool) ?? ask(tool).catch(() => null);
    known.set(tool, version);
    return version;
  };
}
