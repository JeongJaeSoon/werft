import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { isApiError, unwrap } from "@werft-ai/client";
import type {
  AnswerAccountAskRequest,
  PendingRequest,
  SessionOwnAccountWork,
} from "@werft-ai/contracts";
import { sessionTurnsQuery } from "@werft-ai/core";
import {
  CONSOLE_COVER_MS,
  useAnswer,
  usePendingRequests,
  useWerft,
} from "@werft-ai/react";
import {
  type SessionDetailProps,
  TurnFailure,
  TurnToolCalls,
} from "@werft-ai/react/blocks";
import { Markdown } from "@werft-ai/react/components";
import {
  Link,
  REQUEST_ANSWER_LINK,
  RefusalNote,
  RequestAnswer,
  RequestAnswers,
  RequestNotice,
  Text,
} from "@werft-ai/ui";
import {
  Ban,
  Check,
  CircleX,
  Hourglass,
  Lock,
  Minus,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

type Item = SessionOwnAccountWork["items"][number];
type Mine = NonNullable<Item["yours"]>;
type Choice = AnswerAccountAskRequest["choice"];
/** `reviewed`: whether to post the answer was answered, either way. */
type Pressed = Choice | "reviewed";
type Asks = NonNullable<SessionDetailProps["asks"]>;

const ASKED = {
  ask: { title: "ownAccount.ask.title", body: "ownAccount.ask.body" },
  connect: {
    title: "ownAccount.connect.title",
    body: "ownAccount.connect.body",
  },
} as const;

/** Work goes on in a session of its own, whose events are not read here. */
const GOING_REREAD_MS = 5_000;
const WAITING_REREAD_MS = 10_000;

/** What the session holds of work on a person's own account, for this reader. */
function useOwnAccountWork(sessionId: string | undefined) {
  const { client } = useWerft();
  return useQuery({
    enabled: sessionId !== undefined,
    // Under the session's turns: one's end is when a question may be new.
    queryKey: [
      ...sessionTurnsQuery(client, sessionId ?? "").queryKey,
      "own-account-work",
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions/{id}/own-account-work", {
          params: { path: { id: sessionId ?? "" } },
        }),
      ) as Promise<SessionOwnAccountWork>,
    refetchInterval: ({ state }) => {
      const items = state.data?.items ?? [];
      const going = items.some(
        ({ yours }) =>
          yours?.step === "asking" ||
          yours?.step === "connect" ||
          yours?.step === "working",
      );
      if (going) return GOING_REREAD_MS;
      return items.some(
        ({ status }) => status === "asked" || status === "working",
      )
        ? WAITING_REREAD_MS
        : CONSOLE_COVER_MS;
    },
    retry: false,
  });
}

/**
 * What a session others read says of work that needs its requester's own
 * account: under each answer, and, to that person alone, the questions over
 * the message box.
 */
