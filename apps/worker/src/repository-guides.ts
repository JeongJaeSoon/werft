import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  namedCommittedInstructions,
  type RepositoryGuide,
} from "@werft-ai/runtime-core";
import { repositoryWord } from "@werft-ai/system/repository-word";
import {
  type CommittedSkill,
  committedSkills,
  gitObjects,
  NO_TIME_LEFT,
} from "./committed-skills.ts";
import { discard } from "./extension-bundles.ts";
import { messageOf } from "./message-of.ts";
import { gitTree, runGit } from "./workspace.ts";
import type { InstructionsPin } from "./workspace-capture.ts";

/**
 * Beside the workspace, not in it: nothing the agent does to its branches
 * changes what is here, and no checkpoint or commit takes it along. Under no
 * name the engine loads anything from.
 */
export const repositoryGuidesDirectory = (home: string) =>
  join(home, "repository-guides");

/** Made before the engine starts: one told to read a folder looks for it then. */
export const makeRepositoryGuidesDirectory = (home: string) =>
  mkdirSync(repositoryGuidesDirectory(home), { recursive: true, mode: 0o700 });

/** The first answer waits on it. Most repositories take a tenth of a second. */
const GUIDE_WITHIN_MS = 10_000;

/** What the session's repositories say to the agent, as each was taken. */
export interface RepositoryGuides {
  /**
   * Reads what the pinned commit holds and lays it out for the agent, in place
   * of what was taken of that repository before. Never throws but for a stop:
   * the session goes on without what could not be read, and the guide says so.
   */
  take(
    repository: {
      id: string;
      url: string;
      own: boolean;
      /** Its folders of skills the session was given as registered ones. */
      registered: readonly string[];
    },
    pin: InstructionsPin,
    signal: AbortSignal,
  ): Promise<void>;
  all(): readonly RepositoryGuide[];
}

export function repositoryGuides(options: {
  home: string;
  /** The workspace, whose git holds the commits. */
  root: string;
  instructionFiles: readonly string[];
  withinMs?: number;
}): RepositoryGuides {
  const { home, root, instructionFiles } = options;
  const { withinMs = GUIDE_WITHIN_MS } = options;
  const taken = new Map<string, RepositoryGuide>();
  return {
    async take({ id, url, own, registered }, { commit, objects }, signal) {
      const late = AbortSignal.timeout(withinMs);
      const git = {
        cwd: root,
        network: null,
        // The commit's own objects, not ones the session put in their place.
        overrides: [["core.useReplaceRefs", "false"]] as [string, string][],
        redact: (text: string) => text,
        signal: AbortSignal.any([signal, late]),
        ...(objects && {
          extra: { env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects } },
        }),
      };
      const tree = gitTree((args) => runGit(args, git), root, commit);
      const [{ file, found }, { skills, leftOut }] = await Promise.all([
        namedCommittedInstructions(tree, instructionFiles).catch(
          (error: unknown) => {
            signal.throwIfAborted();
            return {
              file: instructionFiles[0] ?? null,
              found: {
                kind: "refused" as const,
                reason: late.aborted ? NO_TIME_LEFT : messageOf(error),
              },
            };
          },
        ),
        committedSkills(
          gitObjects(tree, git),
          registered,
          AbortSignal.timeout(withinMs / 2),
        ),
      ]);
      signal.throwIfAborted();
      const folder = join(
        repositoryGuidesDirectory(home),
        encodeURIComponent(id).replace(/^\./, "%2E"),
        commit,
      );
      const text = found.kind === "text" ? found.text : null;
      const failed = place(home, folder, text, skills);
      taken.set(id, {
        repositoryId: id,
        name: nameOf(url) ?? id,
        commit,
        own,
        instructions:
          file === null || found.kind === "absent"
            ? null
            : found.kind === "refused"
              ? { file, leftOut: found.reason }
              : { file, text: found.text, path: join(folder, INSTRUCTIONS) },
        skills: skills
          .filter(({ folder: name }) => !failed.has(name))
          .map(({ name, description, folder: skill }) => ({
            name,
            description,
            path: join(folder, SKILLS, skill, "SKILL.md"),
          })),
        skillsLeftOut: [
          ...leftOut,
          ...[...failed].map(([name, because]) => ({ name, because })),
        ].map(({ name, because }) => ({
          name: oneLine(name),
          because: oneLine(because),
        })),
      });
    },
    all: () =>
      [...taken.values()].sort((a, b) => Number(b.own) - Number(a.own)),
  };
}

const oneLine = (text: string) => repositoryWord(text, 200);

const INSTRUCTIONS = "instructions.md";
const SKILLS = "skills";

/** Staged and renamed: what has the final name is whole. Returns what failed. */
function place(
  home: string,
  target: string,
  instructions: string | null,
  skills: readonly CommittedSkill[],
): Map<string, string> {
  const failed = new Map<string, string>();
  const staged = join(repositoryGuidesDirectory(home), `.tmp-${randomUUID()}`);
  const put = (at: string, bytes: string | Uint8Array, mode: number) => {
    mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
    writeFileSync(at, bytes, { flag: "wx", mode });
  };
  try {
    makeRepositoryGuidesDirectory(home);
    mkdirSync(staged, { mode: 0o700 });
    if (instructions !== null) {
      put(join(staged, INSTRUCTIONS), instructions, 0o444);
    }
    for (const { folder, files } of skills) {
      const at = join(staged, SKILLS, folder);
      try {
        for (const { path, bytes, executable } of files) {
          put(join(at, path), bytes, executable ? 0o555 : 0o444);
        }
        for (const inside of foldersOf(files)) {
          chmodSync(join(at, inside), 0o555);
        }
      } catch (error) {
        discard(at);
        failed.set(folder, messageOf(error));
      }
    }
    discard(target);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    renameSync(staged, target);
  } catch (error) {
    discard(staged);
    for (const { folder } of skills) failed.set(folder, messageOf(error));
  }
  return failed;
}

/** Every folder the files sit in, the deepest first and the skill's own last. */
function foldersOf(files: CommittedSkill["files"]): string[] {
  const folders = new Set<string>();
  for (const { path } of files) {
    for (let at = dirname(path); !folders.has(at); at = dirname(at)) {
      folders.add(at);
    }
  }
  return [...folders].sort((a, b) => b.length - a.length);
}

function nameOf(url: string): string | null {
  try {
    const path = new URL(url).pathname.replace(/^\/|\/$|\.git$/g, "");
    return /^[\w.-]+(\/[\w.-]+)+$/.test(path) ? path : null;
  } catch {
    return null;
  }
}
