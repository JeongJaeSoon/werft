import { Link as RouterLink } from "@tanstack/react-router";
import type { Assistant } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace, AgentFigure, CHAT_FRAME } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Button,
  LinkTab,
  LinkTabs,
  PageFrame,
  TalkHead,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useHasPermission } from "../auth/guard.tsx";
import { RosterStateText } from "../components/agent-state.tsx";
import { AssistantGear } from "../components/assistant.tsx";
import { adminNames, withAdminNames } from "../components/budget-zero.tsx";
import { usePhoneHeaderSlot } from "../components/phone-header-slot.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { emergencyStopLine } from "./agent-detail/emergency-stop.tsx";
import { useUnsaved } from "./agent-detail/memory-actions.tsx";
import { OwnMemory, useOwnMemory } from "./agent-detail/memory-own.tsx";
import { fillTalk } from "./dm-composer.tsx";
import { DmRoutines } from "./dm-routines.tsx";
import type { TalkAgent } from "./dm-talk-data.ts";
import {
  DmTalkScreen,
  TalkInSlack,
  TalkMenu,
  TalkThreads,
} from "./dm-talk-screen.tsx";
import { HEAD_TABS, OnlyMe, UnderPhoneName } from "./talk-parts.tsx";

export type AssistantView = "routines" | "memory";

/** The person's own assistant: their talk with it, its routines and what it remembers. */
export function AssistantTalk({
  assistant,
  view,
  openThread,
  listOpen,
}: {
  readonly assistant: Assistant;
  /** What stands in the talk's place; null for the talk. */
  readonly view: AssistantView | null;
  readonly openThread: string | null;
  readonly listOpen: boolean;
}): ReactNode {
  const { t, locale } = useI18n();
  const phoneHeaderSlot = usePhoneHeaderSlot();
  const stop = assistant.emergency_stop;
  // Its own name says whose it is; in the talk it goes by what it is.
  const agent: TalkAgent = { ...assistant, name: t("assistant.name") };
  const held = stop ? (
    <RosterStateText state="stop" />
  ) : assistant.awaiting_budget ? (
    <RosterStateText state="budget" />
  ) : null;
  const bar = (
    <TalkHead
      face={<AgentFace agent={assistant} size="lg" />}
      title={t("assistant.mine")}
      aside={
        phoneHeaderSlot ? undefined : (
          <>
            <OnlyMe />
            {held}
          </>
        )
      }
      notice={
        stop ? (
          <Text
            as="p"
            role="status"
            data-slot="stop-line"
            className="m-0 rounded-control border border-(color:--werft-tone-danger-border) px-3 py-2.5 [overflow-wrap:anywhere]"
          >
            {emergencyStopLine(t, locale, stop)}
          </Text>
        ) : (
          <NoBudget awaiting={assistant.awaiting_budget} />
        )
      }
      tabs={<AssistantTabs agentId={assistant.id} view={view} />}
      actions={
        phoneHeaderSlot ? undefined : (
          <>
            {view === null ? (
              <>
                <TalkInSlack agentId={assistant.id} />
                <TalkThreads agentId={assistant.id} />
              </>
            ) : null}
            <AssistantGear />
            {view === null ? <TalkMenu agentId={assistant.id} /> : null}
          </>
        )
      }
    />
  );
  // On a phone a thread takes the whole screen.
  const covered = openThread !== null || listOpen;
  return (
    <PageFrame className={CHAT_FRAME}>
      {phoneHeaderSlot && !covered
        ? createPortal(
            <>
              {view === null ? <TalkThreads agentId={assistant.id} /> : null}
              <AssistantGear phone={true} />
              {view === null ? <TalkMenu agentId={assistant.id} /> : null}
            </>,
            phoneHeaderSlot,
          )
        : null}
      {covered ? null : (
        <UnderPhoneName>
          {held}
          <OnlyMe />
        </UnderPhoneName>
      )}
      {view === null ? (
        <DmTalkScreen
          agent={agent}
          openThread={openThread}
          listOpen={listOpen}
          bar={bar}
          first={<First assistant={assistant} />}
        />
      ) : (
        <>
          {bar}
          <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 py-4">
            <div className="mx-auto flex w-full min-w-0 max-w-(--werft-w-settings) flex-col gap-4">
              {view === "routines" ? (
                <DmRoutines />
              ) : (
                <AssistantMemory agent={agent} />
              )}
            </div>
          </div>
        </>
      )}
    </PageFrame>
  );
}