export function useSessionOwnAccount(
  sessionId: string | undefined,
  /**
   * The Slack channel it was started in, and its name where the reader may
   * know it. Whether a post goes there too is the server's to say.
   */
  slack: { readonly channel: string | null } | null,
  /** The session itself does nothing now: this work is then how it stands. */
  atRest: boolean,
): {
  readonly underAnswers: ReadonlyMap<string, ReactNode>;
  readonly asks: Asks;
  readonly hostState: SessionDetailProps["hostState"];
} {
  const { t } = useI18n();
  const { data, refetch } = useOwnAccountWork(sessionId);
  // What was pressed here, until the server's word on it is read.
  const [pressed, setPressed] = useState<ReadonlyMap<string, Pressed>>(
    new Map(),
  );
  const onPressed = useCallback(
    (askId: string, choice: Pressed | null) => {
      if (choice !== null) {
        setPressed((now) => new Map(now).set(askId, choice));
      }
      void refetch();
    },
    [refetch],
  );
  const stated = useMemo(
    () => (atRest ? standsAt(data?.items ?? [], pressed) : null),
    [atRest, data, pressed],
  );
  const underAnswers = useMemo(() => {
    const items = (data?.items ?? []).filter((item) =>
      item.yours === null
        ? item.status !== "posted" &&
          // Said as the session's state, it is not said twice.
          !(stated?.is === "waiting" && item === stated.item)
        : shownAs(item.yours, pressed.get(item.yours.ask_id)) !== null,
    );
    const posts = data?.posts ?? [];
    const turns = new Set([...items, ...posts].map(({ turn_id }) => turn_id));
    return new Map(
      [...turns].map((turnId) => [
        turnId,
        <div key={turnId} className="flex min-w-0 flex-col gap-3">
          {posts
            .filter(({ turn_id }) => turn_id === turnId)
            .map((post) => (
              <Posted key={post.id} post={post} />
            ))}
          {items
            .filter(({ turn_id }) => turn_id === turnId)
            .map((item) =>
              item.yours === null ? (
                <OthersSee key={item.requester.user_id} item={item} />
              ) : (
                <AskerSees
                  key={item.yours.ask_id}
                  item={item}
                  mine={item.yours}
                  pressed={pressed.get(item.yours.ask_id)}
                />
              ),
            )}
        </div>,
      ]),
    );
  }, [data, pressed, stated]);
  const asks = (data?.items ?? []).flatMap(({ yours }): Asks => {
    if (yours === null) return [];
    const { ask_id: key, step, server_name: server, session_id: own } = yours;
    if (step === "review" && own !== null) {
      // An older server does not say.
      const toSlack = yours.posts_to_slack ?? slack !== null;
      const channel = slack?.channel ?? null;
      return [
        {
          key,
          title: t("ownAccount.review.title"),
          readsAbove: true,
          card: (
            <ReviewCard
              askId={key}
              ownSessionId={own}
              seenBy={
                !toSlack
                  ? t("ownAccount.review.body")
                  : channel === null
                    ? t("ownAccount.review.bodySlack")
                    : t("ownAccount.review.bodyChannel", { channel })
              }
              onDone={() => onPressed(key, "reviewed")}
            />
          ),
        },
      ];
    }
    if ((step !== "ask" && step !== "connect") || pressed.has(key)) return [];
    return [
      {
        key,
        title: t(ASKED[step].title, { server }),
        card: (
          <AskCard
            askId={key}
            step={step}
            server={server}
            onPressed={onPressed}
          />
        ),
      },
    ];
  });
  return {
    underAnswers,
    asks,
    hostState:
      stated === null
        ? undefined
        : {
            state: stated.is === "running" ? "running" : "needs_input",
            words:
              stated.is === "running"
                ? t("sessions.status.running")
                : stated.is !== "waiting"
                  ? t(
                      stated.is === "connect"
                        ? "ownAccount.state.connect"
                        : "ownAccount.state.confirm",
                    )
                  : stated.item.requester.name === null
                    ? t("ownAccount.state.waitingSomeone")
                    : t("ownAccount.state.waiting", {
                        name: stated.item.requester.name,
                      }),
          },
  };
}

type Stands = {
  readonly item: Item;
  readonly is: "confirm" | "connect" | "running" | "waiting";
};

/**
 * Where the work leaves a session that does nothing else: what the reader is
 * asked comes first, then their work going on, then whom it waits for, then
 * another's work going on.
 */
function standsAt(
  items: readonly Item[],
  pressed: ReadonlyMap<string, Pressed>,
): Stands | null {
  const mine = items.flatMap((item): Stands[] => {
    if (item.yours === null) return [];
    const { step, ask_id: askId } = item.yours;
    const answer = pressed.get(askId);
    if (step === "working") return [{ item, is: "running" }];
    if (step !== "ask" && step !== "connect" && step !== "review") return [];
    if (answer === undefined)
      return [{ item, is: step === "connect" ? step : "confirm" }];
    return answer === "decline" ? [] : [{ item, is: "running" }];
  });
  const asked = mine.find(({ is }) => is !== "running") ?? mine[0];
  if (asked !== undefined) return asked;
  const theirs = (at: Item["status"]) =>
    items.find(({ status, yours }) => yours === null && status === at);
  const waits = theirs("asked");
  if (waits !== undefined) return { item: waits, is: "waiting" };
  const goes = theirs("working");
  return goes === undefined ? null : { item: goes, is: "running" };
}

