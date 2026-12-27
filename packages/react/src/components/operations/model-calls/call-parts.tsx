import type { ModelCall } from "@werft-ai/contracts";
import { CopyButton, cn, LINK_TOUCH_CLASS, SlackMark } from "@werft-ai/ui";
import { type JSX, type ReactNode, useState } from "react";

import { useWerft } from "../../../provider.tsx";
import { SLOW_MS, workOf } from "./figures.ts";
import { seconds } from "./format.ts";
import {
  ANSWER_COLOR,
  colorOf,
  FIRST_COLOR,
  Marked,
  useCallsMessages,
  WorkMark,
} from "./marks.tsx";
import type { ModelCallsMessages } from "./messages.ts";

/** The time of one call: to its first response, then its answer. */
export function CallTime({
  call,
  scaleMs,
  className,
}: {
  readonly call: ModelCall;
  /** What a full bar is. */
  readonly scaleMs: number;
  readonly className?: string | undefined;
}): JSX.Element | null {
  const { m, locale } = useCallsMessages();
  const { duration_ms: took, first_response_ms: first } = call;
  if (took === null || scaleMs <= 0) return null;
  const answer = first === null ? 0 : Math.max(0, took - first);
  const words =
    first === null
      ? m.endedUnanswered(seconds(took, locale))
      : m.firstAndAnswer(seconds(first, locale), seconds(answer, locale));
  const share = (ms: number) => `${(ms / scaleMs) * 100}%`;
  return (
    <span
      role="img"
      aria-label={words}
      title={words}
      className={cn(
        "flex h-1 w-full gap-px overflow-hidden rounded-full bg-chart-track",
        className,
      )}
    >
      <span
        className="min-w-0.5 flex-none"
        style={{
          width: share(first ?? took),
          // One that got no answer wears its result's colour.
          background: first === null ? colorOf(call.result) : FIRST_COLOR,
        }}
      />
      {answer > 0 ? (
        <span
          className="min-w-0.5 flex-none"
          style={{ width: share(answer), background: ANSWER_COLOR }}
        />
      ) : null}
    </span>
  );
}

export function TookText({ call }: { readonly call: ModelCall }): JSX.Element {
  const { locale } = useCallsMessages();
  const { duration_ms } = call;
  return (
    <span
      className={cn(
        "tabular-nums",
        duration_ms !== null &&
          duration_ms >= SLOW_MS &&
          "font-medium text-(color:--werft-tone-attention-fg)",
      )}
    >
      {seconds(duration_ms, locale)}
    </span>
  );
}

/** The agent's name, or which of the two it is without one: hidden or gone. */
export const agentName = (call: ModelCall, m: ModelCallsMessages): string =>
  call.agent_label ?? (call.agent_hidden ? m.hiddenAgent : m.noAgent);

/** Where a call was made: its session, as a link, or its channel's name. */
export function CallPlace({ call }: { readonly call: ModelCall }): ReactNode {
  const { m } = useCallsMessages();
  const { renderLink } = useWerft();
  if (call.session_id !== null) {
    const title = call.place_label ?? m.noTitle;
    return renderLink({
      to: "session",
      id: call.session_id,
      className: `${LINK_TOUCH_CLASS} z-1 inline-flex min-w-0 max-w-full align-bottom text-link no-underline hover:underline`,
      title: `${title} · ${m.openSession}`,
      children: (
        <Marked twoLines mark={<WorkMark work="session" />}>
          {title}
        </Marked>
      ),
    });
  }
  return (
    <Marked mark={<SlackMark className="size-3.5 flex-none" />}>
      {call.place_private
        ? m.privateChannel
        : call.place_label === null
          ? m.works.conversation
          : `#${call.place_label}`}
    </Marked>
  );
}

/** A session's call of no turn: the place of one is left empty. */
export const turnless = (call: ModelCall): boolean =>
  workOf(call.kind) === "session" &&
  (call.turn_sequence === null || call.turn_call === null);

/** What it was for: its turn, a helper's work, or a conversation's step. */
export function CallWorkText({
  call,
}: {
  readonly call: ModelCall;
}): JSX.Element | null {
  const { m } = useCallsMessages();
  const { kind, turn_sequence: turn, turn_call: nth } = call;
  const work = workOf(kind);
  if (work !== "session") {
    return <Marked mark={<WorkMark work={work} />}>{m.works[work]}</Marked>;
  }
  return turn === null || nth === null ? null : (
    <span>{m.turnCall(turn, nth)}</span>
  );
}

/** A number, short to look at and whole when copied. */
export function CopyNumber({
  value,
  name,
  short = false,
}: {
  readonly value: string;
  readonly name: string;
  readonly short?: boolean;
}): JSX.Element {
  const { m } = useCallsMessages();
  return (
    <CopyButton
      variant="ghost"
      size="icon-sm"
      value={value}
      aria-label={m.copy(name)}
      title={m.copy(`${name} ${value}`)}
      copiedMessage={m.copied}
      iconClassName="size-3"
      {...(short ? { label: value.slice(0, 8) } : {})}
      className={cn(
        "relative z-1 border-0 text-muted-foreground",
        short &&
          "h-4 w-auto gap-1 p-0 font-mono font-normal text-caption hover:bg-transparent max-md:min-h-7 [&]:flex-row-reverse",
      )}
    />
  );
}

/** A button that copies, and says beside itself how that went. */
export function CopyAction({
  value,
  label,
  className,
}: {
  readonly value: string;
  readonly label: string;
  readonly className?: string | undefined;
}): JSX.Element {
  const { m } = useCallsMessages();
  const [failed, setFailed] = useState(false);
  return (
    <CopyButton
      variant="outline"
      size="sm"
      value={value}
      label={failed ? m.notCopied : label}
      copiedLabel={m.copied}
      onResult={(copied) => setFailed(!copied)}
      className={className}
    />
  );
}
