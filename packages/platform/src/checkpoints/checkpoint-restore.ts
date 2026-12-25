import type {
  CheckpointManifest,
  CompatibilityMismatch,
  RestorableRuntime,
  RuntimeFingerprint,
} from "@werft-ai/runtime-core";
import { runtimeFor } from "@werft-ai/runtime-core";
import type {
  CheckpointCore,
  RestoreArtifact,
  RestoreFallback,
  RestoreFallbackSkip,
  RestorePlan,
} from "./checkpoint-service.ts";
import { chainOf, own, parentOf } from "./checkpoint-support.ts";
import type { CheckpointPointer } from "./ports/checkpoint-store.ts";

/** The worker asking for a plan: its build, and what it may resume besides. */
export type RestoreRuntime = {
  runtime: RuntimeFingerprint;
  alternates: readonly string[];
  restorable: readonly RestorableRuntime[];
};

export type RestorePlanResult =
  | { plan: RestorePlan; status: "ready" }
  | { status: "none" }
  | {
      code: "CHECKPOINT_UNAVAILABLE";
      /** Of a plan for the workspace alone: its checkpoint is damaged. */
      damaged?: true;
      reason: string;
      status: "unavailable";
    }
  | {
      code: "INCOMPATIBLE_CHECKPOINT";
      /**
       * Present when the pointer's checkpoint was damaged and it is the
       * earlier `revision` that the runtime cannot resume.
       */
      fallback?: RestoreFallback & { revision: number };
      mismatches: readonly CompatibilityMismatch[];
      status: "incompatible";
    };

