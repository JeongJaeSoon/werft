import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import type { ListSessionsResponse, SessionSummary } from "@werft-ai/contracts";
import { ENDED_ADMISSION_STATES } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Button,
  Heading,
  PhoneHeaderButton,
  Sheet,
  SheetContent,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
  useTimeFormat,
} from "@werft-ai/ui";
import { PanelRight, SquarePen } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { useScopeReason } from "../auth/guard.tsx";
import type { UsedAgent } from "../components/agent-state.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { NewConversation, startable } from "../components/new-conversation.tsx";
import { SessionStateText } from "../components/session-state.tsx";
import { useOpened } from "../components/window-steps.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { useUnsaved } from "./agent-detail/memory-actions.tsx";
import { useAskedFile } from "./agent-detail/memory-files-data.ts";
import { OwnMemory, useOwnMemory } from "./agent-detail/memory-own.tsx";

type DmPanelTab = "sessions" | "memory";

/** The newest sessions the panel lists; the rest are under My sessions. */
const SESSION_ROWS = 50;

const sessionEnded = (session: SessionSummary) =>
  ENDED_ADMISSION_STATES.includes(session.admission_state);

/**
 * Over a conversation, from one button: the sessions the person started with
 * the agent and what it remembers of them. `opener` is that button, and
 * `phoneOpener` the one for a phone's header line.
 */
export function useDmPanel(agent: UsedAgent): {
  readonly opener: ReactNode;
  readonly phoneOpener: ReactNode;
  readonly panel: ReactNode;
} {
  const { t } = useI18n();
  const panel = useOpened("panel");
  const asked = useAskedFile();
  const [tab, setTab] = useState<DmPanelTab>(
    asked === null ? "sessions" : "memory",
  );
  const { onUnsaved, leave, window: dropWindow } = useUnsaved("panel");
  const name = t("dm.talk.panel");
  const opens = {
    "aria-label": name,
    "aria-haspopup": "dialog",
    title: name,
    onClick: () => panel.setOpen(true),
  } as const;
  return {
    opener: (
      <Button type="button" variant="ghost" size="icon" {...opens}>
        <PanelRight strokeWidth={1.5} aria-hidden="true" />
      </Button>
    ),
    phoneOpener: (
      <PhoneHeaderButton {...opens}>
        <PanelRight aria-hidden="true" />
      </PhoneHeaderButton>
    ),
    panel: (
      <>
        <Sheet
          open={panel.open}
          onOpenChange={(open) =>
            open ? panel.setOpen(true) : leave(() => panel.setOpen(false))
          }
        >
          <SheetContent
            side="right"
            over
            phone="page"
            title={name}
            closeLabel={t("dm.talk.panel.close")}
          >
            <DmPanel
              agent={agent}
              tab={tab}
              onTabChange={setTab}
              onUnsaved={onUnsaved}
              leave={leave}
            />
          </SheetContent>
        </Sheet>
        {dropWindow}
      </>
    ),
  };
}

function DmPanel({
  agent,
  tab,
  onTabChange,
  onUnsaved,
  leave,
}: {
  readonly agent: UsedAgent;
  readonly tab: DmPanelTab;
  readonly onTabChange: (tab: DmPanelTab) => void;
  /** Whether a file of the memory holds words that are not saved. */
  readonly onUnsaved: (unsaved: boolean) => void;
  /** Runs what would lose them, once the person agrees. */
  readonly leave: (go: () => void) => void;
}) {
  const { t } = useI18n();
  const sessions = useStartedSessions(agent.id);
  const memory = useOwnMemory(agent.id);
  const { list, none, files, unplaced } = memory;
  return (
    <Tabs
      value={memory.absent && tab === "memory" ? "sessions" : tab}
      onValueChange={(next) => leave(() => onTabChange(next as DmPanelTab))}
      // A tab that opens as it gets the keyboard would ask again when the
      // question gives the keyboard back to it.
      activationMode={tab === "memory" ? "manual" : "automatic"}
      className="min-w-0 gap-3"
    >
      <TabsList
        variant="line"
        aria-label={t("dm.talk.panel")}
        className="w-full justify-start border-b"
      >
        {/* A count only where the list read holds them all. */}
        <TabsTrigger
          value="sessions"
          count={
            sessions.data?.next_cursor === null
              ? sessions.data.items.length
              : undefined
          }
        >
          {t("shell.tab.sessions")}
        </TabsTrigger>
        {memory.absent ? null : (
          <TabsTrigger
            value="memory"
            count={
              list.data && !none.isLoading && !none.error
                ? files.length + unplaced.length
                : undefined
            }
          >
            {t("menu.memory")}
          </TabsTrigger>
        )}
      </TabsList>
      <TabsContent value="sessions" className="flex min-w-0 flex-col gap-4">
        <AgentSessions agent={agent} sessions={sessions} />
      </TabsContent>
      <TabsContent value="memory" className="flex min-w-0 flex-col gap-4">
        <OwnMemory
          agent={agent}
          memory={memory}
          onUnsaved={onUnsaved}
          leave={leave}
        />
      </TabsContent>
    </Tabs>
  );
}

