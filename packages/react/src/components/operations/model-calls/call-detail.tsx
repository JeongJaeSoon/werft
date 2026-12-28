import type { ModelCall, ModelCallDetailResponse } from "@werft-ai/contracts";
import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  LINK_TOUCH_CLASS,
  Skeleton,
  StatValue,
} from "@werft-ai/ui";
import { ChevronDown, ChevronUp, TriangleAlert, X } from "lucide-react";
import { type JSX, type ReactNode, useEffect, useRef } from "react";

import { useWerft } from "../../../provider.tsx";
import { OUTCOME_BADGE } from "../tool-calls.tsx";
import { useOperationsMessages } from "../use-messages.ts";
import {
  agentName,
  CallPlace,
  CallTime,
  CallWorkText,
  CopyAction,
  CopyNumber,
  TookText,
  turnless,
} from "./call-parts.tsx";
import { allTokens, callCacheShare, workOf } from "./figures.ts";
import {
  clock,
  clockSeconds,
  dateWords,
  seconds,
  shortDate,
  wholeNumber,
  wholePercent,
} from "./format.ts";
import { TOKEN_KINDS, tokenName } from "./graph-views.ts";
import {
  ANSWER_COLOR,
  colorOf,
  FIRST_COLOR,
  LINE_BUTTON,
  ModelName,
  ResultText,
  Swatch,
  useCallsMessages,
} from "./marks.tsx";
import type { ModelCallsMessages } from "./messages.ts";

export interface CallDetailProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Undefined while read. */
  readonly detail: ModelCallDetailResponse | undefined;
  /** In place of the call when it could not be read. */
  readonly error?: ReactNode;
  /** Where it is in the list, from 1; null when the list does not hold it. */
  readonly place: { readonly nth: number; readonly total: number } | null;
  /** The calls above and below it in the list. */
  readonly above?: (() => void) | undefined;
  readonly below?: (() => void) | undefined;
  readonly onOpen: (call: ModelCall) => void;
  /** Lists the calls of its session or its conversation alone. */
  readonly onOnly: (call: ModelCall) => void;
  /** The address that opens this call again. */
  readonly link: string;
  /** Where a conversation's words are read. */
  readonly logLink?: ReactNode;
  /** Where a refused connection's key is set, for whoever may set it. */
  readonly connectionLink?: ReactNode;
  /** The name of a tool the call used, as a link to that tool's calls. */
  readonly toolLink?: ((name: string) => ReactNode) | undefined;
}

/** One call: how it ended and how long it took, against what is usual. */
export function CallDetail({
  open,
  onClose,
  detail,
  error,
  place,
  above,
  below,
  ...rest
}: CallDetailProps): JSX.Element {
  const { m } = useCallsMessages();
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = detail?.call.id;
  // The next call starts at its top, and is read out from there.
  useEffect(() => {
    if (id !== undefined) body.current?.scrollTo?.({ top: 0 });
  }, [id]);
  const steps = [
    { name: m.above, letter: "K", Icon: ChevronUp, go: above },
    { name: m.below, letter: "J", Icon: ChevronDown, go: below },
  ];
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        ref={body}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          title.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          const step = steps.find(
            ({ letter }) => event.code === `Key${letter}`,
          );
          if (step?.go === undefined) return;
          event.preventDefault();
          step.go();
        }}
        phone="page"
        backLabel={m.close}
        className="block max-h-[80vh] overflow-y-auto rounded-(--werft-radius-sheet) px-6 pt-0 pb-6 tabular-nums sm:max-w-2xl max-md:px-4"
      >
        {/* On a phone it shares the line of the way back. */}
        <div className="sticky top-0 z-3 -mx-6 flex h-14 items-center justify-between gap-2 bg-popover px-6 max-md:-mt-18 max-md:ml-8 max-md:-mr-4 max-md:pr-4 max-md:pl-1">
          <DialogTitle
            ref={title}
            tabIndex={-1}
            inPlace
            className="outline-none max-md:text-part"
          >
            {m.detail}
          </DialogTitle>
          <div className="-mr-1.5 flex items-center gap-1 max-md:gap-4">
            <span className="mr-1 whitespace-nowrap text-caption text-subtle-foreground">
              {place === null
                ? m.offList
                : `${wholeNumber(place.nth)}/${wholeNumber(place.total)}`}
            </span>
            {steps.map(({ name, letter, Icon, go }) => (
              <Button
                key={letter}
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={name}
                title={`${name} (${letter})`}
                // Kept focusable at an end of the list, where focus would fall away.
                aria-disabled={go === undefined || undefined}
                onClick={go}
              >
                <Icon aria-hidden="true" />
              </Button>
            ))}
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="max-md:hidden"
                aria-label={m.close}
                title={`${m.close} (Esc)`}
              >
                <X aria-hidden="true" />
              </Button>
            </DialogClose>
          </div>
        </div>
        {error ??
          (detail === undefined ? (
            <DetailBones />
          ) : (
            <Detail detail={detail} {...rest} />
          ))}
      </DialogContent>
    </Dialog>
  );
}

