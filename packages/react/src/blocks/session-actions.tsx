import type { ApiError } from "@werft-ai/client";
import type {
  CarriedTurnRefusal,
  PendingRequest,
  SessionDetail as SessionDetailData,
} from "@werft-ai/contracts";
import {
  ENDED_ADMISSION_STATES,
  MOVING_ADMISSION_STATES,
} from "@werft-ai/contracts/admission-sets";
import {
  Button,
  ConfirmDialog,
  cn,
  formatTimestamp,
  RequestPages,
  RequestStack,
  RowMenu,
  RowMenuItem,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import {
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ApprovalCard,
  ApprovalRow,
  Composer,
  QuestionCard,
  shortSessionId,
} from "../components/index.ts";
import { useMe } from "../me.ts";
import {
  type RecoveryChoice,
  type SessionControl,
  useAnswer,
  useRecoveryDecision,
  useSendMessage,
  useSessionControl,
} from "../sessions.ts";
import { useSlowPending } from "../slow-pending.ts";
import { useArrived } from "./arrived-request.ts";
import { noteRefusal, reasonCode } from "./note-refusal.ts";
import { type Outcome, OutcomeLine } from "./outcome-line.tsx";
import { PermissionRow, QuestionRow } from "./request-row.tsx";
import { requestTitle, waitedWords } from "./request-words.tsx";
import { SummaryQuestion } from "./summary-question.tsx";
import { inputNamesOf, useBlockText } from "./text.ts";

/**
 * What a reader can do to a session from these blocks: `control` is every
 * header command, a command's own name that command alone. `recover` is the
 * decisions a session waiting on recovery offers.
 */
export type SessionAction =
  | "answer"
  | "control"
  | "recover"
  | "send"
  | SessionControl["action"];

export interface SessionActionProps {
  /**
   * Why the reader may not take an action, by action. A named one is drawn
   * disabled with that reason. A host may withhold what the server still
   * takes, such as pause during a stop it has no use in.
   */
  readonly unavailable?: Partial<Record<SessionAction, string>> | undefined;
  /** The host's words for a command the server refused. */
  readonly refusal?: ((error: ApiError) => string) | undefined;
}

/**
 * A permission request as the full card, as one line of a list, or as a
 * list line under its session's name (`heading`), the answer at its end.
 * `composer` shows the requests, questions too, one at a time in one box on
 * the session's message box.
 */
export type ApprovalLayout = "card" | "row" | "summary" | "composer";

/**
 * Whether focus fell back to the page, as when its element was removed, or
 * sits where nobody sees it, as in a card hidden while its answer goes.
 */
export function focusLost(node: Element | null): boolean {
  const page = node?.ownerDocument;
  return (
    page !== undefined &&
    (page.activeElement === page.body ||
      page.activeElement?.closest("[hidden]") != null)
  );
}

// While another answer is on its way the buttons are off; the next card's
// folded input still takes focus.
function nextRequest(root: HTMLElement | null) {
  const shown = (selector: string) =>
    Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? []).find(
      (node) => node.closest("[hidden]") === null,
    );
  return (
    shown("li button:not(:disabled), li input:not(:disabled)") ??
    shown("li summary")
  );
}

/** The title of the section the list sits in, made able to take focus. */
function listTitle(root: HTMLElement | null) {
  const title = root?.closest("section")?.querySelector<HTMLElement>("h2, h3");
  if (title && !title.hasAttribute("tabindex")) title.tabIndex = -1;
  return title ?? undefined;
}

// The run an answer started is over; "the session continues" no longer holds.
const RUN_ENDED: ReadonlySet<SessionDetailData["status"]> = new Set([
  "idle",
  "failed",
  "stopped",
]);

function Reason({ text }: { readonly text: string }) {
  return <p className="m-0 text-muted-foreground text-body">{text}</p>;
}

// Refusals that read the same on any host; the rest are the host's words.
const SESSION_REFUSALS = [
  "REQUEST_EXPIRED",
  "REQUEST_STALE",
  "TURN_NOT_STARTED",
  "REVISION_CONFLICT",
  "PAUSE_COMMITTING",
  "SESSION_PAUSED",
  "SESSION_RESUMING",
  "SESSION_STOPPED",
  "SESSION_CLOSED",
  "RECOVERY_REQUIRED",
  "CHECKPOINT_UNAVAILABLE",
] as const;

// Somebody decided the request first: how, rather than only that it is over.
const DECIDED = [
  ["already_allowed", "request.alreadyAllowed"],
  ["already_allowed_session", "request.alreadyAllowedSession"],
  ["already_denied", "request.alreadyDenied"],
  ["already_answered", "request.alreadyAnswered"],
] as const;

// A command the server took whose parked turn a caller limit held back: the
// one line says both.
const CALLER_LIMITED = {
  repository: "session.callerLimited.repository",
  credential: "session.callerLimited.credential",
  mcp_server: "session.callerLimited.mcp_server",
  tool: "session.callerLimited.tool",
} as const satisfies Record<CarriedTurnRefusal["dimension"], string>;

function useHeldBack() {
  const { t } = useBlockText();
  return (
    key: "session.answer.sentRefused" | "session.control.sentRefused",
    refused: CarriedTurnRefusal,
  ) => t(key, { reason: t(CALLER_LIMITED[refused.dimension]) });
}

export function useRefusal(refusal: SessionActionProps["refusal"]) {
  const { t } = useBlockText();
  return (error: ApiError) => {
    const note = noteRefusal(error);
    if (note) return t(`session.refused.note.${note}`);
    if (
      error.code === "FORBIDDEN" &&
      reasonCode(error) === "requester_inactive"
    )
      return t("session.refused.requester_inactive");
    const decided = DECIDED.find(([how]) => how === reasonCode(error));
    if (error.code === "REQUEST_EXPIRED" && decided) return t(decided[1]);
    const code = SESSION_REFUSALS.find((known) => known === error.code);
    if (code) return t(`session.refused.${code}`);
    return refusal?.(error) ?? t("session.command.refused");
  };
}

type RecoveryKey = "abandon" | "retryRestore" | "startFresh";

