import { open } from "node:fs/promises";
import { join } from "node:path";
import type { CheckpointRemoteBase } from "@werft-ai/runtime-core";
import type { CheckpointCore, PushSourceResult } from "./checkpoint-service.ts";
import { chainOf } from "./checkpoint-support.ts";

export type PushBundlesResult =
  /** The bundle files, oldest first, each hashed to its manifest digest. */
  | {
      files: string[];
      /** Set for a version 3 checkpoint, whose bundles leave out the remote's history. */
      remoteBase?: CheckpointRemoteBase;
      status: "ready";
    }
  | { reason: string; status: "unavailable" };

export function checkpointPushSource(core: CheckpointCore) {
  const {
    checkpointRefOf,
    digestObject,
    judgeEarlier,
    judgeManifest,
    maxBundleBytes,
    objects,
    store,
    verifiedRefs,
    writeFully,
  } = core;
  return {
    /**
     * The commit a push of the session's latest checkpoint would carry. Only
     * the pointer's own checkpoint counts: a push never falls back to an
     * older revision the way a restore may.
     */
    async readPushSource(sessionId: string): Promise<PushSourceResult> {
      const pointer = await store.readPointer(sessionId);
      if (pointer === null) return { status: "none" };
      const verdict = await judgeManifest({
        checkpoint: checkpointRefOf(pointer),
        sessionId,
        verified: await verifiedRefs(sessionId),
      });
      if (verdict.status !== "verified") {
        return { status: "unavailable", reason: verdict.reason };
      }
      return {
        status: "ready",
        revision: pointer.revision,
        gitCommit: verdict.manifest.workspace.gitCommit,
        sources: [...(verdict.manifest.workspace.sources ?? [])],
        ...(verdict.manifest.attribution === undefined
          ? {}
          : { mismatches: [...verdict.manifest.attribution.mismatches] }),
      };
    },

    /**
     * The commit a push of one pinned revision carries, judged in full as
     * `spoolPushBundles` judges it (the same earlier-revision path). The
     * pointer may have moved on since; only the revision asked for counts.
     */
    async readPushSourceAt(
      sessionId: string,
      revision: number,
    ): Promise<PushSourceResult> {
      const [row] = await store.listCheckpoints(sessionId, {
        belowRevision: revision + 1,
        limit: 1,
      });
      if (row?.revision !== revision) return { status: "none" };
      const judged = await judgeEarlier(row, sessionId);
      if (judged.verdict !== "verified") {
        return { status: "unavailable", reason: judged.reason };
      }
      return {
        status: "ready",
        revision,
        gitCommit: judged.manifest.workspace.gitCommit,
        sources: [...(judged.manifest.workspace.sources ?? [])],
        ...(judged.manifest.attribution === undefined
          ? {}
          : { mismatches: [...judged.manifest.attribution.mismatches] }),
      };
    },

    /**
     * Writes the bundle chain of a pinned revision into `directory`, for the
     * platform's push of that revision's commit. The revision is judged again
     * in full, as a restore of an earlier revision is, and must still carry
     * `gitCommit`; each file is then hashed against its manifest digest as it
     * is written. The caller owns `directory` and removes it.
     */
    async spoolPushBundles(input: {
      directory: string;
      gitCommit: string;
      revision: number;
      sessionId: string;
    }): Promise<PushBundlesResult> {
      const unavailable = (reason: string): PushBundlesResult => ({
        status: "unavailable",
        reason,
      });
      const [row] = await store.listCheckpoints(input.sessionId, {
        belowRevision: input.revision + 1,
        limit: 1,
      });
      if (row?.revision !== input.revision) {
        return unavailable(`no checkpoint row for revision ${input.revision}`);
      }
      const judged = await judgeEarlier(row, input.sessionId);
      if (judged.verdict !== "verified") return unavailable(judged.reason);
      const { workspace } = judged.manifest;
      if (
        workspace.gitCommit !== input.gitCommit &&
        !(workspace.sources ?? []).some(
          (source) => source.commit === input.gitCommit,
        )
      ) {
        return unavailable(
          `revision ${input.revision} carries ${workspace.gitCommit}, not ${input.gitCommit}`,
        );
      }
      const files: string[] = [];
      let left = maxBundleBytes;
      for (const [index, link] of chainOf(workspace).entries()) {
        const path = join(input.directory, `push-${index}.bundle`);
        const file = await open(path, "wx", 0o600);
        let body: Awaited<ReturnType<typeof digestObject>>;
        try {
          body = await digestObject(
            objects,
            link.key,
            link.version,
            left,
            (chunk) => writeFully(file, chunk),
          );
        } finally {
          await file.close();
        }
        if (body === undefined || body.status === "over") {
          return unavailable(`workspace bundle ${link.key} could not be read`);
        }
        if (body.sha256 !== link.sha256) {
          return unavailable(
            `workspace bundle ${link.key} hashes to ${body.sha256}, not ${link.sha256}`,
          );
        }
        left -= body.bytes;
        files.push(path);
      }
      return {
        status: "ready",
        files,
        ...(workspace.remoteBase === undefined
          ? {}
          : { remoteBase: workspace.remoteBase }),
      };
    },
  };
}
