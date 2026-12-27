import type { ModelCallResult } from "@werft-ai/contracts";
import { cn, StatusDot, type StatusDotStatus, TOUCH_CLASS } from "@werft-ai/ui";
import {
  Box,
  Check,
  CircleHelp,
  CircleStop,
  Clock,
  Eye,
  FileText,
  KeyRound,
  List,
  type LucideIcon,
  MessageSquare,
  TriangleAlert,
  Unplug,
} from "lucide-react";
import type { JSX, ReactNode } from "react";

import { useWerft } from "../../../provider.tsx";
import { AgentFace } from "../../agent-face.tsx";
import {
  CALL_PIECES,
  type CallConnection,
  type CallPiece,
  type CallWork,
  PIECES,
  shortModel,
} from "./figures.ts";
import { MODEL_CALLS_MESSAGES } from "./messages.ts";

export function useCallsMessages() {
  const { locale } = useWerft();
  return { m: MODEL_CALLS_MESSAGES[locale], locale };
}

/** One colour for a result wherever it shows: a bar, a list, a filter. */
export const PIECE_COLOR: Readonly<Record<CallPiece, string>> = {
  succeeded: "var(--werft-chart-mark)",
  busy: "var(--werft-color-status-dot-wait)",
  error: "var(--werft-color-status-dot-failed)",
  interrupted: "var(--werft-color-series-4)",
  other: "var(--werft-color-status-dot-idle)",
};
export const FIRST_COLOR = "var(--werft-chart-mark-active)";
export const ANSWER_COLOR =
  "color-mix(in srgb, var(--werft-chart-mark) 62%, var(--werft-color-surface))";

export const colorOf = (result: ModelCallResult): string => {
  const piece = PIECES.find((name) =>
    (CALL_PIECES[name] as readonly ModelCallResult[]).includes(result),
  );
  return PIECE_COLOR[piece ?? "other"];
};

const RESULT_ICON: Readonly<Record<ModelCallResult, LucideIcon>> = {
  succeeded: Check,
  busy: Clock,
  refused: KeyRound,
  model_error: TriangleAlert,
  interrupted: Unplug,
  stopped: CircleStop,
  unknown: CircleHelp,
};
const WORK_ICON: Readonly<Record<CallWork, LucideIcon>> = {
  session: List,
  conversation: MessageSquare,
  judgment: Eye,
  summary: FileText,
};
const STATE_DOT: Readonly<Record<CallConnection["state"], StatusDotStatus>> = {
  busy: "wait",
  failing: "failed",
  slow: "wait",
  recovered: "wait",
  ok: "done",
  idle: "idle",
};

const ICON = "size-3.5 flex-none";

export function ResultMark({
  result,
}: {
  readonly result: ModelCallResult;
}): JSX.Element {
  const Icon = RESULT_ICON[result];
  return (
    <Icon
      aria-hidden="true"
      className={ICON}
      style={{ color: colorOf(result) }}
    />
  );
}

/** Success is the usual and said quietly; anything else has its mark. */
export function ResultText({
  result,
}: {
  readonly result: ModelCallResult;
}): JSX.Element {
  const { m } = useCallsMessages();
  return result === "succeeded" ? (
    <span className="text-subtle-foreground">{m.results.succeeded}</span>
  ) : (
    <Marked mark={<ResultMark result={result} />}>{m.results[result]}</Marked>
  );
}

export function WorkMark({ work }: { readonly work: CallWork }): JSX.Element {
  const Icon = WORK_ICON[work];
  return (
    <Icon aria-hidden="true" className={cn(ICON, "text-subtle-foreground")} />
  );
}

/** No maker's own logo: one plain mark stands for every model. */
export function ModelMark(): JSX.Element {
  return (
    <Box aria-hidden="true" className={cn(ICON, "text-subtle-foreground")} />
  );
}

export function ConnectionDot({
  state,
}: {
  readonly state: CallConnection["state"];
}): JSX.Element {
  return <StatusDot status={STATE_DOT[state]} />;
}

export function AgentMark({
  id,
  label,
}: {
  readonly id: string | null;
  readonly label: string;
}): JSX.Element {
  return (
    <AgentFace
      agent={{ id, name: label }}
      className="size-5 rounded-(--werft-radius-key)"
    />
  );
}

/** A name that gives way before the mark in front of it does. */
export function Marked({
  mark,
  children,
  className,
  twoLines = false,
}: {
  readonly mark: ReactNode;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  /** Goes on in a second line before it is cut. */
  readonly twoLines?: boolean;
}): JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 align-bottom",
        className,
      )}
    >
      {mark}
      <span
        className={cn(
          "min-w-0",
          twoLines
            ? "line-clamp-2 whitespace-normal [overflow-wrap:anywhere] one-line:block one-line:truncate"
            : "truncate",
        )}
      >
        {children}
      </span>
    </span>
  );
}

export function ModelName({
  model,
  whole = false,
}: {
  readonly model: string;
  readonly whole?: boolean;
}): JSX.Element {
  return (
    <Marked mark={<ModelMark />} className="font-mono text-caption">
      <span title={model}>{whole ? model : shortModel(model)}</span>
    </Marked>
  );
}

export function Swatch({
  color,
  line = false,
}: {
  readonly color: string;
  readonly line?: boolean;
}): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block w-3 flex-none",
        line ? "h-0.5 rounded-full" : "h-2.5 rounded-xs",
      )}
      style={{ background: color }}
    />
  );
}

export const CARD =
  "min-w-0 rounded-card bg-card p-4 text-card-foreground shadow-card";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2";
const BARE = "m-0 border-0 bg-transparent p-0";

/** A link's look on a button that stays on the page. */
export const LINK_BUTTON = `${BARE} ${FOCUS} ${TOUCH_CLASS} whitespace-nowrap text-left text-caption text-link hover:underline max-md:whitespace-normal`;

/** A button that is a line of text, such as a row that opens or picks. */
export const LINE_BUTTON = `${BARE} ${FOCUS} text-left text-control text-inherit`;