const RECOVERY_TEXT = {
  abandon: {
    label: "session.recovery.abandon",
    hint: "session.recovery.abandon.hint",
  },
  retryRestore: {
    label: "session.recovery.retryRestore",
    hint: "session.recovery.retryRestore.hint",
  },
  startFresh: {
    label: "session.recovery.startFresh",
    hint: "session.recovery.startFresh.hint",
  },
} as const satisfies Record<RecoveryKey, { label: string; hint: string }>;

/**
 * The decisions a session waiting on a person offers whoever may write to it:
 * give up the turn whose outcome is unknown and resume, or, where no
 * checkpoint covers the context, go on without it. A restore given up on
 * offers its retry to whoever holds sessions:recover, and going on without
 * the checkpoint. The server judges who may press; a start_fresh it would
 * refuse over an unknown turn is not offered.
 * The outcome stays after the session moved on, as when the resume that
 * follows an abandon was refused.
 */
export function RecoveryDecisions({
  session,
  unknownTurnId,
  unavailable,
  refusal,
}: SessionActionProps & {
  readonly session: SessionDetailData;
  /** The earliest turn whose outcome is unknown, if any. */
  readonly unknownTurnId: string | null;
}) {
  const { t } = useBlockText();
  const decide = useRecoveryDecision(session.id);
  const mayRecover = useMe().data?.scopes.includes("sessions:recover") === true;
  const refused = useRefusal(refusal);
  const heldBack = useHeldBack();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const outcomeRef = useRef<HTMLOutputElement>(null);
  // Two presses in one tick, before the pending state is drawn, send one.
  const pressing = useRef(false);
  // The revision a decision was taken on: until the session is read past
  // it, the buttons drawn from it would decide a second time.
  const [decidedOn, setDecidedOn] = useState<number | null>(null);
  const hintIds = useId();
  const titleId = useId();
  // A server that lists what the session takes is believed; for an older one
  // it is read off the session's state.
  const taken = session.available_actions;
  const waiting =
    session.revision !== decidedOn &&
    // Stopped before its first answer, it goes on from its own notice.
    session.stopped_before_answer == null &&
    // Cut off after its last save, it goes on with the next message.
    session.continues_from_save == null &&
    (taken !== undefined || session.admission_state === "recovery_required");
  const restoreGivenUp =
    taken?.includes("retry_restore") ??
    (session.attention?.code === "RESTORE_FAILED" &&
      session.attention.retry_at === null);
  const freshOffered =
    taken?.includes("start_fresh") ??
    ((session.attention?.code === "CONTEXT_GAP" && unknownTurnId === null) ||
      (restoreGivenUp &&
        (session.start_fresh_available ?? unknownTurnId === null)));
  const abandonOffered = taken?.includes("abandon") ?? true;
  const choices: readonly {
    readonly key: RecoveryKey;
    readonly choice: RecoveryChoice;
  }[] = waiting
    ? [
        ...(unknownTurnId === null || !abandonOffered
          ? []
          : [
              {
                key: "abandon" as const,
                choice: {
                  decision: "abandon" as const,
                  turnId: unknownTurnId,
                  revision: session.revision,
                },
              },
            ]),
        ...(restoreGivenUp && mayRecover
          ? [
              {
                key: "retryRestore" as const,
                choice: {
                  decision: "retry_restore" as const,
                  revision: session.revision,
                },
              },
            ]
          : []),
        ...(freshOffered
          ? [
              {
                key: "startFresh" as const,
                choice: {
                  decision: "start_fresh" as const,
                  revision: session.revision,
                },
              },
            ]
          : []),
      ]
    : [];
  const shown = choices.length;

  // The pressed button goes with the state it decided: the line that says
  // what happened takes the keyboard. A session that never offered one
  // leaves the keyboard alone.
  const drawn = useRef(false);
  useLayoutEffect(() => {
    if (shown > 0) {
      drawn.current = true;
      return;
    }
    if (drawn.current && focusLost(outcomeRef.current)) {
      outcomeRef.current?.focus();
    }
    drawn.current = false;
  }, [shown]);

  // A credential that may not send has nothing to press.
  if ((unavailable?.send ?? unavailable?.recover) !== undefined) return null;

  const press = (choice: RecoveryChoice) => {
    if (pressing.current) return;
    pressing.current = true;
    setOutcome(null);
    decide.mutate(choice, {
      onSuccess: (response) => {
        setDecidedOn(choice.revision);
        setOutcome(
          "refused" in response && response.refused !== undefined
            ? {
                kind: "error",
                text: heldBack("session.control.sentRefused", response.refused),
              }
            : { kind: "notice", text: t("session.control.sent") },
        );
      },
      onError: (error) => setOutcome({ kind: "error", text: refused(error) }),
      onSettled: () => {
        pressing.current = false;
      },
    });
  };

  return (
    <>
      {shown === 0 ? null : (
        <div
          data-slot="recovery-decisions"
          {...(unknownTurnId === null
            ? undefined
            : { role: "group", "aria-labelledby": titleId })}
          className="flex flex-col gap-3 rounded-control border border-[var(--werft-tone-attention-border)] bg-card px-3 py-3"
        >
          {unknownTurnId === null ? null : (
            <div className="flex flex-col gap-1">
              <p id={titleId} className="m-0 font-medium text-control">
                {t("session.recovery.unknown")}
              </p>
              <Text variant="meta">{t("session.recovery.unknown.hint")}</Text>
            </div>
          )}
          {choices.map(({ key, choice }, index) => {
            const hintId = `${hintIds}-${key}`;
            return (
              <div
                key={key}
                className="flex flex-col items-start gap-1 md:flex-row md:items-center md:gap-3"
              >
                <Button
                  type="button"
                  size="sm"
                  variant={index === 0 ? "default" : "outline"}
                  className="max-w-full shrink-0 whitespace-normal text-start"
                  disabled={decide.isPending}
                  aria-describedby={hintId}
                  onClick={() => press(choice)}
                >
                  {t(RECOVERY_TEXT[key].label)}
                </Button>
                <Text id={hintId} variant="meta">
                  {t(RECOVERY_TEXT[key].hint)}
                </Text>
              </div>
            );
          })}
        </div>
      )}
      <OutcomeLine
        ref={outcomeRef}
        outcome={outcome}
        className={outcome === null ? "sr-only" : undefined}
      />
    </>
  );
}

