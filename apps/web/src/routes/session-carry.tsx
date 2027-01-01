import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link as RouterLink,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type {
  AgentDetail,
  CreateSessionResponse,
  NewSessionShareScope,
  SESSION_CARRY_REFUSALS,
  SessionDetail,
} from "@werft-ai/contracts";
import {
  agentQuery,
  agentSessionListsFilter,
  sessionCarryQuery,
  sessionRestartsQuery,
  sessionsQuery,
  waitingSessionsQuery,
} from "@werft-ai/core";
import { useSession, useWerft } from "@werft-ai/react";
import {
  CarriedConversation,
  CarryingSessionInfo,
  type SessionHostMenu,
} from "@werft-ai/react/blocks";
import {
  AgentFace,
  CHAT_FRAME,
  CHAT_LAYOUT,
  CHAT_PANEL,
  CHAT_SCROLL,
  Composer,
} from "@werft-ai/react/components";
import {
  Button,
  ChatHead,
  cn,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  DetailPanelTrigger,
  PageFrame,
  PHONE_QUERY,
  PhoneHeaderButton,
  RowMenuItem,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { PanelRight } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MESSAGE_MAX_BYTES } from "../auth/limits.ts";
import { LoadFailure } from "../components/load-failure.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { reasonKey } from "../components/refusal.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import {
  newSessionRefusal,
  useNewSessionStart,
} from "./agent-detail/new-session.tsx";

type Refusal = (typeof SESSION_CARRY_REFUSALS)[number];

const REFUSALS = {
  terminated: "session.adminStop.refused",
  execution_revoked: "sessionCarry.refused.revoked",
  source_deleted: "sessionCarry.refused.sourceDeleted",
  awaiting_takeover: "sessionCarry.refused.requesterGone",
  handed_work: "sessionCarry.refused.handed",
  preview: "sessionCarry.refused.place",
  private_channel: "sessionCarry.refused.place",
  nothing_said: "sessionCarry.refused.nothingSaid",
  not_private: "sessionCarry.refused.notPrivate",
  stays_private: "sessionCarry.refused.staysPrivate",
  no_team: "sessionCarry.refused.noTeam",
  not_in_team: "sessionCarry.refused.notInTeam",
} as const satisfies Record<Refusal, MessageKey>;

/** Nothing the reader does lifts these, so they are given no button. */
const NEVER: ReadonlySet<Refusal | null> = new Set<Refusal>([
  "terminated",
  "handed_work",
  "preview",
  "private_channel",
  "stays_private",
]);

export interface SessionCarrySearch {
  /** Goes on with the team that manages the agent; else for the reader alone. */
  readonly to?: "workspace";
}

export function sessionCarrySearch(
  search: Record<string, unknown>,
): SessionCarrySearch {
  return search.to === "workspace" ? { to: "workspace" } : {};
}

const refusedOf = (
  session: SessionDetail,
  scope: NewSessionShareScope,
): Refusal | null | undefined =>
  scope === "private"
    ? session.carry_on?.private_refused
    : session.carry_on?.team_refused;

function useSessionReason(
  session: SessionDetail,
  scope: NewSessionShareScope,
  read: AgentDetail | undefined,
): string | undefined {
  const { t } = useI18n();
  const { client } = useWerft();
  const refused = refusedOf(session, scope);
  const restarts = useQuery({
    ...sessionRestartsQuery(client, session.id),
    enabled: refused === "nothing_said",
  });
  const { agent } = session;
  if (agent === null) return t("sessionCarry.refused.noUse");
  if (agent.archived) return t("agent.newSession.blocked.archived");
  if (read?.agent.status === "paused") {
    return t("sessionCarry.refused.stopped", { agent: agent.name });
  }
  if (!refused) return undefined;
  return t(
    refused === "nothing_said" && (restarts.data?.items.length ?? 0) > 0
      ? "sessionCarry.refused.sinceRestart"
      : REFUSALS[refused],
  );
}

type Draw = (reason: ReactNode | undefined) => ReactNode;

/** Why a new session cannot carry this one on, as far as is known here. */
function CarryReason({
  session,
  scope,
  agent,
  children,
}: {
  readonly session: SessionDetail;
  readonly scope: NewSessionShareScope;
  /** Undefined while unread, or where the reader may not read it. */
  readonly agent: AgentDetail | undefined;
  readonly children: Draw;
}) {
  const reason = useSessionReason(session, scope, agent);
  return agent === undefined || reason !== undefined ? (
    children(reason)
  ) : (
    <AgentReason detail={agent}>{children}</AgentReason>
  );
}