function AssistantTabs({
  agentId,
  view,
}: {
  readonly agentId: string;
  readonly view: AssistantView | null;
}) {
  const { t } = useI18n();
  const tab = (to: AssistantView | null, label: string) => (
    <LinkTab asChild current={view === to}>
      <RouterLink
        to="/dm/$agentId"
        params={{ agentId }}
        search={to === null ? {} : { view: to }}
        activeOptions={{ includeSearch: true, exact: true }}
      >
        {label}
      </RouterLink>
    </LinkTab>
  );
  return (
    <LinkTabs aria-label={t("assistant.tabs")} className={HEAD_TABS}>
      {tab(null, t("assistant.tab.talk"))}
      {tab("routines", t("assistant.tab.routines"))}
      {tab("memory", t("assistant.tab.memory"))}
    </LinkTabs>
  );
}

/** Why it does nothing while nobody has given it a budget, and the way there for who may. */
function NoBudget({
  awaiting,
}: {
  readonly awaiting: Assistant["awaiting_budget"];
}) {
  const { t, locale } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  if (!awaiting) return null;
  return (
    <Alert variant="amber" icon={null} role="status" data-status="budget-zero">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <AlertDescription className="min-w-0 grow basis-60">
          {sets
            ? t("budgetZero.admin")
            : withAdminNames(
                t("budgetZero.member"),
                adminNames(t, locale, awaiting),
              )}
        </AlertDescription>
        {sets ? (
          <Button asChild variant="outline" size="sm">
            <RouterLink to="/agents/assistant" hash="set-budget">
              {t("budgetZero.set")}
            </RouterLink>
          </Button>
        ) : null}
      </div>
    </Alert>
  );
}

/** Before anything is said: what it is for, who sees it, and words to begin with. */
function First({ assistant }: { readonly assistant: Assistant }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const examples = [
    t("assistant.first.meeting"),
    t("assistant.first.morning"),
    t("assistant.first.mail"),
  ];
  return (
    <div
      data-slot="assistant-first"
      className="m-auto flex w-full max-w-120 flex-col items-center gap-4 py-8 text-center"
    >
      <AgentFigure agent={assistant} className="size-16" />
      <div className="flex flex-col gap-2">
        <Text as="p" className="m-0">
          {t("assistant.first.hello")}
        </Text>
        <Text as="p" variant="sub" className="m-0">
          {t("assistant.first.privacy")}
        </Text>
      </div>
      <ul
        aria-label={t("assistant.first.examples")}
        className="m-0 flex w-full list-none flex-col gap-2 p-0"
      >
        {examples.map((example) => (
          <li key={example}>
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-9 w-full whitespace-normal"
              onClick={(event) => {
                fillTalk(client, assistant.id, example, examples);
                event.currentTarget
                  .closest('[data-slot="dm-scroll"]')
                  ?.querySelector("textarea")
                  ?.focus();
              }}
            >
              {example}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AssistantMemory({ agent }: { readonly agent: TalkAgent }) {
  const { t } = useI18n();
  const memory = useOwnMemory(agent.id, { assistant: true });
  const { onUnsaved, leave, window: dropWindow } = useUnsaved("view");
  return (
    <>
      <OwnMemory
        agent={agent}
        memory={memory}
        hint={t("assistant.memory.note")}
        onUnsaved={onUnsaved}
        leave={leave}
      />
      {dropWindow}
    </>
  );
}
