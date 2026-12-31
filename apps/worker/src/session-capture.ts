import { rm } from "node:fs/promises";
import { join } from "node:path";
import { MAX_WORKSPACE_BUNDLE_CHAIN } from "@werft-ai/runtime-core";
import { captureLeavingAttached, leftToAttached } from "./attached-commits.ts";
import { sessionAuthors } from "./capture-history.ts";
import type { RemoteWaits } from "./capture-submodule-remotes.ts";
import { captureGrounds, type captureOntoChain } from "./light-checkpoint.ts";
import { loggedMessageOf } from "./message-of.ts";
import { mayLackContents } from "./promisor-remotes.ts";
import { RemoteBaseUnreachable } from "./remote-base.ts";
import type {
  Bound,
  SessionCheckpointsOptions,
} from "./session-checkpoints.ts";
import { workerScratch } from "./workspace.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCaptureLimits,
  type WorkspaceCaptureResult,
  workspaceRefusal,
} from "./workspace-capture.ts";

type CaptureInput = Parameters<typeof captureWorkspace>[0];
type Grounds = ReturnType<typeof captureGrounds>;
type Onto = Parameters<typeof captureOntoChain>[1];

/** How one save of the session captures its workspace, however often it does. */
export const sessionCapture =
  (
    options: SessionCheckpointsOptions,
    bound: Bound,
    input: {
      grounds: Grounds;
      limits: WorkspaceCaptureLimits;
      bundlePath: string;
      light: boolean;
    },
  ) =>
  (extra: Partial<CaptureInput>): Promise<WorkspaceCaptureResult> =>
    (options.captureWorkspace ?? captureWorkspace)({
      root: options.workspaceRoot,
      bundlePath: input.bundlePath,
      signal: new AbortController().signal,
      limits: input.limits,
      instructions: bound.instructions.pin,
      ...input.grounds,
      markNewFiles: bound.claim.workspace.repository === null,
      keepBranches: true,
      instructionFiles: options.instructionFiles,
      // The server asks for all of the light checkpoint or none of it.
      ...(input.light && { writeIndex: true, writeStash: true }),
      ...extra,
    });

/** The capture a save of the session keeps, onto the checkpoint `previous`. */
export async function captureSession(
  capture: Parameters<typeof captureOntoChain>[0],
  root: string,
  bound: Bound,
  {
    light,
    ...onto
  }: Pick<Onto, "previous" | "maxBundleBytes" | "fits"> & { light: boolean },
): Promise<WorkspaceCaptureResult> {
  const left = await leftToAttached(root, bound);
  return captureLeavingAttached(capture, {
    remote: light ? bound.remote : undefined,
    ...(light ? left : { doubted: [] }),
    history: { ...bound.history, authors: sessionAuthors(bound.claim) },
    ...onto,
  });
}

/**
 * Why a save of the session taken now would be refused, as far as that can be
 * told without one (`workspaceRefusal`). Where the workspace may lack
 * contents, the captures of a save are gone through as well, which download
 * those it needs and write nothing. Read by the worker's log alone, as that is.
 */
export async function saveRefusal(
  options: SessionCheckpointsOptions,
  bound: Bound | undefined,
  waits: RemoteWaits,
): Promise<string | undefined> {
  const root = options.workspaceRoot;
  const limits = options.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS;
  const grounds = captureGrounds(options, bound, waits, true);
  const refusal = await workspaceRefusal({
    root,
    signal: new AbortController().signal,
    limits,
    instructions: bound?.instructions.pin,
    ...grounds,
    // The capture marks a repository-less session's new files tracked
    // first, so no limit on untracked files applies to them.
    untracked: bound?.claim.workspace.repository !== null,
  });
  if (refusal !== undefined || bound === undefined) return refusal;
  if (!(await mayLackContents(join(root, ".git")))) return undefined;
  const scratch = await workerScratch(root, "judge");
  if (scratch === undefined) return undefined;
  try {
    const light = options.remoteBase !== undefined;
    const last = bound.published ?? bound.committed;
    const previous = last && { ...last, ...(await last.stored?.()) };
    const bundlePath = join(scratch, "workspace.bundle");
    const how = { grounds, limits, bundlePath, light };
    const capture = sessionCapture(options, bound, how);
    const judged = await captureSession(
      (extra) => capture({ ...extra, judging: true }),
      root,
      // What it learns of attached repositories is the save's to keep.
      { ...bound },
      {
        light,
        maxBundleBytes: limits.maxBundleBytes,
        previous:
          previous && previous.links.length < MAX_WORKSPACE_BUNDLE_CHAIN
            ? previous
            : undefined,
      },
    );
    return judged.status === "refused"
      ? (judged.logged ?? judged.reason)
      : undefined;
  } catch (error) {
    if (error instanceof RemoteBaseUnreachable) return loggedMessageOf(error);
    throw error;
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}
