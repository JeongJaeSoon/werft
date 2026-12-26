import { messageOf } from "@werft-ai/runtime-core";
import {
  GitHubCallError,
  type GitHubGate,
} from "../../github/ports/github-gate.ts";
import { startPolling } from "../../polling.ts";
import type {
  RetiredPushStore,
  RetiredSend,
  RetiredSendFound,
} from "../ports/retired-pushes.ts";
import type { PushLogger } from "./push-sender.ts";

const LEASE_MS = 2 * 60_000;
const EVERY_MS = 60_000;
/**
 * How long after a start the passes go on: an earlier server may still run
 * beside this one and take new requests while it does.
 */
const FOR_MS = 60 * 60_000;

/**
 * Ends the pushes and pull request bookings the version before this one left
 * (ports/retired-pushes.ts). One that was on its way when its server stopped
 * is never sent again: GitHub is asked whether it got there.
 */
export function createRetiredPushes(deps: {
  store: RetiredPushStore;
  gate: GitHubGate;
  logger: PushLogger;
}) {
  const { store, gate, logger } = deps;

  async function ask(send: RetiredSend): Promise<RetiredSendFound> {
    try {
      const grant = await gate.grant({
        sessionId: send.sessionId,
        purpose: "pull_request",
        repositoryId: send.repositoryId,
        actor: null,
      });
      if (grant === null) return { of: "unknown" };
      if (send.of === "pull_request") {
        const open = await grant.api.findPullRequestForBranch(send.branch);
        return {
          of: "pull_request",
          pullRequest: open && {
            number: open.number,
            url: open.url,
            base: open.base,
          },
        };
      }
      const head = await grant.api
        .getBranchHead(send.branch)
        .then(({ commitSha }) => commitSha)
        .catch((error: unknown) => {
          if (error instanceof GitHubCallError && error.status === 404) {
            return null;
          }
          throw error;
        });
      return { of: "push", head };
    } catch (error) {
      logger.warn("GitHub did not say how an earlier push ended", {
        session_id: send.sessionId,
        push_request_id: send.id,
        error: messageOf(error),
      });
      return { of: "unknown" };
    }
  }

  async function runOnce(
    stopped: () => boolean = () => false,
  ): Promise<number> {
    let ended = await store.endWaiting();
    while (!stopped()) {
      const send = await store.claimSend(LEASE_MS);
      if (send === null) break;
      await store.endSend(send, await ask(send));
      ended += 1;
    }
    if (ended > 0) logger.info("Earlier push requests ended", { ended });
    return ended;
  }

  return {
    runOnce,
    start() {
      const failed = (error: unknown) =>
        logger.warn("Earlier push requests were not ended", {
          error: messageOf(error),
        });
      const until = Date.now() + FOR_MS;
      const first = runOnce().catch(failed);
      const polling = startPolling(
        EVERY_MS,
        async (stopped) => {
          await first;
          if (Date.now() < until) await runOnce(stopped);
        },
        failed,
      );
      return {
        async stop() {
          await polling.stop();
          await first;
        },
      };
    },
  };
}