/** Whether to use the account, or that there is one to connect first. */
function AskCard({
  askId,
  step,
  server,
  onPressed,
}: {
  readonly askId: string;
  readonly step: "ask" | "connect";
  readonly server: string;
  readonly onPressed: (askId: string, choice: Choice | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const answer = useMutation({
    mutationFn: (choice: Choice) =>
      unwrap(
        client.POST("/v1/account-asks/{id}/answer", {
          params: { path: { id: askId } },
          body: { choice },
        }),
      ),
    onSuccess: (_data, choice) => onPressed(askId, choice),
    // Answered elsewhere or over: what it came to is read.
    onError: () => onPressed(askId, null),
  });
  const held = answer.isPending || answer.isSuccess;
  const button = (choice: Choice, primary: boolean) => (
    <RequestAnswer
      variant={primary ? undefined : "outline"}
      busy={
        answer.isPending && answer.variables === choice && t("common.working")
      }
      aria-disabled={held || undefined}
      // The next card's button takes this one's place.
      once={true}
      onClick={() => {
        if (!held) answer.mutate(choice);
      }}
    >
      {t(choice === "use" ? "ownAccount.use" : "ownAccount.decline")}
    </RequestAnswer>
  );
  return (
    <RequestNotice
      rowId={askId}
      mark="mine"
      title={t(ASKED[step].title, { server })}
      onlyYou={t("ownAccount.onlyYou")}
      answer={
        <RequestAnswers>
          {button("decline", false)}
          {step === "ask" ? (
            button("use", true)
          ) : (
            <RouterLink
              to="/account"
              search={{ server }}
              hash="linked-accounts"
              className={REQUEST_ANSWER_LINK}
            >
              {t("ownAccount.connect")}
            </RouterLink>
          )}
        </RequestAnswers>
      }
    >
      <p className="m-0">{t(ASKED[step].body)}</p>
      <AnswerRefused error={answer.error} />
    </RequestNotice>
  );
}

const AnswerRefused = ({ error }: { readonly error: Error | null }) => {
  const { t } = useI18n();
  return (
    <RefusalNote>
      {error === null
        ? null
        : isApiError(error) && error.code === "REQUEST_EXPIRED"
          ? t("inbox.account.closed")
          : t(errorKey(isApiError(error) ? error.code : ""))}
    </RefusalNote>
  );
};

type PostRequest = Extract<PendingRequest, { kind: "permission" }>;

/** The post that waits for the reader in their own session, and its text. */
function usePostToReview(ownSessionId: string | null, on: boolean) {
  const { data } = usePendingRequests(
    ownSessionId ?? "",
    on && ownSessionId !== null,
  );
  const request = data?.items
    .filter(
      (one): one is PostRequest =>
        one.kind === "permission" &&
        one.summary?.verb.key === "action.tool.postToThread",
    )
    .at(-1);
  const text = (request?.input as { text?: unknown } | undefined)?.text;
  return request !== undefined && typeof text === "string"
    ? { request, text }
    : null;
}

/** Whether to post the answer, which stands whole under the turn. */
function ReviewCard({
  askId,
  ownSessionId,
  seenBy,
  onDone,
}: {
  readonly askId: string;
  readonly ownSessionId: string;
  readonly seenBy: string;
  readonly onDone: () => void;
}) {
  const { t } = useI18n();
  const answer = useAnswer(ownSessionId);
  const queryClient = useQueryClient();
  const review = usePostToReview(ownSessionId, true);
  const held = answer.isPending || review === null;
  const button = (action: "allow" | "deny") => (
    <RequestAnswer
      variant={action === "allow" ? undefined : "outline"}
      busy={
        answer.isPending &&
        answer.variables?.kind === "permission" &&
        answer.variables.action === action &&
        t("common.working")
      }
      aria-disabled={held || undefined}
      once={true}
      onClick={() => {
        if (answer.isPending || review === null) return;
        answer.mutate(
          {
            request_id: review.request.request_id,
            kind: "permission",
            action,
          },
          {
            onSettled: () => {
              onDone();
              void queryClient.invalidateQueries({
                predicate: ({ queryKey }) =>
                  queryKey.at(-1) === "own-account-work",
              });
            },
          },
        );
      }}
    >
      {t(action === "allow" ? "ownAccount.post" : "ownAccount.keep")}
    </RequestAnswer>
  );
  return (
    <RequestNotice
      rowId={askId}
      mark="mine"
      title={t("ownAccount.review.title")}
      onlyYou={t("ownAccount.onlyYou")}
      answer={
        <RequestAnswers>
          {button("deny")}
          {button("allow")}
        </RequestAnswers>
      }
    >
      <p className="m-0">{seenBy}</p>
      <AnswerRefused error={answer.error} />
    </RequestNotice>
  );
}

/** One line of how the work stands. */
const Line = ({
  mark: Mark,
  children,
}: {
  readonly mark: typeof Ban;
  readonly children: ReactNode;
}) => (
  <Text
    variant="sub"
    role="status"
    className="flex min-w-0 items-start gap-2 wrap-anywhere"
  >
    <span className="inline-flex h-[1lh] flex-none items-center">
      <Mark className="size-4" strokeWidth={1.5} aria-hidden="true" />
    </span>
    <span className="min-w-0 whitespace-pre-line">{children}</span>
  </Text>
);

/** To anybody else: whom it waits for and how it came out, and nothing more. */
function OthersSee({
  item: { status, rest, requester },
}: {
  readonly item: Item;
}) {
  const { t } = useI18n();
  const { name } = requester;
  const done = t(rest ? "ownAccount.doneRest" : "ownAccount.done");
  switch (status) {
    case "asked":
      return (
        <Line mark={Hourglass}>
          {name === null
            ? t("ownAccount.waitingSomeone")
            : t("ownAccount.waiting", { name })}
        </Line>
      );
    case "working":
      return (
        <Line mark={Hourglass}>
          {t(rest ? "ownAccount.workingRest" : "ownAccount.working")}
        </Line>
      );
    case "kept_private":
      return (
        <Line mark={Check}>
          {`${done}\n${
            name === null
              ? t("ownAccount.onlyToSomeone")
              : t("ownAccount.onlyTo", { name })
          }`}
        </Line>
      );
    case "no_reply":
      return <Line mark={Check}>{`${done}\n${t("ownAccount.noReply")}`}</Line>;
    case "post_failed":
      return (
        <Line mark={TriangleAlert}>
          {`${done}\n${t("ownAccount.slackError")}`}
        </Line>
      );
    case "unposted":
      return (
        <Line mark={TriangleAlert}>
          {`${done}\n${t("ownAccount.notPosted")}`}
        </Line>
      );
    case "not_started":
      return (
        <Line mark={Minus}>
          {t(rest ? "ownAccount.notStartedRest" : "ownAccount.notStarted")}
        </Line>
      );
    case "failed":
      return (
        <Line mark={CircleX}>
          {t(rest ? "ownAccount.failedRest" : "ownAccount.failed")}
        </Line>
      );
    case "stopped":
      return (
        <Line mark={Ban}>
          {t(rest ? "ownAccount.stoppedRest" : "ownAccount.stopped")}
        </Line>
      );
    case "posted":
      return null;
  }
}

/** The ends the person who asked is told of in words of their own. */
const TOLD = {
  kept_private: { mark: Check, key: "ownAccount.dropped" },
  unshown: { mark: TriangleAlert, key: "ownAccount.unshown" },
  not_in_channel: { mark: TriangleAlert, key: "ownAccount.notInChannel" },
  not_checked: { mark: TriangleAlert, key: "ownAccount.notChecked" },
  declined: { mark: Minus, key: "ownAccount.declined" },
  connect_lapsed: { mark: Minus, key: "ownAccount.connectLapsed" },
  start_refused: { mark: Minus, key: "ownAccount.startRefused" },
  start_failed: { mark: Minus, key: "ownAccount.startFailed" },
} as const;

/**
 * What the person who asked is shown under the answer. Null while the card
 * says it, and as the turn has just ended and the question is coming. What
 * was pressed stands until the server tells a later step.
 */
function shownAs(
  { step }: Mine,
  pressed: Pressed | undefined,
): Exclude<Mine["step"], "asking" | "ask" | "connect"> | null {
  if (step === "ask" || step === "connect") {
    if (pressed === undefined) return null;
    return pressed === "use" ? "working" : "declined";
  }
  return step === "asking" ? null : step;
}

/** What the person who asked sees, framed as theirs alone. */
function AskerSees({
  item,
  mine,
  pressed,
}: {
  readonly item: Item;
  readonly mine: Mine;
  readonly pressed: Pressed | undefined;
}) {
  const { t } = useI18n();
  const {
    step,
    server_name: server,
    session_id: own,
    work_turn_id: turnId,
    answer,
  } = mine;
  const review = usePostToReview(own, step === "review");
  const open =
    own === null ? null : (
      <Link asChild>
        <RouterLink to="/sessions/$id" params={{ id: own }}>
          {t("ownAccount.open")}
        </RouterLink>
      </Link>
    );
  const shown = shownAs(mine, pressed);
  switch (shown) {
    case "working":
      return (
        <OnlyYou>
          <OthersSee item={{ ...item, status: "working" }} />
          {own === null || turnId === null ? null : (
            <Did sessionId={own} turnId={turnId} />
          )}
          {open}
        </OnlyYou>
      );
    case "review":
      return (
        <OnlyYou>
          {own === null || review === null ? null : (
            <>
              <Did sessionId={own} turnId={review.request.turn_id} />
              <Words text={review.text} />
            </>
          )}
          {open}
        </OnlyYou>
      );
    case "posted":
    case "unconfirmed":
      return open;
    case "failed":
    case "halted":
      return (
        <OnlyYou>
          <Line mark={shown === "failed" ? CircleX : Ban}>
            {`${t(
              shown === "failed" ? "ownAccount.failed" : "ownAccount.stopped",
            )}\n${t("ownAccount.seeBelow")}`}
          </Line>
          {own === null || turnId === null ? null : (
            <TurnFailure sessionId={own} turnId={turnId} />
          )}
          {open}
        </OnlyYou>
      );
    case "disconnected": {
      // The words in brackets lead to where it is connected again.
      const [before, label, after] = t("ownAccount.disconnected", {
        server,
      }).split(/\[([^\]]+)\](?!.*\])/s);
      return (
        <OnlyYou>
          <Line mark={CircleX}>
            {before}
            <Link asChild>
              <RouterLink
                to="/account"
                search={{ server }}
                hash="linked-accounts"
              >
                {label}
              </RouterLink>
            </Link>
            {after}
          </Line>
          {open}
        </OnlyYou>
      );
    }
    case null:
      return null;
    default: {
      const told = shown in TOLD ? TOLD[shown as keyof typeof TOLD] : null;
      return (
        <OnlyYou>
          {told === null ? (
            <OthersSee item={item} />
          ) : (
            <Line mark={told.mark}>{t(told.key, { server })}</Line>
          )}
          {answer === null ? null : <Words text={answer} />}
          {open}
        </OnlyYou>
      );
    }
  }
}