const NO_REQUESTS: readonly PendingRequest[] = [];

/** The session's open requests, each answerable where it is drawn. */
export function PendingAnswers({
  sessionId,
  items,
  unavailable,
  refusal,
  onAnswered,
  showEmpty = true,
  subject,
  answerable = true,
  layout = "card",
  framedQuestions = true,
  heading,
  meta,
  announceSent = true,
  status,
  continueIn = "session",
  title,
  typed = false,
  joined = true,
}: SessionActionProps & {
  readonly sessionId: string;
  readonly items: readonly PendingRequest[];
  /** The session's work status: the sent notice leaves once its run ends. */
  readonly status?: SessionDetailData["status"] | undefined;
  /** False when the reader only sees the session and may not answer for it. */
  readonly answerable?: boolean;
  readonly onAnswered?: () => void;
  readonly showEmpty?: boolean;
  /** What each request belongs to, drawn on its card's title line. */
  readonly subject?: ReactNode;
  /** How a permission request is drawn; a question is always a card. */
  readonly layout?: ApprovalLayout | undefined;
  /** False in a box that says itself whose answer is waited for. */
  readonly framedQuestions?: boolean;
  /** The session as the summary layout's first line names it. */
  readonly heading?: ReactNode;
  /** The summary layout's second line for a request, such as its wait. */
  readonly meta?: ((request: PendingRequest) => ReactNode) | undefined;
  /** False when the host says an answer went, as the inbox's heading does. */
  readonly announceSent?: boolean;
  /**
   * Where the work goes on once a parked group lapses: the Slack thread a
   * session asked from Slack has, or else its session.
   */
  readonly continueIn?: "thread" | "session";
  /**
   * Makes the list a section under a title for screen readers. The title is
   * there while a request is listed, an answer's line is not yet cleared, or
   * the keyboard that line handed it is still on it.
   */
  readonly title?: {
    readonly id: string;
    readonly ref?: Ref<HTMLHeadingElement>;
    readonly text: string;
  };
  /** `composer`: the message box takes an answer of the reader's own. */
  readonly typed?: boolean;
  /** `composer`: a message box stands right under the requests. */
  readonly joined?: boolean;
}) {
  const { t, locale } = useBlockText();
  const summary = layout === "summary";
  const stacked = layout === "composer";
  const arrived = useArrived(stacked ? items : NO_REQUESTS);
  // The one in view, of several; once it goes, the one that takes its place.
  const [viewed, setViewed] = useState<{ id: string; at: number } | null>(null);
  const viewedAt = (() => {
    const found = items.findIndex((one) => one.request_id === viewed?.id);
    return found >= 0
      ? found
      : Math.max(0, Math.min(viewed?.at ?? 0, items.length - 1));
  })();
  const view = (at: number) => {
    const request = items[at];
    if (stacked && request) setViewed({ id: request.request_id, at });
  };
  const [titleHeld, setTitleHeld] = useState(false);
  const Approval = layout === "card" ? ApprovalCard : ApprovalRow;
  const short = shortSessionId(sessionId);
  // A summary line always names its session, given a heading or not.
  const lineHeading = heading ?? subject ?? short;
  const answer = useAnswer(sessionId);
  const waiting = useSlowPending(answer.isPending);
  const refused = useRefusal(refusal);
  const heldBack = useHeldBack();
  const [outcome, setOutcome] = useState<
    | (Outcome & {
        readonly requestId: string;
        /** The requests listed when the answer went. */
        readonly listed: ReadonlySet<string>;
      })
    | null
  >(null);
  const notAnswerer = t("session.answer.notAnswerer");
  // A request can be the reader's to answer when the session's others are
  // not: a private channel's member takes one whose requester left.
  const reasonFor = (request: PendingRequest) =>
    unavailable?.answer ??
    ((request.answerable ?? answerable) ? undefined : notAnswerer);
  // Said once above the list when it holds for every request; with none
  // waiting there is nothing to be kept from.
  const reason =
    items.length > 0 &&
    items.every((request) => reasonFor(request) !== undefined)
      ? (unavailable?.answer ?? notAnswerer)
      : undefined;
  // A list line has no room above it; why the reader may not answer joins
  // the line instead.
  const metaFor = (request: PendingRequest) => {
    const lead = meta?.(request);
    const why = reasonFor(request);
    if (why === undefined) return lead;
    return lead === undefined ? (
      why
    ) : (
      <>
        {lead}
        <span aria-hidden="true"> · </span>
        {why}
      </>
    );
  };
  const busyId = answer.isPending ? answer.variables?.request_id : undefined;
  const listRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLOutputElement>(null);
  // The request just answered, whose card may still hold the keyboard.
  const answered = useRef<string | null>(null);
  // The answered request leaves the list as its answer goes. Its card stays,
  // hidden, until the answer settles: a refused one comes back as it was
  // left, the refusal on it.
  const sentRequest = useRef<PendingRequest | null>(null);
  const goingId = sentRequest.current?.request_id;
  const going =
    goingId !== undefined &&
    answer.variables?.request_id === goingId &&
    // Refused, it stays for one render more: the list that brings it back
    // may come a render after the refusal does.
    (answer.isPending || answer.isError) &&
    !items.some((request) => request.request_id === goingId)
      ? sentRequest.current
      : null;
  useLayoutEffect(() => {
    if (answer.isError) sentRequest.current = null;
  }, [answer.isError]);
  // First, where a list's dividers do not reach it.
  const drawnItems = going === null ? items : [going, ...items];
  // The request whose refused answer brought its card back, and the control
  // the answer was sent from.
  const returned = useRef<{ id: string; from: Element | null } | null>(null);

  // An answered card leaves with the next read and takes focus with it:
  // hand the keyboard to the next request, or to the notice when none is left.
  useLayoutEffect(() => {
    const id = answered.current;
    if (id === null || items.some((request) => request.request_id === id)) {
      return;
    }
    if (!focusLost(listRef.current)) {
      answered.current = null;
      return;
    }
    const root = listRef.current;
    // The other cards' buttons are off until the answer settles; the
    // keyboard goes on to them then.
    if (busyId !== undefined && items.length > 0 && !nextRequest(root)) return;
    answered.current = null;
    const next =
      nextRequest(root) ??
      // The box under the requests is where the reader goes on.
      (stacked
        ? root
            ?.closest("[data-slot=chat-foot]")
            ?.querySelector<HTMLElement>("textarea:not(:disabled)")
        : null) ??
      (announceSent
        ? noticeRef.current
        : // The notice line stays empty when the host announces the answer
          // elsewhere; only lapsed requests are left, so their visible
          // expiry notice takes the keyboard.
          Array.from(
            root?.querySelectorAll<HTMLElement>("li [tabindex='-1']") ?? [],
          ).find((notice) => notice.closest("[hidden]") === null));
    next?.focus();
  }, [items, announceSent, busyId, stacked]);

  // The keyboard goes back to a refused answer's card, where its refusal is.
  useLayoutEffect(() => {
    const back = returned.current;
    const root = listRef.current;
    if (back === null || root === null) return;
    const card = Array.from(
      root.querySelectorAll<HTMLElement>("li[data-request]"),
    ).find((line) => line.dataset.request === back.id);
    if (card === undefined || card.hidden) return;
    returned.current = null;
    const active = root.ownerDocument.activeElement;
    if (active !== null && card.contains(active)) return;
    // Not when the keyboard has gone on to a control outside the list; a
    // heading or notice it was handed to while the card was away is fine.
    const handed =
      active !== null &&
      (root.contains(active) || active.getAttribute("tabindex") === "-1");
    if (!focusLost(root) && !handed) return;
    const from =
      back.from instanceof HTMLElement && card.contains(back.from)
        ? back.from
        : nextRequest(card);
    from?.focus();
  });

  // The sent notice holds until the run it started ends or a new request
  // comes; an error stays on its card.
  const passed =
    outcome?.kind === "notice" &&
    ((status !== undefined && RUN_ENDED.has(status)) ||
      items.some((request) => !outcome.listed.has(request.request_id)));
  // After the effect above, which may have handed the notice the keyboard.
  useLayoutEffect(() => {
    if (!passed) return;
    const notice = noticeRef.current;
    const held =
      notice !== null && notice.ownerDocument.activeElement === notice;
    setOutcome(null);
    if (!held) return;
    const root = listRef.current;
    (nextRequest(root) ?? listTitle(root))?.focus();
  }, [passed]);

  const send = (body: Parameters<typeof answer.mutate>[0]) => {
    // The buttons are off while an answer is on its way; a second press
    // that beats the render must not send twice.
    if (answer.isPending) return;
    setOutcome(null);
    // Marked before the request: an event can take the card away before
    // the answer's receipt comes back.
    answered.current = body.request_id;
    returned.current = null;
    sentRequest.current =
      items.find((request) => request.request_id === body.request_id) ?? null;
    view(items.findIndex((request) => request.request_id === body.request_id));
    const from = listRef.current?.ownerDocument.activeElement ?? null;
    const listed = new Set(items.map((request) => request.request_id));
    answer.mutate(body, {
      onSuccess: (response) => {
        setOutcome(
          response.refused === undefined
            ? {
                kind: "notice",
                requestId: body.request_id,
                listed,
                text: t("session.answer.sent"),
              }
            : // Shown whether or not the host announces a sent answer.
              {
                kind: "error",
                requestId: body.request_id,
                listed,
                text: heldBack("session.answer.sentRefused", response.refused),
              },
        );
        onAnswered?.();
      },
      onError: (error) => {
        answered.current = null;
        returned.current = { id: body.request_id, from };
        setViewed({
          id: body.request_id,
          at: Math.max(
            0,
            items.findIndex((one) => one.request_id === body.request_id),
          ),
        });
        setOutcome({
          kind: "error",
          requestId: body.request_id,
          listed,
          text: refused(error),
        });
      },
    });
  };
  // A hidden card says nothing; the notice line does while it is away.
  const errorFor = (request: PendingRequest) =>
    outcome?.kind === "error" &&
    outcome.requestId === request.request_id &&
    request !== going
      ? outcome.text
      : undefined;
  // One that lapsed while its session stays paused on it still takes an
  // answer, and says so where its deadline was.
  const expiresFor = (request: PendingRequest) => (at: string) =>
    request.expired === true
      ? t("session.pending.expiredHeld")
      : t("session.pending.expires", { at });
  const waited = (minutes: number) => waitedWords(t, minutes);
  // A parked group expires together, at its earliest.
  const parkedUntil = items
    .filter((request) => request.state === "parked" && !request.expired)
    .map((request) => request.expires_at)
    .sort()[0];
  const goOn = t(
    continueIn === "thread"
      ? "session.pending.continueThread"
      : "session.pending.continueSession",
  );
  // A parked request lapses into a denial the task carries on with only
  // where the server says so (a park that left the session running);
  // elsewhere the session stays paused.
  const carriesOn = (request: PendingRequest) =>
    request.on_expiry === "carry_on";
  const parkHeld = items.some(
    (request) => request.state === "parked" && !carriesOn(request),
  );
  const expiredFor = (request: PendingRequest) =>
    request.state !== "parked"
      ? t("session.pending.expired")
      : carriesOn(request)
        ? t("session.pending.parkExpired", { continue: goOn })
        : t("session.pending.parkExpiredHeld");
  const question = (
    request: Extract<PendingRequest, { kind: "question" }>,
    variant: "card" | "plain",
  ) => (
    <QuestionCard
      variant={variant}
      request={request}
      locale={locale}
      pending={busyId === request.request_id}
      disabled={reasonFor(request) !== undefined || busyId !== undefined}
      error={errorFor(request)}
      messages={{
        title: t("session.pending.question"),
        expires: expiresFor(request),
        expired: expiredFor(request),
        waited,
        freeText: t("session.answer.freeText"),
        answerDirect: t("session.answer.direct"),
        unanswered: t("session.answer.unanswered"),
        submit: t("session.answer.submit"),
      }}
      onSubmit={(answers) =>
        send({
          request_id: request.request_id,
          kind: "question",
          answers,
        })
      }
    />
  );
  const allow =
    (request: PendingRequest) =>
    (forSession = false) =>
      send({
        request_id: request.request_id,
        kind: "permission",
        action: "allow",
        ...(forSession ? { remember: "session" as const } : {}),
      });
  const deny = (request: PendingRequest) => () =>
    send({
      request_id: request.request_id,
      kind: "permission",
      action: "deny",
    });
  const stackedRow = (request: PendingRequest) => {
    const shared = {
      pending: busyId === request.request_id,
      blocked: busyId !== undefined,
      readOnly: reasonFor(request) !== undefined,
      // Said once above the box when it holds for every request.
      reason: reason === undefined ? reasonFor(request) : undefined,
      error: errorFor(request),
      expiredText: expiredFor(request),
    };
    return request.kind === "permission" ? (
      <PermissionRow
        {...shared}
        request={request}
        onAllow={allow(request)}
        onDeny={deny(request)}
      />
    ) : (
      <QuestionRow
        {...shared}
        request={request}
        typed={typed}
        onSubmit={(answers) =>
          send({ request_id: request.request_id, kind: "question", answers })
        }
      />
    );
  };
  // An error shows on its card; once the card is gone, it shows here.
  const shownHere =
    outcome !== null &&
    (outcome.kind === "notice"
      ? announceSent && !passed
      : !items.some((request) => request.request_id === outcome.requestId));

  const list = (
    <div
      ref={listRef}
      data-slot="pending-answers"
      className={cn("flex flex-col", summary ? null : "gap-2")}
    >
      <OutcomeLine
        ref={noticeRef}
        outcome={
          shownHere
            ? outcome
            : waiting
              ? { kind: "notice", text: t("session.wait.queued") }
              : null
        }
        // In a list line an empty notice must not open a gap.
        className={
          summary
            ? "px-[var(--werft-row-padding-x)] [&:not(:empty)]:pt-[var(--werft-row-padding-y)]"
            : // The row that went says it was answered; the words are for whom
              // cannot see that, and for the keyboard when it lands here.
              stacked && shownHere && outcome?.kind === "notice"
              ? "not-focus:sr-only"
              : undefined
        }
      />
      <output className="sr-only">
        {arrived === undefined
          ? null
          : t("request.arrived", { request: requestTitle(t, arrived).text })}
      </output>
      {reason === undefined || summary ? null : <Reason text={reason} />}
      {parkedUntil === undefined || summary ? null : (
        <Reason
          text={
            parkHeld
              ? t("session.pending.parkedHeld", {
                  at: formatTimestamp(parkedUntil, locale),
                })
              : t("session.pending.parked", {
                  at: formatTimestamp(parkedUntil, locale),
                  continue: goOn,
                })
          }
        />
      )}
      {items.length === 0 && showEmpty ? (
        <p className="m-0 text-muted-foreground text-body">
          {t("session.pending.empty")}
        </p>
      ) : null}
      {drawnItems.length === 0 ? null : stacked ? (
        <RequestStack
          hidden={items.length === 0}
          joined={joined}
          pages={
            items.length > 1 ? (
              <RequestPages
                label={t("request.waiting", { count: items.length })}
                at={viewedAt + 1}
                total={items.length}
                previousLabel={t("request.previous")}
                nextLabel={t("request.next")}
                onMove={(at) => view(at - 1)}
              />
            ) : undefined
          }
        >
          <ul className="m-0 flex list-none flex-col p-0">
            {drawnItems
              .filter(
                (request) => request === going || request === items[viewedAt],
              )
              .map((request) => (
                <li
                  key={request.request_id}
                  data-request={request.request_id}
                  hidden={request === going}
                >
                  {stackedRow(request)}
                </li>
              ))}
          </ul>
        </RequestStack>
      ) : (
        <ul
          className={cn(
            "m-0 flex list-none flex-col p-0",
            summary ? "divide-y" : "gap-2",
          )}
        >
          {drawnItems.map((request) => (
            <li
              key={request.request_id}
              data-request={request.request_id}
              hidden={request === going}
            >
              {reason !== undefined ||
              summary ||
              reasonFor(request) === undefined ? null : (
                <p className="m-0 mb-2 text-muted-foreground text-body">
                  {notAnswerer}
                </p>
              )}
              {request.kind === "permission" ? (
                <Approval
                  request={request}
                  subject={subject}
                  {...(summary
                    ? { heading: lineHeading, meta: metaFor(request) }
                    : undefined)}
                  locale={locale}
                  pending={busyId === request.request_id}
                  disabled={
                    reasonFor(request) !== undefined || busyId !== undefined
                  }
                  error={errorFor(request)}
                  messages={{
                    title: (tool) => t("session.pending.permission", { tool }),
                    heading: t("session.pending.approval"),
                    summary: (verb) => t(verb.key, verb.params),
                    toAgent: t("session.pending.toAgent"),
                    classifier: {
                      blocked: t("session.pending.classifierBlocked"),
                      unavailable: t("session.pending.classifierUnavailable"),
                      reason: (reason) =>
                        t("session.pending.classifierReason", { reason }),
                      unavailableReason: t(
                        "session.pending.classifierUnavailableReason",
                      ),
                      once: t("session.pending.classifierOnce"),
                    },
                    input: t("session.answer.input"),
                    inputNames: inputNamesOf(t),
                    expires: expiresFor(request),
                    expired: expiredFor(request),
                    waited,
                    allow: t("session.answer.allow"),
                    deny: t("session.answer.deny"),
                    allowName: (tool) =>
                      t("session.answer.allowFor", { tool, session: short }),
                    denyName: (tool) =>
                      t("session.answer.denyFor", { tool, session: short }),
                  }}
                  onAllow={() => allow(request)()}
                  onDeny={deny(request)}
                />
              ) : summary ? (
                <SummaryQuestion
                  request={request}
                  heading={lineHeading}
                  badge={t("session.pending.question")}
                  meta={metaFor(request)}
                  messages={{
                    open: t("session.answer.open"),
                    expires: expiresFor(request)(
                      formatTimestamp(request.expires_at, locale),
                    ),
                    expired: expiredFor(request),
                  }}
                >
                  {question(request, "plain")}
                </SummaryQuestion>
              ) : (
                <>
                  {subject === undefined ? null : (
                    // QuestionCard has no title-line slot yet.
                    <p className="m-0 mb-2 text-caption">{subject}</p>
                  )}
                  {question(request, framedQuestions ? "card" : "plain")}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  if (title === undefined) return list;
  // `outcome`, not `shownHere`: the render in which a notice passes must still
  // hold the title the effect hands the keyboard to.
  const titled = items.length > 0 || outcome !== null || titleHeld;
  return (
    <section
      aria-labelledby={titled ? title.id : undefined}
      className="flex flex-col"
    >
      {titled ? (
        <h2
          id={title.id}
          ref={title.ref}
          tabIndex={-1}
          className="sr-only"
          onFocus={() => setTitleHeld(true)}
          onBlur={(event) => {
            // A window losing focus blurs a title the keyboard is still on.
            const heading = event.currentTarget;
            if (heading.ownerDocument.activeElement !== heading) {
              setTitleHeld(false);
            }
          }}
        >
          {title.text}
        </h2>
      ) : null}
      {list}
    </section>
  );
}

/** The commands with a button; stopping the running turn is the composer's. */
type ControlAction = Exclude<SessionControl["action"], "interrupt">;

const CONTROL_ACTIONS = ["pause", "resume", "restart", "terminate"] as const;

/** What each admission state takes, for a server that does not say. */
const ACTIONS_BY_ADMISSION: Partial<
  Record<SessionDetailData["admission_state"], readonly ControlAction[]>
> = {
  active: ["pause", "restart", "terminate"],
  pausing: ["resume", "terminate"],
  // A restart leaves it paused: the new context starts with the resume.
  paused: ["resume", "restart", "terminate"],
  resuming: ["terminate"],
  recovery_required: ["terminate"],
  closing: ["terminate"],
  stopped: ["resume", "restart"],
};

/** The commands the session takes now; recovery has its own screen. */
function actionsFor(session: SessionDetailData): readonly ControlAction[] {
  const taken = session.available_actions;
  if (taken) return CONTROL_ACTIONS.filter((action) => taken.includes(action));
  // An admin's stop is not resumed or restarted: only a new session goes on.
  if (session.admin_termination) return [];
  return ACTIONS_BY_ADMISSION[session.admission_state] ?? [];
}

function commandFor(
  action: ControlAction,
  session: SessionDetailData,
  // The admission a terminate's dialog was opened on, when it was.
  decidedOn: SessionDetailData["admission_state"] = session.admission_state,
): SessionControl {
  const expected_revision = session.revision;
  if (action === "restart") return { action };
  if (action !== "terminate") return { action, body: { expected_revision } };
  return {
    action,
    body: { expected_revision, expected_admission_state: decidedOn },
  };
}

export interface SessionControlsProps extends SessionActionProps {
  readonly session: SessionDetailData;
  /** The session was started over: the chat has a line of it now. */
  readonly onRestarted?: () => void;
  /** What else its end stops, said after what an end does. */
  readonly endsToo?: string | undefined;
  /** Drawn before the commands, on their line. */
  readonly lead?: ReactNode;
  /**
   * In the session's head: the one of pause and resume it takes now is a
   * button, and the others are in the ⋯ menu with the host's. Absent, all of
   * them are buttons.
   */
  readonly head?:
    | {
        readonly menu: SessionHostMenu | undefined;
        /** For a reader who may do nothing to the session: the host's alone. */
        readonly hostOnly?: boolean;
      }
    | undefined;
}

/**
 * The host's items in the ⋯ menu of a session's head. `close` closes the menu
 * and returns its button, for a dialog the item opens to focus on close.
 */
export interface SessionHostMenu {
  /** Among the session's commands, ahead of the one that ends it. */
  readonly beforeEnd?: SessionMenuItems | undefined;
  readonly items?: SessionMenuItems | undefined;
  /** An admin's, under a line of their own. */
  readonly adminItems?: SessionMenuItems | undefined;
}
type MenuClose = () => HTMLButtonElement | null;
type SessionMenuItems = (close: MenuClose) => ReactNode;

const HEAD_ACTIONS: readonly ControlAction[] = ["pause", "resume"];

/** The session's commands, each with its label. */
export function SessionControls({
  session,
  lead,
  head,
  unavailable,
  refusal,
  onRestarted,
  endsToo,
}: SessionControlsProps) {
  const { t } = useBlockText();
  const control = useSessionControl(session.id);
  const refused = useRefusal(refusal);
  const heldBack = useHeldBack();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // What the terminate dialog was opened on: a session that moves while it is
  // open is refused, not closed on a state its reader did not see. Not a
  // remount per session: a command still in flight keeps its button held and
  // its answer.
  const [confirmingFor, setConfirmingFor] = useState<{
    id: string;
    on: typeof session.admission_state;
  } | null>(null);
  const confirming = confirmingFor?.id === session.id;
  const confirmingOn = confirmingFor?.on ?? session.admission_state;
  const reason = unavailable?.control;
  const taken = head?.hostOnly ? [] : actionsFor(session);
  const actions = head
    ? taken.filter((action) => HEAD_ACTIONS.includes(action))
    : taken;
  const inMenu = taken.filter((action) => !actions.includes(action));
  const actionSet = actions.join(" ");
  const groupRef = useRef<HTMLDivElement>(null);
  const outcomeRef = useRef<HTMLOutputElement>(null);
  // The commands drawn when one ran; a pause swaps its button for resume.
  const ranOn = useRef<string | null>(null);
  // Focus sits on the outcome line only until a command other than
  // terminate is drawn again.
  const parked = useRef(false);
  const moving = MOVING_ADMISSION_STATES.includes(session.admission_state);

  // A command's button may leave with the new state, taking focus with it:
  // hand the keyboard to what the session takes now, until the state the
  // command made has settled or the command was refused. Never to terminate:
  // while resuming it is the only button, and Enter would open its dialog.
  useLayoutEffect(() => {
    if (ranOn.current === null) return;
    const line = outcomeRef.current;
    if (
      focusLost(line) ||
      (parked.current && line?.ownerDocument.activeElement === line)
    ) {
      const next = groupRef.current?.querySelector<HTMLElement>(
        "button:not(:disabled):not([data-action='terminate']):not([data-action='restart'])",
      );
      if (next) {
        next.focus();
        parked.current = false;
      } else if (!parked.current) {
        line?.focus();
        parked.current = true;
      }
    }
    if (
      control.isError ||
      (control.isSuccess && actionSet !== ranOn.current && !moving)
    ) {
      ranOn.current = null;
      parked.current = false;
    }
  }, [actionSet, control.isError, control.isSuccess, moving]);

  // The confirm dialog gives focus back to what was focused last outside it,
  // and the terminate button that opened it may be gone by now; the outcome
  // line stays.
  const settle = (next: Outcome) => {
    if (confirming) outcomeRef.current?.focus();
    setConfirmingFor(null);
    setOutcome(next);
  };

  // Another session on the screen closes a dialog opened on this one.
  useEffect(() => {
    setConfirmingFor((open) => (open && open.id !== session.id ? null : open));
  }, [session.id]);

  const run = (action: ControlAction) => {
    setOutcome(null);
    ranOn.current = actionSet;
    control.mutate(commandFor(action, session, confirmingOn), {
      onSuccess: (response) => {
        if (action === "restart") onRestarted?.();
        settle(
          "refused" in response && response.refused !== undefined
            ? {
                kind: "error",
                text: heldBack("session.control.sentRefused", response.refused),
              }
            : {
                kind: "notice",
                // A restart is done when it answers; the others are asked.
                text: t(
                  action === "restart"
                    ? "session.control.restart.done"
                    : "session.control.sent",
                ),
              },
        );
      },
      onError: (error) => settle({ kind: "error", text: refused(error) }),
    });
  };

  const choose = (action: ControlAction) => {
    if (action === "terminate") {
      setConfirmingFor({ id: session.id, on: session.admission_state });
    } else run(action);
  };

  const buttons = actions.map((action) => {
    const why = unavailable?.[action] ?? reason;
    const label = t(`session.control.${action}`);
    const button = (
      <Button
        type="button"
        data-action={action}
        variant="outline"
        // Not `disabled`: Chrome takes focus off a disabled button, and the
        // keyboard would lose its place while a command runs; a withheld one
        // still takes hover and focus to say why.
        aria-disabled={why !== undefined || control.isPending || undefined}
        size="sm"
        className={cn(
          "aria-disabled:opacity-50",
          action === "terminate" && "text-destructive hover:text-destructive",
        )}
        once={true}
        onClick={() => {
          if (why === undefined && !control.isPending) choose(action);
        }}
      >
        {label}
      </Button>
    );
    // One tree either way, so a reason that clears keeps the focus.
    return (
      <Tooltip key={action} {...(why === undefined && { open: false })}>
        <TooltipTrigger asChild={true}>{button}</TooltipTrigger>
        <TooltipContent side="top">{why}</TooltipContent>
      </Tooltip>
    );
  });
  const group = (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form fields, these are commands named by aria-label
    <div
      ref={groupRef}
      role="group"
      aria-label={t("session.controls.title")}
      data-slot="session-controls"
      className="flex flex-wrap gap-2"
    >
      {buttons}
    </div>
  );
  const { beforeEnd, items, adminItems } = head?.menu ?? {};
  const own = inMenu.length > 0 || beforeEnd || items;
  const command = (action: ControlAction, close: MenuClose) => (
    <RowMenuItem
      key={action}
      tone={action === "terminate" ? "danger" : undefined}
      reason={unavailable?.[action] ?? reason}
      onSelect={() => {
        close()?.focus();
        choose(action);
      }}
    >
      {t(`session.control.${action}`)}
    </RowMenuItem>
  );
  const menu =
    head && (own || adminItems) ? (
      <RowMenu label={t("session.menu")} disabled={control.isPending}>
        {(close) => (
          <>
            {inMenu
              .filter((action) => action !== "terminate")
              .map((action) => command(action, close))}
            {beforeEnd?.(close)}
            {inMenu.includes("terminate") ? command("terminate", close) : null}
            {items?.(close)}
            {adminItems && own ? <hr className="-mx-1 my-1 border-t" /> : null}
            {adminItems?.(close)}
          </>
        )}
      </RowMenu>
    ) : null;

  return (
    <>
      <div className="flex min-w-0 flex-col items-start gap-1">
        <div className="flex flex-wrap items-center gap-2 self-stretch">
          {lead}
          {actions.length === 0 ? null : group}
          {menu}
        </div>
        {/* No say in the width: a long outcome would widen the panel's
            column right after a press. In the head the state itself tells a
            command that was taken, so only a refusal is drawn. */}
        <OutcomeLine
          ref={outcomeRef}
          outcome={outcome}
          className={
            head === undefined
              ? "w-0 min-w-full"
              : outcome?.kind === "error"
                ? "max-w-64"
                : "not-focus:sr-only"
          }
        />
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!control.isPending && !open) setConfirmingFor(null);
        }}
        title={t("session.control.terminate.title")}
        consequence={[t("session.control.terminate.consequence"), endsToo]}
        confirmLabel={t("session.control.terminate.confirm")}
        cancelLabel={t("session.control.cancel")}
        tone="danger"
        role="alertdialog"
        busy={control.isPending}
        onConfirm={() => run("terminate")}
      />
    </>
  );
}

export function SessionComposer({
  session,
  unavailable,
  refusal,
  draft,
  onDraftChange,
  waitsAfterDrain = false,
  startsOver = false,
  question,
  joined = false,
}: SessionActionProps & {
  /** The question that waits: what is typed is its answer, not a message. */
  readonly question?: Extract<PendingRequest, { kind: "question" }> | undefined;
  /** What waits for an answer stands right on the box. */
  readonly joined?: boolean;
  readonly session: SessionDetailData;
  /** Drawn to send again the request a stopped session never answered. */
  readonly startsOver?: boolean;
  readonly draft?: string;
  readonly onDraftChange?: Dispatch<SetStateAction<string>>;
  /** Server shutdowns cut its last turn and nothing carried it on. */
  readonly waitsAfterDrain?: boolean;
}) {
  const { t } = useBlockText();
  const send = useSendMessage(session.id);
  const decide = useRecoveryDecision(session.id);
  const answer = useAnswer(session.id);
  const waits = question?.questions[0];
  const sending = decide.isPending || send.isPending || answer.isPending;
  const failure = decide.error ?? answer.error ?? send.error;
  const waiting = useSlowPending(sending);
  const refused = useRefusal(refusal);
  const [notice, setNotice] = useState<Outcome | null>(null);
  // A session parked for a person's answer still takes messages: they run
  // once the answer carries its work on.
  const parked = session.pause_reason === "awaiting_input";
  const inactive =
    !startsOver &&
    !(
      session.available_actions?.includes("message") ??
      (session.admission_state === "active" || parked)
    );
  const reason =
    unavailable?.send ??
    (session.admin_termination
      ? t("session.composer.adminStopped")
      : inactive
        ? t(
            session.admission_state === "closed"
              ? "session.composer.closed"
              : ENDED_ADMISSION_STATES.includes(session.admission_state)
                ? "session.composer.inactive"
                : "session.composer.held",
          )
        : undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  // The button that asked for this composer is gone: the keyboard goes to
  // the request it filled in.
  const asked = useRef(startsOver);
  useEffect(() => {
    if (asked.current) rootRef.current?.querySelector("textarea")?.focus();
  }, []);
  const noticeRef = useRef<HTMLOutputElement>(null);
  const control = useSessionControl(session.id);
  const turnId = session.current_turn_id;
  const stop =
    session.admission_state === "active" &&
    turnId !== null &&
    unavailable?.control === undefined &&
    unavailable?.interrupt === undefined
      ? {
          label: t("session.control.interrupt"),
          pending: control.isPending,
          onStop: () => {
            setNotice(null);
            control.mutate(
              { action: "interrupt", body: { target_turn_id: turnId } },
              {
                onSuccess: () =>
                  setNotice({
                    kind: "notice",
                    text: t("session.control.sent"),
                  }),
                onError: (error) =>
                  setNotice({ kind: "error", text: refused(error) }),
              },
            );
          },
        }
      : undefined;

  // The send button turns off while sending and Chrome drops focus to the
  // page: give it back to the field, or to the notice if the field is off.
  // Not when the reader pointed or tabbed elsewhere meanwhile, even at blank
  // page, which leaves focus on <body> just the same.
  const keepFocus = async (sending: Promise<void>) => {
    const root = rootRef.current;
    const page = root?.ownerDocument;
    let movedOn = false;
    const away = (event: Event) => {
      if (!root?.contains(event.target as Node)) movedOn = true;
    };
    page?.addEventListener("pointerdown", away, true);
    page?.addEventListener("focusin", away, true);
    let refusal: ApiError | null = null;
    try {
      await sending;
    } catch (error) {
      refusal = error as ApiError;
    } finally {
      page?.removeEventListener("pointerdown", away, true);
      page?.removeEventListener("focusin", away, true);
    }
    const field = root?.querySelector<HTMLElement>("textarea:not(:disabled)");
    // A refusal shows under the field; with the field off (the session
    // stopped meanwhile) it shows on the notice, where focus goes.
    if (refusal && !field) setNotice({ kind: "error", text: refused(refusal) });
    // Focus must land on something seen.
    if (!field) {
      setNotice((current) =>
        current?.kind === "sent" ? { ...current, kind: "notice" } : current,
      );
    }
    if (!movedOn && focusLost(root)) (field ?? noticeRef.current)?.focus();
    if (refusal) throw refusal;
  };

  return (
    // Relative: the announced-only notice is placed inside it.
    <div ref={rootRef} className="relative flex flex-col">
      <Composer
        messages={{
          label: t("session.composer.label"),
          send: t("session.composer.send"),
          keys: t("session.composer.keys"),
          hint: t(
            parked ? "session.composer.hintParked" : "session.composer.hint",
          ),
          queued: t("session.composer.queued"),
        }}
        placeholder={t(
          waits === undefined
            ? "session.composer.placeholder"
            : waits.options.length === 0
              ? "request.directOnly"
              : "request.direct",
        )}
        joined={joined}
        stop={stop}
        value={draft}
        onValueChange={onDraftChange}
        disabled={reason !== undefined}
        disabledReason={reason}
        pending={sending}
        error={
          failure && notice?.kind !== "error" ? refused(failure) : undefined
        }
        onSend={(message) => {
          setNotice(null);
          const deliver = async () => {
            if (question !== undefined && waits !== undefined) {
              await answer.mutateAsync({
                request_id: question.request_id,
                kind: "question",
                answers: [
                  {
                    question_id: waits.question_id,
                    selected_option_ids: [],
                    free_text: message,
                  },
                ],
              });
              setNotice({ kind: "sent", text: t("session.answer.sent") });
              return;
            }
            // Only a session waiting on recovery opens the new context with
            // the message itself.
            if (startsOver && session.admission_state === "stopped") {
              await decide.mutateAsync({
                decision: "start_fresh",
                revision: session.revision,
              });
            }
            await send.mutateAsync({ message });
            setNotice({ kind: "sent", text: t("session.composer.sent") });
          };
          return keepFocus(deliver());
        }}
      />
      {/* Empty, the line would leave a gap under the send button, the
          page's last control. */}
      <OutcomeLine
        ref={noticeRef}
        outcome={
          notice ??
          (waiting
            ? { kind: "notice", text: t("session.wait.queued") }
            : waitsAfterDrain
              ? { kind: "notice", text: t("session.composer.drained") }
              : null)
        }
        className="not-empty:mt-2"
      />
    </div>
  );
}