function AgentReason({
  detail,
  children,
}: {
  readonly detail: AgentDetail;
  readonly children: Draw;
}) {
  return children(useNewSessionStart(detail).reason);
}

/** The agent as the session's own screen read it, for its head's link. */
export function useAgentHere(session: SessionDetail): AgentDetail | undefined {
  const { client } = useWerft();
  return useQuery({
    ...agentQuery(client, session.agent?.id ?? ""),
    enabled: false,
  }).data;
}

function CarryButton({
  sessionId,
  scope,
  reason,
  whyId,
  main = false,
}: {
  readonly sessionId: string;
  readonly scope: NewSessionShareScope;
  readonly reason: ReactNode | undefined;
  readonly whyId: string;
  readonly main?: boolean;
}) {
  const { t } = useI18n();
  const label = t(
    scope === "private" ? "sessionCarry.go" : "sessionCarry.toTeam",
  );
  const look = {
    variant: main ? "default" : "outline",
    size: main ? "default" : "sm",
    className: main
      ? "max-md:w-full"
      : "h-auto min-h-[var(--werft-button-sm-height)] max-w-full whitespace-normal py-0.5 text-start",
  } as const;
  return reason === undefined ? (
    <Button asChild {...look}>
      <RouterLink
        to="/sessions/$id/carry"
        params={{ id: sessionId }}
        search={scope === "private" ? {} : { to: "workspace" }}
      >
        {label}
      </RouterLink>
    </Button>
  ) : (
    <Button type="button" disabled aria-describedby={whyId} {...look}>
      {label}
    </Button>
  );
}

/** Where the message box would be, for one who may only view the session. */
export function CarryFoot({ session }: { readonly session: SessionDetail }) {
  const { t } = useI18n();
  const whyId = useId();
  const agent = useAgentHere(session);
  const refused = refusedOf(session, "private");
  // Whoever started it was not shared it: a folder they lost sight of holds it.
  const said = t(
    session.controllable === false
      ? "sessionCarry.readOnly"
      : "session.viewOnly.send",
  );
  const bar = (words: ReactNode, button: ReactNode) => (
    <div
      data-slot="carry-on"
      className="flex min-h-12.5 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-card border bg-surface-sunken p-2 ps-3"
    >
      <Text
        as="p"
        variant="sub"
        id={whyId}
        className="m-0 min-w-0 grow basis-50 wrap-anywhere"
      >
        {words}
      </Text>
      {button}
    </div>
  );
  if (session.carry_on === undefined || NEVER.has(refused ?? null)) {
    return bar(said, null);
  }
  return (
    <CarryReason session={session} scope="private" agent={agent}>
      {(reason) =>
        bar(
          reason ?? said,
          <CarryButton
            main
            sessionId={session.id}
            scope="private"
            reason={reason}
            whyId={whyId}
          />,
        )
      }
    </CarryReason>
  );
}

/** Beside who sees the session, for whoever may change that. */
function CarryTeamCommand({ session }: { readonly session: SessionDetail }) {
  const whyId = useId();
  const agent = useAgentHere(session);
  return (
    <CarryReason session={session} scope="workspace" agent={agent}>
      {(reason) => (
        <>
          <CarryButton
            sessionId={session.id}
            scope="workspace"
            reason={reason}
            whyId={whyId}
          />
          {reason === undefined ? null : (
            <Text
              as="p"
              variant="meta"
              id={whyId}
              className="order-last m-0 basis-full wrap-anywhere"
            >
              {reason}
            </Text>
          )}
        </>
      )}
    </CarryReason>
  );
}

