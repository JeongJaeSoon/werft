import type { PreparedEnvironmentResponse } from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { diskFree } from "@werft-ai/system";
import { messageOf } from "./message-of.ts";
import { unpackPrepared } from "./prepared-files.ts";
import { runGit, workerScratch } from "./workspace.ts";
import { bytesUnder, removeTree } from "./workspace-tree.ts";

/** Past it the commands start from scratch, which is then the faster way. */
const WITHIN_MS = 180_000;

/**
 * Puts what a repository was prepared with in place before the agent's first
 * command in it. It is never needed: whatever goes wrong, the session starts
 * from scratch.
 */
export type PreparedEnvironments = {
  /** The session's own repository, just cloned. */
  start(repositoryId: string): void;
  /** One fetched beside it, which is started from when it is checked out. */
  attached(repositoryId: string): void;
  /** Resolves once what the next command needs is in place. */
  beforeCommand(): Promise<void>;
};

export function preparedEnvironments(of: {
  root: string;
  home: string;
  /** What the workspace may hold. */
  workspaceBytes: number;
  withinMs?: number;
  ask(repositoryId: string): Promise<PreparedEnvironmentResponse>;
  /** The object store, confined to the folder of one key. */
  objects(scope: string): Pick<CheckpointObjectStore, "stream">;
  log(
    level: "info" | "warn",
    message: string,
    fields: Record<string, unknown>,
  ): void;
}): PreparedEnvironments {
  const { root, home } = of;
  const waiting = new Set<string>();
  let first = true;
  let running: Promise<void> = Promise.resolve();

  async function unpack(repositoryId: string): Promise<void> {
    const began = performance.now();
    const fields = { repository_id: repositoryId };
    const scratch = await workerScratch(root, "prepared");
    if (scratch === undefined) return;
    try {
      const { environment } = await of.ask(repositoryId);
      if (environment === null) return;
      const { object_key, sha256, size } = environment;
      const room = Math.min(
        await diskFree(root),
        of.workspaceBytes - (await bytesUnder(root)),
      );
      // As much again is left for the work itself.
      if (2 * size > room) {
        of.log("info", "worker.prepared.no_room", { ...fields, size, room });
        return;
      }
      const scope = object_key.slice(0, object_key.lastIndexOf("/") + 1);
      const body = await of.objects(scope).stream(object_key);
      if (body === undefined) throw new Error("The prepared files are gone");
      const signal = AbortSignal.timeout(of.withinMs ?? WITHIN_MS);
      await unpackPrepared({
        root,
        home,
        body,
        sha256,
        size,
        first,
        scratch,
        signal,
      });
      first = false;
      const ms = Math.round(performance.now() - began);
      of.log("info", "worker.prepared.unpacked", { ...fields, size, ms });
    } catch (error) {
      // An API older than the route prepares nothing.
      if (error instanceof WorkerGatewayRequestError && error.status === 404) {
        return;
      }
      of.log("warn", "worker.prepared.not_unpacked", {
        ...fields,
        reason: messageOf(error),
      });
    } finally {
      await removeTree(scratch).catch(() => {});
    }
  }

  const start = (repositoryId: string) => {
    running = running.then(() => unpack(repositoryId));
  };

  /** The attached repository whose branch is checked out now. */
  async function checkedOut(): Promise<string | undefined> {
    const { stdout } = await runGit(
      ["rev-parse", "--abbrev-ref", "HEAD@{upstream}"],
      {
        cwd: root,
        network: null,
        overrides: [],
        redact: (text: string) => text,
        signal: AbortSignal.timeout(10_000),
      },
    );
    return [...waiting].find((id) => stdout.startsWith(`${id}/`));
  }

  return {
    start,
    attached: (repositoryId) => void waiting.add(repositoryId),
    async beforeCommand() {
      if (waiting.size > 0) {
        const id = await checkedOut().catch(() => undefined);
        if (id !== undefined && waiting.delete(id)) start(id);
      }
      await running;
    },
  };
}
