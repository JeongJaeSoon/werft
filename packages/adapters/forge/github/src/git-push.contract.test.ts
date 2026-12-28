import { afterAll, beforeAll } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import {
  describePushableContract,
  type PushableSubject,
} from "@werft-ai/platform/testing/pushable";
import {
  commitAll,
  createServedRepository,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
  writePushedPack,
} from "@werft-ai/testkit/git-http";
import { createGitPusher } from "./git-push.ts";

// The contract against the git pusher, over git's smart HTTP with the
// credential checked on every request.
const credential = randomBytes(24).toString("base64url");
let server: GitHttpServer;
let root: string;
beforeAll(async () => {
  server = await startGitHttpServer({
    authorization: `Basic ${credential}`,
    push: true,
  });
  root = await mkdtemp(join(tmpdir(), "git-push-contract-"));
});
afterAll(async () => {
  await server.stop();
  await rm(root, { force: true, recursive: true });
});

let made = 0;

async function subject(): Promise<PushableSubject> {
  made += 1;
  const [name, lone] = [`app-${made}`, `lone-${made}`];
  const bare = await createServedRepository(server, name, { "a.txt": "a\n" });
  await createServedRepository(server, lone, { "b.txt": "b\n" });
  const work = join(root, name);
  await runTestGit(["clone", "--quiet", bare, work], root);
  const git = async (cwd: string, ...args: string[]) =>
    (await runTestGit(args, cwd)).trim();
  const parent = await git(work, "rev-parse", "HEAD");
  await Bun.write(join(work, "a.txt"), "a\nmore\n");
  await commitAll(work, "more");
  const commit = await git(work, "rev-parse", "HEAD");

  const input = async (
    ref: string,
    expected: string | null,
    remote = name,
    remoteHas = [parent],
  ) => {
    const directory = await mkdtemp(join(root, "push-"));
    const pack = join(directory, "pack");
    await writePushedPack(work, pack, [commit], remoteHas);
    return {
      sessionId: "session",
      directory,
      pack,
      objects: [commit],
      object: commit,
      ref,
      expected,
      defaultBranch: "main",
      remoteUrl: `${server.origin}/${remote}.git`,
      headers: [["authorization", `Basic ${credential}`]] as const,
      heldBack: null,
      stillAllowed: async () => true,
    };
  };
  const remoteCommit = async (ref: string) =>
    (await git(bare, "for-each-ref", "--format=%(objectname)", ref)) || null;

  return {
    pusher: createGitPusher({ scanner: inProcessPushScanner() }),
    commit,
    parent,
    input: (ref, expected) => input(ref, expected),
    inputToUnrelatedRemote: (ref) => input(ref, null, lone, []),
    remoteCommit: async (ref) =>
      (await remoteCommit(ref)) ||
      (await git(
        join(server.root, `${lone}.git`),
        "for-each-ref",
        "--format=%(objectname)",
        ref,
      )) ||
      null,
    defaultBranchRef: "refs/heads/main",
    async moveRemote(ref) {
      const other = await git(
        bare,
        "-c",
        "user.name=testkit",
        "-c",
        "user.email=testkit@example.test",
        "commit-tree",
        "HEAD^{tree}",
        "-m",
        "another",
      );
      await git(bare, "update-ref", ref, other);
      return other;
    },
    secret: credential,
  };
}

describePushableContract(subject);