function DetailBones() {
  const { m } = useCallsMessages();
  return (
    <>
      <span className="sr-only">{m.loading}</span>
      {["60%", "100%", "100%", "80%", "100%"].map((width, index) => (
        <Skeleton
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity
          key={index}
          decorative
          width={width}
          height="calc(var(--spacing) * 5)"
          className="mb-4"
        />
      ))}
    </>
  );
}

/** Why it did not succeed, and what to do about it; null for one that did. */
function whyOf(
  { call, http_status: status }: ModelCallDetailResponse,
  m: ModelCallsMessages,
): string | null {
  switch (call.result) {
    case "succeeded":
      return null;
    case "busy":
      return m.busyWhy;
    case "refused":
      return m.refusedWhy;
    case "model_error":
      return status === null ? m.unreachedWhy : m.errorWhy;
    case "interrupted":
      return m.interruptedWhy;
    case "stopped":
      return m.stoppedWhy;
    case "unknown":
      return m.unknownWhy;
  }
}

/** Every number that leads on from a call, by the name each has in the docs. */
function numbersOf(
  detail: ModelCallDetailResponse,
  m: ModelCallsMessages,
): [name: string, value: string][] {
  const { call } = detail;
  const rows: [string, string | null][] = [
    [m.numberOf.call, call.id],
    [m.numberOf.session, call.session_id],
    [m.numberOf.conversation_turn, detail.conversation_turn_id],
    [
      m.turnNumber,
      call.turn_sequence === null ? null : String(call.turn_sequence),
    ],
    [m.numberOf.attempt, detail.attempt_id],
    [m.numberOf.execution, detail.execution_id],
    [m.traceId, detail.trace_id],
    [m.numberOf.agent, call.agent_id],
    [m.numberOf.provider_request, detail.provider_request_id],
  ];
  return rows.flatMap(([name, value]) =>
    value === null ? [] : [[name, value] as [string, string]],
  );
}

const SMALL = "m-0 mt-3 text-caption text-subtle-foreground";

function Part({
  title,
  side,
  children,
}: {
  readonly title: string;
  readonly side?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="mt-6">
      <h3 className="m-0 mb-2 flex items-baseline justify-between gap-3 font-medium text-control leading-5">
        {title}
        <span className="font-normal text-caption text-muted-foreground">
          {side}
        </span>
      </h3>
      {children}
    </section>
  );
}

