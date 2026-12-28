import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  GitPushResult,
  PushScanner,
  PushScanResult,
} from "@werft-ai/platform";
import { defaultGitRunner, type GitCommandResult } from "@werft-ai/system";
import {
  commitAll,
  runTestGit,
  startGitHttpServer,
  writePushedPack,
} from "@werft-ai/testkit/git-http";
import { createGitPusher } from "../git-push.ts";

export type PushOptions = {
  /** Where it goes; a new branch by default. */
  ref?: string;
  /** What goes there, HEAD by default; null deletes. */
  object?: string | null;
  /** What the client saw `ref` hold; what it holds by default. */
  expected?: string | null;
  /** What the scan answers instead, by the names of its files. */
  answer?: (names: readonly string[]) => PushScanResult | undefined;
  /** Further secrets, which may be several lines. */
  secrets?: string[];
  /** A git command that fails, or ends as `ending` says. */
  failing?: string;
  ending?: (result: GitCommandResult) => GitCommandResult;
  /** Runs once everything is checked, right ahead of the send. */
  beforeSend?: () => Promise<unknown>;
};

/**
 * Served repositories, each with a copy to work in that `push` pushes from.
 * `scannerFor` makes the scanner of a push: the platform's in-process one,
 * which only a test itself may import.
 */
export async function startPushedRepositories(
  scannerFor: (state: {
    secrets: readonly string[];
    scanned: string[];
    answer?: (names: readonly string[]) => PushScanResult | undefined;
  }) => PushScanner,
) {
  const root = await mkdtemp(join(tmpdir(), "pushed-repository-"));
  const server = await startGitHttpServer({ push: true });
  let made = 0;
  let pushes = 0;

  /** One with `start` on its default branch. */
  async function repository(start: Record<string, string> = {}) {
    made += 1;
    const name = `app-${made}`;
    const work = join(root, name);
    const bare = join(server.root, `${name}.git`);
    const planted = randomBytes(20).toString("hex");
    await mkdir(work);
    const git = async (...args: string[]) =>
      (await runTestGit(args, work)).trim();
    const commit = async (
      files: Record<string, string | null>,
      message = "change",
    ) => {
      for (const [path, content] of Object.entries(files)) {
        const at = join(work, path);
        await mkdir(dirname(at), { recursive: true });
        if (content === null) await rm(at);
        else await writeFile(at, content.replaceAll("SECRET", planted));
      }
      await commitAll(work, message.replaceAll("SECRET", planted));
      return await git("rev-parse", "HEAD");
    };
    /** What the remote's `ref` holds. */
    const remote = async (ref: string) =>
      (await runTestGit(["for-each-ref", "--format=%(objectname)", ref], bare))
        .trim()
        .split("\n")[0] || null;
    await git("init", "--quiet", "--bare", "--initial-branch", "main", bare);
    await git("init", "--quiet", "--initial-branch", "main");
    await commit({ "README.md": "hello\n", ...start });
    /** Puts HEAD on a branch of the remote with no check. */
    const seed = async (branch: string) => {
      await git(
        "push",
        "--quiet",
        "--force",
        bare,
        `HEAD:refs/heads/${branch}`,
      );
    };
    await seed("main");

    return {
      bare,
      git,
      commit,
      remote,
      seed,
      planted,
      short: async (revision: string) =>
        (await git("rev-parse", revision)).slice(0, 12),
      async push(options: PushOptions = {}): Promise<{
        result: GitPushResult;
        /** The names of what the scan was given. */
        scanned: string[];
      }> {
        const directory = await mkdtemp(join(root, "push-"));
        pushes += 1;
        const { ref = `refs/heads/agent/${pushes}` } = options;
        const object =
          options.object === null
            ? null
            : await git("rev-parse", options.object ?? "HEAD");
        const objects = object === null ? [] : [object];
        const pack = join(directory, "pack");
        // A client leaves out what it knows the remote to have.
        const listed = await git("ls-remote", bare);
        const has: string[] = [];
        for (const line of listed.split("\n").filter(Boolean)) {
          const id = line.slice(0, 40);
          if (
            await git("cat-file", "-e", id).then(
              () => true,
              () => false,
            )
          ) {
            has.push(id);
          }
        }
        await writePushedPack(work, pack, objects, has);
        const scanned: string[] = [];
        const scanner = scannerFor({
          secrets: [planted, ...(options.secrets ?? [])],
          scanned,
          ...(options.answer === undefined ? {} : { answer: options.answer }),
        });
        const pusher = createGitPusher({
          scanner: {
            async scan(files, sessionId) {
              for (const file of files) {
                if (!("from" in file && file.from.startsWith(`${directory}/`)))
                  throw new Error("the scan was given a file off the disk");
              }
              if (sessionId !== "session")
                throw new Error("the scan was not told whose push it is");
              return await scanner.scan(files, sessionId);
            },
          },
          gitRunner: async (args, settings) => {
            const { failing, ending } = options;
            if (failing === undefined || !args.includes(failing)) {
              return defaultGitRunner(args, settings);
            }
            return ending === undefined
              ? { exitCode: 1, stdout: "", stderr: "" }
              : ending(await defaultGitRunner(args, settings));
          },
        });
        const to = {
          directory,
          remoteUrl: `${server.origin}/${name}.git`,
          headers: [],
        };
        if (!(await pusher.open({ ...to, pack, objects }))) {
          throw new Error("the pack was not taken");
        }
        const before = await remote(ref);
        const result = await pusher.push({
          ...to,
          sessionId: "session",
          ref,
          object,
          expected: options.expected === undefined ? before : options.expected,
          defaultBranch: "main",
          heldBack: null,
          stillAllowed: async () => {
            await options.beforeSend?.();
            return true;
          },
        });
        // Nowhere in the answer, whatever it is.
        if (JSON.stringify(result).includes(planted)) {
          throw new Error("the answer holds the secret");
        }
        const after = await remote(ref);
        if (result.status === "pushed" ? after !== object : after === object) {
          throw new Error(`${result.status}, and the remote says otherwise`);
        }
        return { result, scanned };
      },
    };
  }

  return {
    repository,
    root,
    server,
    async stop() {
      await server.stop();
      await rm(root, { force: true, recursive: true });
    },
  };
}