export function checkpointRestore(core: CheckpointCore) {
  const {
    checkpointRefOf,
    codecs,
    holdAll,
    judgeEarlier,
    judgeManifest,
    maxRestoreFallbacks,
    noop,
    pinnedVersion,
    pinnedVersions,
    protection,
    store,
    verifiedRefs,
  } = core;
  /**
   * The verified manifest as a plan, once the runtime asking can resume it.
   * `protect` runs only when the plan is about to be handed out.
   */
  async function restoreFrom(
    manifest: CheckpointManifest,
    checkpoint: CheckpointPointer,
    { runtime, alternates, restorable }: RestoreRuntime,
    protect: () => Promise<void> | undefined,
    fallback?: RestoreFallback,
    workspaceOnly = false,
  ): Promise<RestorePlanResult> {
    const codec = own(codecs, manifest.engine);
    if (codec === undefined) {
      return {
        status: "unavailable",
        code: "CHECKPOINT_UNAVAILABLE",
        reason: `no codec for checkpoint engine: ${manifest.engine}`,
      };
    }
    // A workspace is no engine's: only a conversation to resume holds the
    // runtime asking to the one that wrote it.
    const compatibility = workspaceOnly
      ? { status: "compatible" as const }
      : codec.validateCompatibility(
          manifest,
          runtimeFor(manifest, runtime, alternates, restorable),
        );
    // Judged on the newest intact revision only. Walking further back past
    // an incompatible one would make how much history a session loses
    // depend on which runtime happens to ask.
    if (compatibility.status === "incompatible") {
      return {
        status: "incompatible",
        code: "INCOMPATIBLE_CHECKPOINT",
        mismatches: compatibility.mismatches,
        ...(fallback === undefined
          ? {}
          : { fallback: { ...fallback, revision: checkpoint.revision } }),
      };
    }
    await protect();
    const plan = planOf(
      manifest,
      checkpoint.manifestRef,
      checkpoint.manifestSha256,
      pinnedVersion(checkpoint.manifestVersion),
    );
    return {
      status: "ready",
      plan: fallback === undefined ? plan : { ...plan, fallback },
    };
  }

  return {
    /**
     * What a new execution must download before it may start the engine. A
     * session with no pointer is a new session, not a broken one; a pointer
     * whose manifest cannot be read or replayed is reported rather than
     * approximated, so the worker fails its claim instead of quietly starting
     * a fresh conversation.
     *
     * When the pointer's own checkpoint no longer verifies — its manifest or
     * an object it names was deleted or damaged after the commit — the
     * committed revisions below it are tried newest first, up to
     * `maxRestoreFallbacks` of them, and the first that verifies in full is
     * restored instead. The plan then says so (`fallback`), because resuming
     * from an older generation loses whatever the newer ones recorded.
     *
     * Only a verdict falls back. A store that throws is an outage, not a
     * missing object: the error goes to the caller as retryable, so a
     * restore never settles for an older checkpoint because S3 blinked.
     */
    async getRestorePlan(input: {
      runtime: RuntimeFingerprint;
      /** Profile digests of the configs the session ran before its model moved. */
      alternateProfileSha256s?: readonly string[];
      /** Earlier builds of its engine the asking worker's image resumes. */
      restorableRuntimes?: readonly RestorableRuntime[];
      sessionId: string;
      /** As for requestCheckpoint: the caller's fenced snapshot, when it has one. */
      pointer?: CheckpointPointer | null;
      /**
       * The plan is for the checkpoint's workspace alone, its conversation
       * given up: any runtime may have it, and a damaged checkpoint is
       * reported, never stood in for by an earlier one, whose workspace
       * would be an older state nobody was told of.
       */
      workspaceOnly?: true;
    }): Promise<RestorePlanResult> {
      const pointer: CheckpointPointer | null =
        input.pointer === undefined
          ? await store.readPointer(input.sessionId)
          : input.pointer;
      if (pointer === null) return { status: "none" };
      const asked: RestoreRuntime = {
        runtime: input.runtime,
        alternates: input.alternateProfileSha256s ?? [],
        restorable: input.restorableRuntimes ?? [],
      };
      const pinned = pinnedVersions();
      const verdict = await judgeManifest({
        pinned,
        checkpoint: checkpointRefOf(pointer),
        sessionId: input.sessionId,
        // These are the objects finalize already hashed on the way in, and the
        // worker hashes them again as it downloads them. Re-reading the whole
        // transcript here would only add a round trip between the two.
        verified: await verifiedRefs(input.sessionId),
        workspaceOnly: input.workspaceOnly,
      });
      if (verdict.status === "verified") {
        // A no-op for a checkpoint a locked finalize committed. Any other was
        // just hashed version by version above, since `verifiedRefs` trusts
        // none of it, and is held before any worker is told to download it.
        // The pointer keeps saying it was not, so the next restore hashes it
        // again: restore does not write the pointer.
        return restoreFrom(
          verdict.manifest,
          pointer,
          asked,
          () =>
            protection === "locked" ? holdAll(pinned.unheld()) : undefined,
          undefined,
          input.workspaceOnly,
        );
      }
      const unavailable = (reason: string) => ({
        status: "unavailable" as const,
        code: "CHECKPOINT_UNAVAILABLE" as const,
        reason,
      });
      if (input.workspaceOnly) {
        return {
          ...unavailable(verdict.reason),
          ...("damaged" in verdict ? { damaged: true } : {}),
        };
      }
      if (!("damaged" in verdict) || maxRestoreFallbacks === 0) {
        return unavailable(verdict.reason);
      }
      const skipped: RestoreFallbackSkip[] = [
        { revision: pointer.revision, reason: verdict.reason },
      ];
      // The walk follows the state each checkpoint was built on, not the
      // revision numbers: after a fallback the next checkpoint's parent is the
      // revision restored, and the ones skipped then belong to a history the
      // session abandoned, however healthy they look later.
      let tried = 0;
      for (
        let parent = parentOf(pointer);
        parent !== null && tried < maxRestoreFallbacks;
        tried += 1
      ) {
        const [candidate] = await store.listCheckpoints(input.sessionId, {
          belowRevision: parent + 1,
          limit: 1,
        });
        if (candidate?.revision !== parent) {
          throw new Error(
            `Session ${input.sessionId} has no checkpoint row for revision ${parent}, which a later one was built on`,
          );
        }
        const judged = await judgeEarlier(candidate, input.sessionId);
        switch (judged.verdict) {
          case "damaged":
            skipped.push({
              revision: candidate.revision,
              reason: judged.reason,
            });
            parent = parentOf(candidate);
            continue;
          case "refused":
            return unavailable(
              `${verdict.reason}; earlier revision ${candidate.revision} is refused, and a refusal is not damage to walk past: ${judged.reason}`,
            );
          default:
            return restoreFrom(judged.manifest, candidate, asked, noop, {
              pointerRevision: pointer.revision,
              skipped,
            });
        }
      }
      return unavailable(
        tried === 0
          ? verdict.reason
          : `${verdict.reason}; none of the ${tried} earlier revisions tried verified either`,
      );
    },
  };
}

function planOf(
  manifest: CheckpointManifest,
  manifestRef: string,
  manifestSha256: string,
  manifestVersion: string | undefined,
): RestorePlan {
  const artifacts: RestoreArtifact[] = [
    {
      kind: "transcript_root",
      label: "",
      objects: manifest.transcripts.root.parts,
    },
    ...Object.entries(manifest.transcripts.subagents)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([subpath, revision]): RestoreArtifact => {
        return {
          kind: "transcript_subagent",
          label: subpath,
          objects: revision.parts,
        };
      }),
  ];
  // Before the untracked files: they are restored on top of the checkout, and
  // an ordered download list is the only thing telling a worker so.
  artifacts.push({
    kind: "workspace_bundle",
    label: "",
    objects: chainOf(manifest.workspace),
  });
  if (manifest.workspace.untracked.length > 0) {
    artifacts.push({
      kind: "workspace_untracked",
      label: "",
      objects: manifest.workspace.untracked,
    });
  }
  return {
    artifacts,
    cwd: manifest.cwd,
    engine: manifest.engine,
    gitCommit: manifest.workspace.gitCommit,
    manifestRef,
    manifestSha256,
    ...(manifestVersion === undefined ? {} : { manifestVersion }),
    objectKeys: [
      ...new Set(
        artifacts.flatMap((artifact) =>
          artifact.objects.map((object) => object.key),
        ),
      ),
    ],
    resume: manifest.resume,
    revision: manifest.revision,
  };
}