function Detail({
  detail,
  onOpen,
  onOnly,
  link,
  logLink,
  connectionLink,
  toolLink,
}: Pick<
  CallDetailProps,
  "onOpen" | "onOnly" | "link" | "logLink" | "connectionLink" | "toolLink"
> & {
  readonly detail: ModelCallDetailResponse;
}) {
  const { m, locale } = useCallsMessages();
  const { renderLink } = useWerft();
  const { call, near, usual } = detail;
  const at = Date.parse(call.ended_at);
  const why = whyOf(detail, m);
  const inSession = call.session_id !== null;
  const helper = m.helpers[call.kind];
  const numbers = numbersOf(detail, m);
  const ofThem = [
    wholeNumber(near.call_count),
    wholeNumber(near.position),
  ] as const;
  return (
    <>
      <p className="m-0 mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-control">
        <span className="font-medium [overflow-wrap:anywhere]">
          <ModelName whole model={call.model} />
        </span>
        <ResultText result={call.result} />
        {/* The provider's own code, the first thing to look up or report. */}
        {detail.http_status !== null && detail.http_status >= 400 ? (
          <span className="tabular-nums">HTTP {detail.http_status}</span>
        ) : null}
        <span className="text-subtle-foreground">
          {call.connection_id ?? m.noConnection}
        </span>
        <span className="text-subtle-foreground">
          {dateWords(at, locale)} {clockSeconds(at)}
        </span>
      </p>
      <div className="flex items-center justify-between gap-3 rounded-control border px-3 py-2.5 max-md:flex-wrap">
        <div className="grid min-w-0 gap-0.5 text-control">
          <CallPlace call={call} />
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-subtle-foreground">
            <span>{agentName(call, m)}</span>
            {helper === undefined && turnless(call) ? null : (
              <span aria-hidden="true">·</span>
            )}
            {helper === undefined ? (
              <CallWorkText call={call} />
            ) : (
              <span>{helper}</span>
            )}
          </span>
        </div>
        {call.session_id === null
          ? logLink
          : renderLink({
              to: "session",
              id: call.session_id,
              className: `${LINK_TOUCH_CLASS} whitespace-nowrap text-control text-link no-underline hover:underline`,
              children: m.openSession,
            })}
      </div>
      {why === null ? null : (
        <div className="mt-3 flex gap-2 rounded-control border border-(color:--werft-tone-attention-border) bg-(color:--werft-tone-attention-bg) px-3 py-2.5 text-control">
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-4 flex-none text-(color:--werft-tone-attention-fg)"
          />
          <p className="m-0">
            {why}
            {call.result === "refused" && connectionLink ? (
              <> {connectionLink}</>
            ) : null}
          </p>
        </div>
      )}
      <Timing call={call} usual={usual} />
      <Tools tools={detail.tools ?? []} toolLink={toolLink} />
      <Part
        title={inSession ? m.nearInSession : m.nearInConversation}
        side={
          inSession
            ? m.nth(...ofThem)
            : m.nthOn(dateWords(at, locale), ...ofThem)
        }
      >
        <ol className="m-0 list-none p-0">
          {near.items.map((item) => (
            <li key={item.id}>
              <NearCall
                call={item}
                day={at}
                current={item.id === call.id}
                onOpen={() => onOpen(item)}
              />
            </li>
          ))}
        </ol>
        {/* A conversation's other days are not counted here. */}
        {near.call_count > 1 || !inSession ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => onOnly(call)}
          >
            {inSession ? m.onlySession : m.onlyConversation}
          </Button>
        ) : null}
      </Part>
      <Tokens detail={detail} />
      <Part
        title={m.numbers}
        side={
          <CopyAction
            label={m.copyAll}
            value={numbers.map((pair) => pair.join(" ")).join("\n")}
          />
        }
      >
        <dl className="m-0">
          {numbers.map(([name, value]) => (
            <div
              key={name}
              className="grid min-h-9 grid-cols-[--spacing(30)_minmax(0,1fr)_--spacing(7)] items-center gap-3 border-b py-1 max-md:grid-cols-[--spacing(23)_minmax(0,1fr)_--spacing(7)] max-md:gap-2"
            >
              <dt className="text-caption text-muted-foreground">{name}</dt>
              <dd className="m-0 font-mono text-caption leading-4 [overflow-wrap:anywhere]">
                {value}
              </dd>
              <CopyNumber value={value} name={name} />
            </div>
          ))}
        </dl>
        <p className={SMALL}>
          {m.numbersNote}
          {detail.execution_id === null && detail.trace_id === null
            ? null
            : ` ${m.numbersAdmin}`}
        </p>
        <CopyAction className="mt-2" label={m.copyLink} value={link} />
      </Part>
    </>
  );
}

