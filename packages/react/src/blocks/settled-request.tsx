import type { SettledRequest } from "@werft-ai/contracts";
import { cn, RequestMark, VisibleText } from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { type JSX, type ReactNode, useId, useState } from "react";
import { RequestCall } from "./request-row.tsx";
import { requestTitle } from "./request-words.tsx";
import { useBlockText } from "./text.ts";

const HOW = {
  allowed: ["done", "request.settled.allowed"],
  allowed_session: ["done", "request.settled.allowedSession"],
  denied: ["refused", "request.settled.denied"],
  answered: ["done", "request.settled.answered"],
  cancelled_beside_denied: ["refused", "request.settled.cancelled"],
} as const satisfies Record<SettledRequest["outcome"], readonly unknown[]>;

/**
 * What was picked, each question's answers together; a typed one the server
 * gives no words of is only named. Of a permission, the option that lets more than the one call.
 */
function picked(settled: SettledRequest, typed: string): string {
  const { request, answers, choice } = settled;
  if (request.kind !== "question") {
    return (
      request.confirm?.options.find(
        ({ value, kind }) => value === choice && kind === "lasting",
      )?.label ?? ""
    );
  }
  return (answers ?? [])
    .map((answer) => {
      const options = request.questions.find(
        (question) => question.question_id === answer.question_id,
      )?.options;
      return [
        ...answer.selected_option_ids.flatMap(
          (id) => options?.find((one) => one.option_id === id)?.label ?? [],
        ),
        ...(answer.typed ? [answer.text ?? typed] : []),
      ].join(", ");
    })
    .filter((words) => words !== "")
    .join(" / ");
}

/**
 * A request once it is settled: one quiet line where it was decided, saying
 * how, of what, by whom and when, that opens to the whole of what was asked.
 */
export function SettledRequestLine({
  settled,
  when,
}: {
  readonly settled: SettledRequest;
  readonly when: ReactNode;
}): JSX.Element {
  const { t } = useBlockText();
  const id = useId();
  const [open, setOpen] = useState(false);
  const { request, outcome, decided_by } = settled;
  const [mark, how] = settled.not_run
    ? (["refused", "request.settled.notRun"] as const)
    : HOW[outcome];
  const answer = picked(settled, t("request.settled.typed"));
  const end =
    outcome === "cancelled_beside_denied"
      ? t("request.settled.besideDenied")
      : decided_by?.display_name;
  return (
    <div
      data-slot="settled-request"
      data-outcome={outcome}
      data-request={request.request_id}
      className="flex min-w-0 max-w-full flex-col items-start gap-2 text-description text-muted-foreground"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex max-w-full items-start gap-2 rounded-control text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
      >
        <span className="inline-flex h-[1lh] items-center">
          <RequestMark of={mark} />
        </span>
        <span className="flex min-w-0 flex-wrap gap-x-1">
          <b className="font-medium">{t(how)}</b>
          <span aria-hidden="true">·</span>
          <span className="min-w-0 max-w-full wrap-anywhere">
            {requestTitle(t, request).node}
          </span>
          {answer === "" ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={cn("min-w-0 wrap-anywhere", !open && "line-clamp-2")}
              >
                <VisibleText text={answer} />
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {end ? <>{end} </> : null}
            {when}
          </span>
        </span>
        <span className="inline-flex h-[1lh] items-center">
          <ChevronRight
            aria-hidden="true"
            strokeWidth={1.5}
            className={cn(
              "size-3.5 transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
        </span>
      </button>
      <div
        id={id}
        hidden={!open}
        className={cn(
          "min-w-0 max-w-full flex-col gap-2 pl-6 text-foreground",
          open && "flex",
        )}
      >
        {request.kind === "permission" ? (
          <RequestCall request={request} over={true} />
        ) : (
          request.questions.map((question) => (
            <p
              key={question.question_id}
              className="m-0 whitespace-pre-wrap wrap-anywhere"
            >
              <VisibleText text={question.prompt} />
            </p>
          ))
        )}
      </div>
    </div>
  );
}
