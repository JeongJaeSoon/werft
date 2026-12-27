import { describe, expect, test } from "bun:test";
import type {
  GitPushInput,
  Pushable,
  PushReceivable,
} from "../action/ports/git-push.ts";

type Opened = Parameters<PushReceivable["open"]>[0];

/**
 * What a pusher runs against: the remote, as the harness laid it out, and the
 * pack a client sent for `commit`. The remote's default branch holds the
 * commit's parent, so `commit` is a fast-forward of it.
 */
export type PushableSubject = {
  pusher: Pushable & PushReceivable;
  commit: string;
  /** The commit under it, which the remote's default branch holds. */
  parent: string;
  /** A push of `commit` to `ref`, with the pack in a fresh directory. */
  input(ref: string, expected: string | null): Promise<GitPushInput & Opened>;
  /** Like `input`, for a remote whose history shares nothing with the commit. */
  inputToUnrelatedRemote(ref: string): Promise<GitPushInput & Opened>;
  /** What `ref` holds on the remote; null when it does not exist. */
  remoteCommit(ref: string): Promise<string | null>;
  /** The remote's default branch, as `refs/heads/<name>`. */
  defaultBranchRef: string;
  /** Points `ref` on the remote at another commit, which it answers. */
  moveRemote(ref: string): Promise<string>;
  /** The credential the inputs carry, to look for it in what a push says. */
  secret: string;
};

/**
 * What every pusher promises (`ports/git-push.ts`): one ref is written, only
 * while it holds what the client saw, and a push that does not go is a typed
 * refusal, never a throw and never a push of something else. `detail` is safe
 * to log: it holds neither a header nor what the remote printed.
 */
export function describePushableContract(make: () => Promise<PushableSubject>) {
  describe("Pushable", () => {
    const send = async (
      { pusher }: PushableSubject,
      input: GitPushInput & Opened,
    ) => {
      expect(await pusher.open(input)).toBe(true);
      return await pusher.push(input);
    };

    test("shows the client the remote's branches", async () => {
      const subject = await make();
      const refs = await subject.pusher.refs(
        await subject.input("refs/heads/agent/x", null),
      );
      expect(refs).toContainEqual([subject.defaultBranchRef, subject.parent]);
    });

    test("pushes the commit to a new branch, and to one that holds an older one", async () => {
      const subject = await make();
      for (const [ref, expected] of [
        ["refs/heads/agent/new", null],
        [subject.defaultBranchRef, subject.parent],
      ] as const) {
        const result = await send(subject, await subject.input(ref, expected));
        expect(result).toEqual({ status: "pushed" });
        expect(await subject.remoteCommit(ref)).toBe(subject.commit);
      }
    });

    test("pushes a tag, and deletes a branch", async () => {
      const subject = await make();
      const tag = "refs/tags/v1";
      expect(await send(subject, await subject.input(tag, null))).toEqual({
        status: "pushed",
      });
      expect(await subject.remoteCommit(tag)).toBe(subject.commit);

      const ref = "refs/heads/agent/gone";
      const there = await subject.moveRemote(ref);
      const deletes = {
        ...(await subject.input(ref, there)),
        object: null,
        objects: [],
      };
      expect(await send(subject, deletes)).toEqual({ status: "pushed" });
      expect(await subject.remoteCommit(ref)).toBeNull();
    });

    test("leaves a branch that is not where the client saw it as it is", async () => {
      const subject = await make();
      const ref = "refs/heads/agent/moved";
      const there = await subject.moveRemote(ref);
      for (const expected of [null, subject.parent]) {
        const result = await send(subject, await subject.input(ref, expected));
        expect(result).toMatchObject({
          status: "refused",
          refusal: "non_fast_forward",
        });
      }
      expect(await subject.remoteCommit(ref)).toBe(there);
    });

    test("writes a branch anew for a client that saw what it holds", async () => {
      const subject = await make();
      const ref = "refs/heads/agent/rebased";
      const there = await subject.moveRemote(ref);
      expect(await send(subject, await subject.input(ref, there))).toEqual({
        status: "pushed",
      });
      expect(await subject.remoteCommit(ref)).toBe(subject.commit);
    });

    test("refuses a branch whose history shares nothing with the remote's", async () => {
      const subject = await make();
      const ref = "refs/heads/agent/lone";
      const result = await send(
        subject,
        await subject.inputToUnrelatedRemote(ref),
      );
      expect(result).toMatchObject({
        status: "refused",
        refusal: "unrelated_history",
      });
      expect(await subject.remoteCommit(ref)).toBeNull();
    });

    test("sends nothing that is no longer allowed", async () => {
      const subject = await make();
      const ref = "refs/heads/agent/stopped";
      const result = await send(subject, {
        ...(await subject.input(ref, null)),
        stillAllowed: async () => false,
      });
      expect(result).toMatchObject({
        status: "refused",
        refusal: "push_failed",
      });
      expect(await subject.remoteCommit(ref)).toBeNull();
    });

    test("a remote that does not answer is a push_failed refusal, and its detail leaks no credential", async () => {
      const subject = await make();
      const input = await subject.input("refs/heads/agent/x", null);
      expect(await subject.pusher.open(input)).toBe(true);
      const result = await subject.pusher.push({
        ...input,
        // Port 9 (discard) refuses the connection on a test host.
        remoteUrl: "http://127.0.0.1:9/acme/none.git",
      });
      expect(result).toMatchObject({
        status: "refused",
        refusal: "push_failed",
      });
      expect(JSON.stringify(result)).not.toContain(subject.secret);
    });
  });
}