/** Nothing at all for a call that used no tool, or whose tools are not known. */
function Tools({
  tools,
  toolLink = (name) => name,
}: {
  readonly tools: NonNullable<ModelCallDetailResponse["tools"]>;
  readonly toolLink?: CallDetailProps["toolLink"];
}) {
  const { m } = useCallsMessages();
  // As the tool activity shows them, where a name leads.
  const { messages, format } = useOperationsMessages("toolCalls", undefined);
  if (tools.length === 0) return null;
  return (
    <Part title={m.tools}>
      <ol className="m-0 list-none p-0">
        {tools.map((tool, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: a call may use one tool twice at once, and the list never changes
            key={index}
            className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto_--spacing(18)] items-center gap-3 border-b text-control last:border-b-0"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {toolLink(tool.name)}
            </span>
            <span className="text-caption text-subtle-foreground">
              {tool.duration_ms === null
                ? messages.none
                : format.elapsed(tool.duration_ms)}
            </span>
            <span className="flex justify-end">
              <Badge variant={OUTCOME_BADGE[tool.outcome]}>
                {messages.outcome[tool.outcome]}
              </Badge>
            </span>
          </li>
        ))}
      </ol>
    </Part>
  );
}

function Timing({
  call,
  usual,
}: Pick<ModelCallDetailResponse, "call" | "usual">) {
  const { m, locale } = useCallsMessages();
  const { duration_ms: took, first_response_ms: first } = call;
  const answer =
    took === null || first === null ? null : Math.max(0, took - first);
  const share = callCacheShare(call);
  const compared = first !== null && usual.call_count > 0;
  const time = (ms: number | null) => seconds(ms, locale);
  const figures = [
    first === null
      ? {
          name: m.unanswered,
          color: colorOf(call.result),
          value: time(took),
        }
      : { name: m.toFirst, color: FIRST_COLOR, value: time(first) },
    { name: m.answer, color: ANSWER_COLOR, value: time(answer) },
    { name: m.took, color: undefined, value: <TookText call={call} /> },
  ];
  return (
    <Part title={m.time} side={compared ? m.usualLine : null}>
      <CallTime call={call} scaleMs={took ?? 0} className="h-2" />
      <dl className="m-0 mt-3 grid grid-cols-3 gap-2">
        {figures.map(({ name, color, value }) => (
          <div key={name} className="rounded-control border p-2.5">
            <dt className="flex items-center gap-1.5 text-caption text-muted-foreground">
              {color === undefined ? null : <Swatch color={color} />}
              {name}
            </dt>
            <dd className="m-0 mt-1">
              <StatValue>{value}</StatValue>
            </dd>
          </div>
        ))}
      </dl>
      {first === null ? null : !compared ? (
        <p className={SMALL}>{m.noUsual}</p>
      ) : (
        <>
          <div className="mt-4 grid gap-2.5">
            <Gauge
              name={m.firstResponse}
              color={FIRST_COLOR}
              now={first}
              usual={usual.first_response_ms}
              words={time}
              farFrom={(base) => first >= base * 2 && first - base >= 1_000}
            />
            <Gauge
              name={m.answer}
              color={ANSWER_COLOR}
              now={answer}
              usual={usual.answer_ms}
              words={time}
              farFrom={(base) =>
                answer !== null && answer >= base * 2 && answer - base >= 3_000
              }
            />
            <Gauge
              name={m.cacheUse}
              color="var(--werft-color-series-1)"
              now={share}
              usual={usual.cache_read_share}
              top={1}
              words={wholePercent}
              farFrom={(base) => share !== null && share < base / 2}
            />
          </div>
          <p className={SMALL}>{m.usualNote(wholeNumber(usual.call_count))}</p>
        </>
      )}
    </Part>
  );
}

function Gauge({
  name,
  color,
  now,
  usual,
  top,
  words,
  farFrom,
}: {
  readonly name: string;
  readonly color: string;
  readonly now: number | null;
  readonly usual: number | null;
  /** A full bar; twice the usual without it. */
  readonly top?: number;
  readonly words: (value: number | null) => string;
  readonly farFrom: (usual: number) => boolean;
}) {
  const { m } = useCallsMessages();
  if (now === null || usual === null) return null;
  const full = Math.max(top ?? Math.max(now, usual * 2), Number.EPSILON);
  const at = (value: number) => `${Math.min(100, (value / full) * 100)}%`;
  return (
    <div className="grid grid-cols-[--spacing(17)_minmax(0,1fr)_--spacing(37)] items-center gap-3 text-caption leading-4 max-md:grid-cols-[--spacing(15)_minmax(0,1fr)_--spacing(33)] max-md:gap-2.5">
      <span>{name}</span>
      <span
        aria-hidden="true"
        className="relative h-2 rounded-full bg-chart-track"
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: at(now), background: color }}
        />
        <span
          className="-inset-y-1 absolute w-0.5 -translate-x-1/2 bg-foreground"
          style={{ left: at(usual) }}
        />
      </span>
      <span
        className={cn(
          "whitespace-nowrap text-right",
          farFrom(usual)
            ? "text-(color:--werft-tone-attention-fg)"
            : "text-muted-foreground",
        )}
      >
        {m.usually(words(now), words(usual))}
      </span>
    </div>
  );
}

