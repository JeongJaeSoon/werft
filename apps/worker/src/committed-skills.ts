import {
  COMMITTED_INSTRUCTIONS_MAX_BYTES,
  type CommittedTree,
  committedFolder,
} from "@werft-ai/runtime-core";
import { messageOf } from "./message-of.ts";
import { runGitBytes } from "./workspace.ts";

/** In this order: of two skills with one name, the first folder's is taken. */
const SKILL_FOLDERS = [".claude/skills", ".agents/skills"] as const;
const SKILL_FILE = "SKILL.md";
/**
 * What a skill and all of a repository's may take of HOME, a tmpfs paid out
 * of the session's memory. A file counts as the whole pages it fills there.
 */
const SKILL_BYTES = 8 * 1024 * 1024;
const REPOSITORY_BYTES = 16 * 1024 * 1024;
const PAGE_BYTES = 4096;
const LISTING_BYTES = 16 * 1024 * 1024;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,127}$/u;

export type CommittedSkill = {
  /** As its SKILL.md names it, else its folder's name. */
  name: string;
  /** Null for one only a person calls. */
  description: string | null;
  folder: string;
  files: readonly { path: string; bytes: Uint8Array; executable: boolean }[];
};

export type CommittedSkills = {
  skills: CommittedSkill[];
  leftOut: { name: string; because: string }[];
};

type Blob = {
  path: string;
  object: string;
  size: number;
  executable: boolean;
};
/** `at` is where its files are, from the repository's root, past any link. */
type Found = { folder: string; at: string; files: Blob[] };

/** Git's objects as the skills are read from: one process for each call. */
type Objects = {
  tree: CommittedTree;
  /** All below the tree `object`, links among them. */
  list(
    object: string,
  ): Promise<{ path: string; mode: string; object: string; size: number }[]>;
  read(objects: readonly string[]): Promise<Map<string, Uint8Array>>;
};

export function gitObjects(
  tree: CommittedTree,
  options: Omit<Parameters<typeof runGitBytes>[1], "input" | "maxStdoutBytes">,
): Objects {
  const run = async (
    args: string[],
    maxStdoutBytes: number,
    input?: string,
  ) => {
    const { code, stderr, stdout } = await runGitBytes(args, {
      ...options,
      input,
      maxStdoutBytes,
    });
    if (code !== 0) throw new Error(`git ${args[0]} failed: ${stderr.trim()}`);
    return stdout;
  };
  return {
    tree,
    async list(object) {
      const out = await run(
        ["ls-tree", "-r", "-l", "-z", object],
        LISTING_BYTES,
      );
      return new TextDecoder()
        .decode(out)
        .split("\0")
        .flatMap((line) => {
          const [, mode, id, size, path] =
            /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t([\s\S]*)$/.exec(line) ?? [];
          return mode && id && path
            ? [{ path, mode, object: id, size: Number(size) || 0 }]
            : [];
        });
    },
    async read(objects) {
      const found = new Map<string, Uint8Array>();
      if (objects.length === 0) return found;
      const out = await run(
        ["cat-file", "--batch"],
        // Every object under its own line.
        2 * REPOSITORY_BYTES,
        objects.map((object) => `${object}\n`).join(""),
      );
      for (let at = 0; at < out.length; ) {
        const end = out.indexOf(10, at);
        const [object = "", type, size] = new TextDecoder()
          .decode(out.subarray(at, end))
          .split(" ");
        at = end + 1;
        if (type !== "blob") continue;
        found.set(object, out.slice(at, at + Number(size)));
        at += Number(size) + 1;
      }
      return found;
    },
  };
}

export const NO_TIME_LEFT = "there was no time left to read it";
const reasonOf = (error: unknown, looking: AbortSignal) =>
  looking.aborted ? NO_TIME_LEFT : messageOf(error);

/**
 * The skills committed in a repository's root, each with the regular files of
 * its folder. Nothing here fails: what cannot be read is named in `leftOut`.
 * One whose folder is among `registered` the session has already. Once
 * `looking` is over no more are looked for, which leaves the time that
 * `objects` still has for reading those that were found.
 */
export async function committedSkills(
  objects: Objects,
  registered: readonly string[],
  looking: AbortSignal,
): Promise<CommittedSkills> {
  const leftOut: CommittedSkills["leftOut"] = [];
  const found = new Map<string, Found>();
  for (const root of SKILL_FOLDERS) {
    try {
      for (const skill of await skillsUnder(objects, root, leftOut, looking)) {
        if (!found.has(skill.folder)) found.set(skill.folder, skill);
      }
    } catch (error) {
      leftOut.push({ name: root, because: reasonOf(error, looking) });
    }
  }
  const taken: Found[] = [];
  let total = 0;
  for (const skill of found.values()) {
    if (registered.includes(skill.at)) continue;
    const because = refusal(skill);
    const size = bytesOf(skill);
    if (because !== null) leftOut.push({ name: skill.folder, because });
    else if (total + size > REPOSITORY_BYTES) {
      leftOut.push({
        name: skill.folder,
        because: "the repository's skills before it took all the room there is",
      });
    } else {
      total += size;
      taken.push(skill);
    }
  }
  let contents: Map<string, Uint8Array>;
  try {
    contents = await objects.read([
      ...new Set(
        taken.flatMap(({ files }) => files.map(({ object }) => object)),
      ),
    ]);
  } catch (error) {
    const because = reasonOf(error, looking);
    return {
      skills: [],
      leftOut: [
        ...leftOut,
        ...taken.map(({ folder }) => ({ name: folder, because })),
      ],
    };
  }
  const skills = new Map<string, CommittedSkill>();
  for (const { folder, files } of taken) {
    // The worker's heartbeat takes its turn between two headings.
    await Bun.sleep(0);
    const read = files.flatMap(({ object, path, executable }) => {
      const bytes = contents.get(object);
      return bytes === undefined ? [] : [{ path, bytes, executable }];
    });
    const main = read.find(({ path }) => path === SKILL_FILE);
    const head =
      read.length === files.length && main !== undefined
        ? headOf(main.bytes)
        : { because: "its files could not be read" };
    if ("because" in head) {
      leftOut.push({ name: folder, because: head.because });
      continue;
    }
    const name =
      head.name !== null && NAME.test(head.name) ? head.name : folder;
    if (!skills.has(name)) {
      skills.set(name, {
        name,
        description: head.description,
        folder,
        files: read,
      });
    }
  }
  return { skills: [...skills.values()], leftOut };
}

