import { type PendingRequest, runsCommand } from "@werft-ai/contracts";
import { RequestCommand, VisibleText } from "@werft-ai/ui";
import { Fragment, type ReactNode } from "react";
import { descriptionOf } from "../components/session/call-view.tsx";
import type { ClassifierNoteMessages } from "../components/session/classifier-note.tsx";
import type { BlockText } from "./text.ts";

/** Stands where the target goes, so its weight is its own in any language. */
const HERE = "\u0000";

/** A sentence with the words between backticks as code. */
function withCode(text: string): ReactNode {
  return text.split(/`([^`\n]+)`/).map((part, at) =>
    at % 2 === 1 ? (
      <code
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence, never reordered
        key={at}
        className="font-mono text-caption"
      >
        <VisibleText text={part} />
      </code>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above
      <Fragment key={at}>
        <VisibleText text={part} />
      </Fragment>
    ),
  );
}

/**
 * What a request asks, in one line. A question is its own; a command is its
 * first line, marked where there is more; any other call is a sentence of what
 * it does and to what.
 */
export function requestTitle(
  t: BlockText,
  request: PendingRequest,
): { readonly text: string; readonly node: ReactNode } {
  if (request.kind === "question") {
    const text = request.questions[0]?.prompt ?? t("session.pending.question");
    return { text, node: withCode(text) };
  }
  const { summary, tool } = request;
  const verb = summary
    ? t(summary.verb.key, summary.verb.params)
    : t("action.tool.useTool", { tool });
  const target = summary?.target ?? null;
  if (target === null) return { text: verb, node: <VisibleText text={verb} /> };
  // The command itself, never what the agent says it is for: the two need
  // not agree, and what an allow runs is the command.
  if (runsCommand(tool)) {
    return {
      text: target,
      node: (
        <RequestCommand>
          <VisibleText text={target} />
        </RequestCommand>
      ),
    };
  }
  const [before = "", after = ""] = t("request.title", {
    verb,
    target: HERE,
  }).split(HERE);
  return {
    text: `${before}${target}${after}`,
    node: (
      <>
        <VisibleText text={before} />
        <b className="font-semibold">
          <VisibleText text={target} />
        </b>
        <VisibleText text={after} />
      </>
    ),
  };
}

/**
 * What stands over an opened request, whose command lies whole under it: what
 * the agent wrote the command is for, or else that a command runs. Any other
 * request keeps its line.
 */
export function openedTitle(
  t: BlockText,
  request: PendingRequest,
): { readonly text: string; readonly node: ReactNode } {
  if (request.kind === "question" || !runsCommand(request.tool))
    return requestTitle(t, request);
  const text = descriptionOf(request.input) ?? t("action.tool.runCommand");
  return { text, node: <VisibleText text={text} /> };
}

/** How long a request has waited, in whole minutes, as its line says it. */
export function waitedWords(t: BlockText, minutes: number): string {
  const hours = Math.floor(minutes / 60);
  if (hours === 0)
    return minutes === 0
      ? t("session.pending.waitedNow")
      : t("session.pending.waitedMinutes", { minutes });
  return minutes % 60 === 0
    ? t("session.pending.waitedHours", { hours })
    : t("session.pending.waitedHoursMinutes", {
        hours,
        minutes: minutes % 60,
      });
}

/** Why auto mode refused a call; `over`: nobody can answer it any more. */
export const classifierMessages = (
  t: BlockText,
  over = false,
): ClassifierNoteMessages => ({
  blocked: t("session.pending.classifierBlocked"),
  unavailable: t("session.pending.classifierUnavailable"),
  limit: ({ kind, count }) =>
    t(
      kind === "in_a_row"
        ? "session.pending.classifierInARow"
        : "session.pending.classifierInAll",
      { count },
    ),
  reason: (reason) => t("session.pending.classifierReason", { reason }),
  unavailableReason: t("session.pending.classifierUnavailableReason"),
  once: over ? undefined : t("session.pending.classifierOnce"),
});