const DAY = 24 * 60 * 60 * 1_000;

function NearCall({
  call,
  day,
  current,
  onOpen,
}: {
  readonly call: ModelCall;
  /** A time of the open call's day, which the others leave out. */
  readonly day: number;
  readonly current: boolean;
  readonly onOpen: () => void;
}) {
  const { m } = useCallsMessages();
  const at = Date.parse(call.ended_at);
  const sameDay = Math.floor(at / DAY) === Math.floor(day / DAY);
  const helper = m.helpers[call.kind];
  return (
    <button
      type="button"
      aria-current={current || undefined}
      onClick={onOpen}
      className={cn(
        LINE_BUTTON,
        "grid min-h-9 w-full grid-cols-[--spacing(18)_minmax(0,1fr)_auto_--spacing(14)] items-center gap-3 text-caption hover:bg-hover aria-[current]:bg-picked aria-[current]:font-medium max-md:min-h-11",
      )}
    >
      <span className="whitespace-nowrap text-subtle-foreground">
        {sameDay ? clockSeconds(at) : `${shortDate(at)} ${clock(at)}`}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 max-md:flex-col max-md:items-start max-md:gap-0">
        {helper === undefined ? (
          workOf(call.kind) === "session" ? (
            <CallWorkText call={call} />
          ) : (
            <span className="max-w-full truncate">{agentName(call, m)}</span>
          )
        ) : (
          <span className="max-w-full truncate">{helper}</span>
        )}
        <ModelName model={call.model} />
      </span>
      <ResultText result={call.result} />
      <span className="justify-self-end">
        <TookText call={call} />
      </span>
    </button>
  );
}

function Tokens({ detail }: { readonly detail: ModelCallDetailResponse }) {
  const { m } = useCallsMessages();
  const { call, cost_usd: cost, cost_estimated: estimated } = detail;
  const { tokens } = call;
  const total = tokens === null ? 0 : allTokens(tokens);
  return (
    <Part
      title={m.tokensAndCost}
      side={tokens === null ? null : m.tokens(wholeNumber(total))}
    >
      {tokens !== null && total > 0 ? (
        <span
          aria-hidden="true"
          className="flex h-2 gap-px overflow-hidden rounded-full"
        >
          {TOKEN_KINDS.map(({ kind, color }) =>
            tokens[kind] > 0 ? (
              <span
                key={kind}
                className="flex-none"
                style={{
                  width: `${(tokens[kind] / total) * 100}%`,
                  background: color,
                }}
              />
            ) : null,
          )}
        </span>
      ) : null}
      <table className="mt-2 w-full border-collapse text-control">
        <tbody>
          {TOKEN_KINDS.map(({ kind, color }) => (
            <tr key={kind}>
              <th scope="row" className="py-1.5 text-left font-normal">
                <span className="inline-flex items-center gap-2">
                  <Swatch color={color} />
                  {tokenName(m, kind)}
                </span>
              </th>
              <td className="py-1.5 text-right">
                {tokens === null ? "—" : wholeNumber(tokens[kind])}
              </td>
            </tr>
          ))}
          <tr className="border-t font-medium">
            <th scope="row" className="py-2.5 text-left font-medium">
              {m.cost}
              {estimated && cost !== null ? ` (${m.estimate})` : null}
            </th>
            <td className="py-2.5 text-right">
              {cost === null ? "—" : `$${Number(cost).toFixed(4)}`}
            </td>
          </tr>
        </tbody>
      </table>
      <p className={SMALL}>
        {call.session_id === null ? m.noTextConversation : m.noTextSession}
      </p>
    </Part>
  );
}