/**
 * What the tools did, read from the person's own session, which the server
 * shows to them alone. The post they are asked about is the card's to say.
 */
const Did = ({
  sessionId,
  turnId,
}: {
  readonly sessionId: string;
  readonly turnId: string;
}) => (
  <div
    data-slot="session-own-account-tools"
    className="w-full min-w-0 empty:hidden"
  >
    <TurnToolCalls sessionId={sessionId} turnId={turnId} />
  </div>
);

/** One thin frame round what nobody else is shown, in the place it stands. */
function OnlyYou({ children }: { readonly children: ReactNode }) {
  const { t } = useI18n();
  return (
    <section
      data-slot="session-only-you"
      aria-label={t("ownAccount.onlyYou")}
      className="flex min-w-0 flex-col items-start gap-3 rounded-card border border-border-strong border-dashed p-3"
    >
      <p className="m-0 flex items-center gap-1 text-caption text-muted-foreground">
        <Lock className="size-3" strokeWidth={1.75} aria-hidden="true" />
        {t("ownAccount.onlyYou")}
      </p>
      {children}
    </section>
  );
}

/** An answer whole: nothing of what is about to be posted is folded away. */
function Words({ text }: { readonly text: string }) {
  const { t } = useI18n();
  return (
    <div dir="auto" className="w-full min-w-0">
      <Markdown
        text={text}
        tableLabel={t("ownAccount.table")}
        newTabLabel={t("dm.newTab")}
      />
    </div>
  );
}

/** What was posted, to everyone: whose account of which service made it. */
function Posted({
  post: { text, requester, server_names: servers },
}: {
  readonly post: SessionOwnAccountWork["posts"][number];
}) {
  const { t } = useI18n();
  const { name } = requester;
  const server = servers.join(", ");
  return (
    <section
      data-slot="session-own-account-post"
      className="flex min-w-0 flex-col gap-1"
    >
      <Words text={text} />
      <Text variant="meta" className="wrap-anywhere">
        {servers.length === 0
          ? name === null
            ? t("ownAccount.postedBySomeone")
            : t("ownAccount.postedBy", { name })
          : name === null
            ? t("ownAccount.bySomeone", { server })
            : t("ownAccount.by", { name, server })}
      </Text>
    </section>
  );
}