const ROW =
  "flex min-w-0 items-center justify-between gap-3 border-b py-2.5 text-foreground no-underline hover:bg-hover aria-[current=page]:bg-secondary";

function useStartedSessions(agentId: string) {
  const { client } = useWerft();
  return useQuery({
    // Under the session lists, so the console's stream refreshes it.
    queryKey: [
      ...queryKeysOf(client).sessions,
      { list: "started-with", agent: agentId },
    ],
    queryFn: () =>
      unwrap(
        client.GET("/v1/sessions", {
          params: {
            query: {
              relation: "started",
              agent_id: agentId,
              limit: SESSION_ROWS,
            },
          },
        }),
      ) as Promise<ListSessionsResponse>,
  });
}

function AgentSessions({
  agent,
  sessions,
}: {
  readonly agent: UsedAgent;
  readonly sessions: ReturnType<typeof useStartedSessions>;
}) {
  const { t } = useI18n();
  const scopeReason = useScopeReason("sessions:write");
  const items = sessions.data?.items;
  const more = Boolean(sessions.data?.next_cursor);
  return (
    <>
      <NewConversation
        agents={[agent]}
        title={t("dm.newSession")}
        trigger={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            // The page's banner says why a stopped agent, or one with no
            // budget, starts nothing.
            disabled={scopeReason !== undefined || !startable(agent)}
            title={scopeReason}
          >
            <SquarePen aria-hidden="true" />
            {t("dm.newSession")}
          </Button>
        }
      />
      {items ? (
        <>
          <SessionGroup
            title={t("dm.sessions.open")}
            sessions={items.filter((session) => !sessionEnded(session))}
            counted={!more}
          />
          <SessionGroup
            title={t("dm.sessions.ended")}
            sessions={items.filter(sessionEnded)}
            counted={!more}
          />
          {more ? (
            <Button asChild variant="link" size="sm" className="self-start">
              <RouterLink to="/my-sessions">
                {t("shell.sessionsAll")}
              </RouterLink>
            </Button>
          ) : null}
        </>
      ) : sessions.isError ? (
        <LoadFailure
          error={sessions.error}
          onRetry={() => void sessions.refetch()}
        />
      ) : (
        <Skeleton lines={3} label={t("status.loading.title")} />
      )}
    </>
  );
}

function SessionGroup({
  title,
  sessions,
  counted,
}: {
  readonly title: string;
  readonly sessions: readonly SessionSummary[];
  /** The list holds them all, so its length is their number. */
  readonly counted: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1">
      <Heading
        level={2}
        id={id}
        className="flex items-baseline gap-1.5 text-control"
      >
        {title}
        {counted ? (
          <span className="font-normal text-caption text-subtle-foreground tabular-nums">
            {sessions.length}
          </span>
        ) : null}
      </Heading>
      {sessions.length === 0 ? (
        <Text variant="meta">{t("dm.sessions.none")}</Text>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {sessions.map((session) => (
            <li key={session.id}>
              <RouterLink
                to="/sessions/$id"
                params={{ id: session.id }}
                className={ROW}
              >
                <PanelRow at={session.created_at}>
                  {session.title ??
                    (session.title_deleted_at
                      ? t("session.sourceDeleted")
                      : shortSessionId(session.id))}
                </PanelRow>
                <SessionStateText
                  session={session}
                  className="flex-none text-control"
                />
              </RouterLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A row's words, and when it was. */
function PanelRow({
  at,
  children,
}: {
  readonly at: string;
  readonly children: ReactNode;
}) {
  const { locale } = useI18n();
  const formatTime = useTimeFormat();
  return (
    <span className="flex min-w-0 flex-col">
      <span dir="auto" className="truncate font-medium text-control">
        {children}
      </span>
      {/* Plain text: a focusable time inside the link would nest one control in another. */}
      <Text as="span" variant="meta">
        <time dateTime={at}>
          {formatTime(at, locale, undefined, { tableForm: true })}
        </time>
      </Text>
    </span>
  );
}