async function skillsUnder(
  { tree, list }: Objects,
  root: string,
  leftOut: CommittedSkills["leftOut"],
  looking: AbortSignal,
): Promise<Found[]> {
  const folder = await committedFolder(tree, root);
  if (folder.kind === "absent") return [];
  if (folder.kind === "refused") {
    leftOut.push({ name: root, because: folder.reason });
    return [];
  }
  const skills = new Map<string, Blob[]>();
  const linkedTo = new Map<string, string>();
  const listed = new Map<string, Blob[]>();
  // A link is a git process for each name on its way, and there can be any
  // number of links.
  const inTime: CommittedTree = {
    ...tree,
    entry: async (path) => {
      looking.throwIfAborted();
      return tree.entry(path);
    },
  };
  for (const { path, mode, object, size } of await list(folder.object)) {
    const slash = path.indexOf("/");
    if (slash !== -1) {
      const name = path.slice(0, slash);
      const files = skills.get(name) ?? [];
      skills.set(name, files);
      const inside = path.slice(slash + 1);
      if (mode.startsWith("100")) {
        files.push(blob(inside, mode, object, size));
      } else if (inside === SKILL_FILE) {
        leftOut.push({ name, because: "its SKILL.md is a link, not a file" });
      }
    } else if (mode === "120000") {
      try {
        const linked = await committedFolder(inTime, `${folder.path}/${path}`);
        if (linked.kind === "refused") {
          leftOut.push({ name: path, because: linked.reason });
        } else if (linked.kind === "folder") {
          linkedTo.set(path, linked.path);
          const files =
            listed.get(linked.object) ??
            (await list(linked.object)).flatMap((file) =>
              file.mode.startsWith("100")
                ? [blob(file.path, file.mode, file.object, file.size)]
                : [],
            );
          listed.set(linked.object, files);
          skills.set(path, files);
        }
      } catch (error) {
        leftOut.push({ name: path, because: reasonOf(error, looking) });
      }
    }
  }
  // A folder without the file is no skill, such as one that others share.
  return [...skills].flatMap(([name, files]) =>
    files.some(({ path }) => path === SKILL_FILE)
      ? [
          {
            folder: name,
            at: linkedTo.get(name) ?? `${folder.path}/${name}`,
            files,
          },
        ]
      : [],
  );
}

const blob = (path: string, mode: string, object: string, size: number) => ({
  path,
  object,
  size,
  executable: mode === "100755",
});

const bytesOf = ({ files }: Found) =>
  files.reduce(
    (sum, { size }) =>
      sum + Math.max(1, Math.ceil(size / PAGE_BYTES)) * PAGE_BYTES,
    0,
  );

function refusal(skill: Found): string | null {
  if (!NAME.test(skill.folder)) return "its folder's name cannot be used";
  if (!skill.files.every(({ path }) => insideItself(path))) {
    return "one of its paths leads out of its folder";
  }
  const main = skill.files.find(({ path }) => path === SKILL_FILE);
  if (
    bytesOf(skill) > SKILL_BYTES ||
    (main?.size ?? 0) > COMMITTED_INSTRUCTIONS_MAX_BYTES
  ) {
    return "it is too large";
  }
  return null;
}

/** A tree object made by hand can hold any name, whatever git would write. */
const insideItself = (path: string) =>
  !path.includes("\\") &&
  path.split("/").every((part) => !["", ".", ".."].includes(part));

/**
 * The three keys that are read of a SKILL.md. Every other one is left where
 * it is: none widens what the session may do.
 */
function headOf(
  bytes: Uint8Array,
): { name: string | null; description: string | null } | { because: string } {
  const text = new TextDecoder().decode(bytes);
  const head = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    text,
  )?.[1];
  if (head === undefined) return { because: "its SKILL.md has no heading" };
  const keys = keysOf(head);
  const forPeople = keys["disable-model-invocation"];
  const line = (value: unknown) =>
    typeof value === "string" || typeof value === "number"
      ? String(value).replace(/\s+/g, " ").trim()
      : "";
  const name = line(keys.name);
  const description = line(keys.description);
  // Anything but a plain no keeps it for people.
  if (![undefined, false, "false"].includes(forPeople as undefined)) {
    return { name: name || null, description: null };
  }
  if (description === "") return { because: "it has no description" };
  return { name: name || null, description };
}

function keysOf(head: string): Record<string, unknown> {
  try {
    const parsed: unknown = Bun.YAML.parse(head);
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as Record<string, unknown>;
    }
  } catch {}
  // A description with a colon in it is no YAML, and is written all the same.
  // Cut at the colon, not matched: a pattern can go over a long line of
  // spaces once for each of them.
  const keys: Record<string, unknown> = {};
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    const key = line.slice(0, Math.max(0, colon)).trimEnd();
    const name = /^(["']?)([\w-]{1,64})\1$/.exec(key)?.[2];
    if (name !== undefined) keys[name] = line.slice(colon + 1).trim();
  }
  return keys;
}