function CarryMenuItem({
  session,
  close,
}: {
  readonly session: SessionDetail;
  readonly close: () => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const agent = useAgentHere(session);
  return (
    <CarryReason session={session} scope="private" agent={agent}>
      {(reason) => (
        <RowMenuItem
          reason={reason}
          onSelect={() => {
            close();
            void navigate({
              to: "/sessions/$id/carry",
              params: { id: session.id },
              search: {},
            });
          }}
        >
          {t("sessionCarry.go")}
        </RowMenuItem>
      )}
    </CarryReason>
  );
}

/** In the ⋯ menu of a session's head, for one who may go on here too. */
export function carryOnItem(
  session: SessionDetail | undefined,
): SessionHostMenu["beforeEnd"] {
  return session === undefined ||
    session.view_only === true ||
    session.carry_on === undefined ||
    NEVER.has(session.carry_on.private_refused)
    ? undefined
    : (close) => <CarryMenuItem session={session} close={close} />;
}

/** From a private session to one of the team's. */
export function CarryToTeam({ session }: { readonly session: SessionDetail }) {
  const refused = session.carry_on?.team_refused;
  return refused === undefined ||
    refused === "not_in_team" ||
    refused === "not_private" ||
    NEVER.has(refused) ? null : (
    <CarryTeamCommand session={session} />
  );
}

/** A new session before its first message, which is what makes it. */
export function SessionCarryScreen() {
  const { id } = useParams({ from: "/authed/sessions/$id/carry" });
  const { to } = useSearch({ from: "/authed/sessions/$id/carry" });
  const { client } = useWerft();
  const session = useSession(id);
  const agentId = session.data?.agent?.id;
  // Read to an end first: the draft is held below, and would go with a redraw.
  const agent = useQuery({
    ...agentQuery(client, agentId ?? ""),
    enabled: agentId !== undefined,
  });
  // One that is no longer theirs to see leaves nothing of it on the screen.
  if (isApiError(session.error, "NOT_FOUND")) return <CarryGone />;
  if (session.data === undefined) {
    return (
      <PageFrame>
        {session.isPending ? (
          <StatusScreen kind="loading" />
        ) : (
          <LoadFailure
            error={session.error}
            onRetry={() => void session.refetch()}
          />
        )}
      </PageFrame>
    );
  }
  // A failed read is pending again when what is drawn below reads it too.
  if (agentId !== undefined && !agent.isFetched) {
    return (
      <PageFrame>
        <StatusScreen kind="loading" />
      </PageFrame>
    );
  }
  return (
    <NewCarried
      key={`${id}/${to ?? "private"}`}
      session={session.data}
      agent={agent.data}
      scope={to ?? "private"}
    />
  );
}

function CarryGone() {
  const { t } = useI18n();
  return (
    <PageFrame>
      <div data-status="not-found" className="flex flex-col items-start gap-4">
        <Text as="p" role="status" className="m-0">
          {t("sessionCarry.refused.gone")}
        </Text>
        <Button asChild variant="outline">
          <RouterLink to="/sessions">
            {t("home.checklist.toSessions")}
          </RouterLink>
        </Button>
      </div>
    </PageFrame>
  );
}

const utf8 = new TextEncoder();

interface Attempt {
  readonly key: string;
  readonly message: string;
}

function NewCarried({
  session,
  agent,
  scope,
}: {
  readonly session: SessionDetail;
  readonly agent: AgentDetail | undefined;
  readonly scope: NewSessionShareScope;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const phone = useMediaQuery(PHONE_QUERY, false);
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const [under, setUnder] = useState(false);
  const [text, setText] = useState("");
  const [tooLong, setTooLong] = useState(false);
  const carried = useQuery(sessionCarryQuery(client, session.id));
  const restarts = useQuery(sessionRestartsQuery(client, session.id));
  // An answer that never came may still have made the session: the same words
  // go again under the same key, and get that one back.
  const unanswered = useRef<Attempt | null>(null);
  const create = useMutation<CreateSessionResponse, ApiError, Attempt>({
    mutationFn: ({ key, message }) =>
      unwrap(
        client.POST("/v1/sessions/{id}/carry", {
          params: {
            path: { id: session.id },
            header: { "Idempotency-Key": key },
          },
          body: { message, share_scope: scope },
        }),
      ) as Promise<CreateSessionResponse>,
    onSuccess: async (created) => {
      unanswered.current = null;
      for (const list of [
        sessionsQuery(client),
        waitingSessionsQuery(client),
      ]) {
        void queryClient.invalidateQueries({ ...list, exact: true });
      }
      void queryClient.invalidateQueries(agentSessionListsFilter(client));
      await navigate({
        to: "/sessions/$id",
        params: { id: created.session_id },
        replace: true,
      });
    },
    onError: (error) => {
      if (error.status >= 400 && error.status < 500) unanswered.current = null;
    },
  });
  const send = async (message: string) => {
    if (utf8.encode(message).length > MESSAGE_MAX_BYTES) {
      setTooLong(true);
      throw new Error("The message is too long");
    }
    const sent = unanswered.current;
    const next =
      sent?.message === message ? sent : { key: crypto.randomUUID(), message };
    unanswered.current = next;
    await create.mutateAsync(next);
  };
  const refused = (error: ApiError): ReactNode => {
    if (isApiError(error, "NOT_FOUND")) return t("sessionCarry.refused.gone");
    const key = reasonKey(error, REFUSALS);
    return key ? t(key) : newSessionRefusal(error, t, locale);
  };
  const team = agent?.agent.managing_team_name;
  const name = session.agent?.name ?? t("sessionList.agentNone");
  const visibility = t(
    scope === "private"
      ? "agent.newSession.share.private"
      : "agent.newSession.share.workspace",
  );
  const open = t("sessionCarry.panelOpen");
  const head = (
    <ChatHead
      face={<AgentFace agent={session.agent ?? { name }} size="lg" />}
      title={t("sessionCarry.title")}
      line={
        <Text variant="sub" className="wrap-anywhere">
          {[name, visibility].join(" · ")}
        </Text>
      }
      under={under && !phone}
      actions={
        <DetailPanelTrigger
          asChild
          className={phoneHeaderSlot ? "max-md:hidden" : undefined}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={open}
            title={open}
          >
            <PanelRight strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </DetailPanelTrigger>
      }
    />
  );
  const conversation = (
    <div className="flex h-full min-h-0 min-w-0 grow flex-col gap-4">
      <section
        aria-label={t("sessionCarry.title")}
        onScroll={(event) => setUnder(event.currentTarget.scrollTop > 0)}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard needs a stop to scroll it
        tabIndex={0}
        className={cn(
          "relative flex min-h-64 min-w-0 grow basis-0 flex-col gap-4 overflow-y-auto pb-2 max-md:-mt-4 max-md:pt-4 md:pt-6",
          under &&
            "[mask-image:linear-gradient(transparent,black_var(--werft-space-4))]",
          CHAT_SCROLL,
        )}
      >
        {phone ? head : null}
        {carried.data === undefined && carried.error ? (
          <LoadFailure
            error={carried.error}
            onRetry={() => void carried.refetch()}
          />
        ) : (
          <CarriedConversation
            from={{
              session_id: session.id,
              title: session.title,
              readable: true,
            }}
            items={carried.data?.items}
            agent={session.agent}
            defaultOpen
            sinceRestart={(restarts.data?.items.length ?? 0) > 0}
            note={
              <Text as="p" variant="sub" className="m-0 wrap-anywhere">
                {scope === "private"
                  ? t("sessionCarry.noteMe")
                  : team === undefined
                    ? t("sessionCarry.noteTeamUnnamed")
                    : t("sessionCarry.noteTeam", { team })}
              </Text>
            }
          />
        )}
      </section>
      <CarryReason session={session} scope={scope} agent={agent}>
        {(reason) => {
          const error = tooLong
            ? t("agent.newSession.messageTooLong", {
                max: MESSAGE_MAX_BYTES / 1024,
              })
            : create.error
              ? refused(create.error)
              : null;
          return (
            <div className="sticky bottom-0 flex flex-col gap-2 bg-background pb-4">
              {error === null && reason === undefined ? null : (
                <Text
                  as="p"
                  variant="sub"
                  role={error === null ? undefined : "alert"}
                  data-slot="carry-refused"
                  className="m-0 wrap-anywhere"
                >
                  {error ?? reason}
                </Text>
              )}
              <Composer
                disabled={reason !== undefined}
                placeholder={t("sessionCarry.write")}
                messages={{
                  label: t("sessionCarry.write"),
                  send: t("dm.composer.send"),
                  keys: t("dm.composer.hint"),
                  queued: t("sessionCarry.write"),
                }}
                value={text}
                onValueChange={(next) => {
                  setTooLong(false);
                  setText(next);
                }}
                onSend={send}
                pending={create.isPending || create.isSuccess}
              />
            </div>
          );
        }}
      </CarryReason>
    </div>
  );
  return (
    <PageFrame className={CHAT_FRAME}>
      <DetailPanelRoot>
        {phone ? null : head}
        {phoneHeaderSlot
          ? createPortal(
              <DetailPanelTrigger asChild>
                <PhoneHeaderButton aria-label={open} title={open}>
                  <PanelRight aria-hidden="true" />
                </PhoneHeaderButton>
              </DetailPanelTrigger>,
              phoneHeaderSlot,
            )
          : null}
        <DetailLayout beside="chat" className={CHAT_LAYOUT}>
          {conversation}
          <DetailPanel
            label={t("sessionCarry.panel")}
            closeLabel={t("sessionCarry.panelClose")}
            className={CHAT_PANEL}
          >
            <CarryingSessionInfo from={session} visibility={visibility} />
          </DetailPanel>
        </DetailLayout>
      </DetailPanelRoot>
    </PageFrame>
  );
}
