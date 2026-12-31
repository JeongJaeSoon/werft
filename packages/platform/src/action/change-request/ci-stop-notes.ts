import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import type { GitHubGate } from "../../github/ports/github-gate.ts";
import { type Polling, startPolling } from "../../polling.ts";
import type { Commentable } from "../ports/capabilities.ts";
import { type AgentLineOf, withAgentLine } from "./agent-line.ts";
import { commentMarker } from "./pull-request-service.ts";

/** A pull request whose fixes of failed checks stopped, still to be told so. */
export type CiStop = {
  workId: string;
  sessionId: string;
  repositoryId: string;
  number: number;
  stoppedAt: Date;
  /** The checks that failed last, as GitHub names them. */
  failed: readonly string[];
};

export interface CiStopStore {
  ciStopsToTell(limit: number): Promise<CiStop[]>;
  /** `againAt` null: it was told, or is given up on. */
  ciStopTold(workId: string, againAt: Date | null): Promise<void>;
}

const NOTES_EVERY_MS = 15_000;
const NOTES_AT_ONCE = 20;
const AGAIN_AFTER_MS = 5 * 60_000;
/** Past this the pull request has moved on, and the session's line said it. */
const GIVEN_UP_AFTER_MS = 24 * 60 * 60_000;
const NAMES_MAX = 10;

const NOTE: Record<UserLocale, { stopped: string; failed: string }> = {
  ko: {
    stopped:
      "고쳐서 올린 커밋이 세 번 이어 CI에 실패해서 CI 고치기를 멈췄습니다. 세션에 글을 쓰면 다시 고쳐 봅니다.",
    failed: "실패한 체크:",
  },
  en: {
    stopped:
      "CI failed three times in a row on commits pushed to fix it, so fixing it has stopped. Write in the session to have it tried again.",
    failed: "Failed checks:",
  },
  ja: {
    stopped:
      "修正してプッシュしたコミットが3回続けて CI に失敗したため、CI の修正を止めました。セッションに書き込むと、もう一度直してみます。",
    failed: "失敗したチェック:",
  },
};

/** A check's name as code: whoever wrote the workflow chose it. */
const asCode = (name: string) =>
  `\`${name.replace(/[`\s]+/g, " ").trim() || "?"}\``;

/** What the pull request is told, without the agent's line. */
export function ciStopNote(
  failed: readonly string[],
  locale: UserLocale = DEFAULT_USER_LOCALE,
): string {
  const note = NOTE[locale];
  const names = failed.slice(0, NAMES_MAX).map(asCode).join(", ");
  const more = failed.length > NAMES_MAX ? ", …" : "";
  return names === ""
    ? note.stopped
    : `${note.stopped}\n\n${note.failed} ${names}${more}`;
}

/**
 * Leaves one fixed note on each pull request whose fixes of failed checks
 * stopped. No model writes it, and it says nothing GitHub does not show.
 */
export function createCiStopNotes(deps: {
  store: CiStopStore;
  gate: {
    grant(
      work: Parameters<GitHubGate["grant"]>[0],
    ): Promise<{ api: Pick<Commentable, "upsertComment"> } | null>;
  };
  lineOf: AgentLineOf;
  logger: {
    warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  };
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());

  async function tell(stop: CiStop): Promise<void> {
    const { sessionId, repositoryId, number, stoppedAt } = stop;
    const grant = await deps.gate.grant({
      sessionId,
      repositoryId,
      purpose: "pull_request",
      actor: null,
    });
    if (grant === null) return;
    // Told again after a crash, it is the same comment.
    const marker = commentMarker(sessionId, `ci-stopped-${+stoppedAt}`);
    await grant.api.upsertComment(
      number,
      marker,
      withAgentLine(
        await deps.lineOf({ sessionId, repositoryId }),
        ciStopNote(stop.failed),
      ),
    );
  }

  async function runOnce(): Promise<void> {
    for (const stop of await deps.store.ciStopsToTell(NOTES_AT_ONCE)) {
      let againAt: Date | null = null;
      try {
        await tell(stop);
      } catch (error) {
        const at = now().getTime();
        if (at - stop.stoppedAt.getTime() < GIVEN_UP_AFTER_MS) {
          againAt = new Date(at + AGAIN_AFTER_MS);
        }
        deps.logger.warn("A pull request is not told its fixes stopped", {
          session_id: stop.sessionId,
          number: stop.number,
          tried_again: againAt !== null,
          error: error instanceof Error ? error.name : "error",
        });
      }
      await deps.store.ciStopTold(stop.workId, againAt);
    }
  }

  return {
    runOnce,
    start: (): Polling =>
      startPolling(NOTES_EVERY_MS, runOnce, (error) =>
        deps.logger.warn("The pass over stopped fixes failed", {
          error: String(error),
        }),
      ),
  };
}
