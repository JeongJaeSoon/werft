import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationDeleteReason,
  HiddenConversationView,
  HidingConversationView,
  ListConversationHideRequestsResponse,
  ListHiddenConversationsResponse,
} from "@werft-ai/contracts";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { shortSessionId } from "@werft-ai/react/components";
import {
  Avatar,
  Button,
  Code,
  ConfirmDialog,
  Field,
  FieldLabel,
  formatTableDateTime,
  personInitials,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  SettingRow,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useId } from "react";
import { assistantQuery } from "../api/assistant.ts";
import {
  agentsQuery,
  memberSummariesQuery,
  scopedKey,
} from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import {
  errorKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { reasonCode } from "./refusal.ts";
import { useNotify } from "./toast.tsx";

export const hiddenConversationsKey = (client: ApiClient) =>
  scopedKey(client, "hidden-conversations");

/** What a change came to, for the screen the person is taken to after it. */
export interface HiddenConversationNews {
  /** The conversation just hidden, and how many copies were left as they are. */
  readonly hid?: { readonly id: string; readonly left: number };
  /** Its deletion was just booked. */
  readonly booked?: true;
  readonly restored?: true;
  /** Why signing in again did not book the deletion asked for `reason`. */
  readonly refused?: {
    readonly key: MessageKey;
    readonly reason: ConversationDeleteReason;
  };
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    readonly hiddenConversations?: HiddenConversationNews;
  }
}

/** The one who is shown, and may call off, more than another owner. */
export const useIsPrimaryOwner = () => useMe()?.user?.primary_owner === true;

/** Every hidden conversation the caller may list: the screen searches them. */
export const hiddenConversationsQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: [...hiddenConversationsKey(client), "list"],
    queryFn: async () => {
      const items: HiddenConversationView[] = [];
      let cursor: string | null = null;
      do {
        const page = (await unwrap(
          client.GET("/v1/workspace/hidden-conversations", {
            params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } },
          }),
        )) as ListHiddenConversationsResponse;
        items.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      return items;
    },
  });

export const hideRequestsQuery = (client: ApiClient) =>
  queryOptions({
    queryKey: [...hiddenConversationsKey(client), "requests"],
    queryFn: async () =>
      (
        (await unwrap(
          client.GET("/v1/workspace/conversation-hide-requests"),
        )) as ListConversationHideRequestsResponse
      ).items,
  });

/** Every screen that reads what a hide, a restore or a delete changes. */
export function useRereadHidden() {
  const { client } = useWerft();
  const cache = useQueryClient();
  return () =>
    Promise.all([
      cache.invalidateQueries({ queryKey: hiddenConversationsKey(client) }),
      cache.invalidateQueries({ queryKey: queryKeysOf(client).sessions }),
    ]);
}

/** What is said of one, by what is said of more. */
const ONE = {
  "hiddenConversations.sessions": "hiddenConversations.sessions.one",
  "hiddenConversations.copies": "hiddenConversations.copies.one",
  "hiddenConversations.stopsRun": "hiddenConversations.stopsRun.one",
  "hiddenConversations.stopsAsk": "hiddenConversations.stopsAsk.one",
  "hiddenConversations.opened": "hiddenConversations.opened.one",
  "hiddenConversations.madeUnseen": "hiddenConversations.madeUnseen.one",
  "hiddenConversations.memory": "hiddenConversations.memory.one",
  "hiddenConversations.left": "hiddenConversations.left.one",
  "hiddenConversations.pulls": "hiddenConversations.pulls.one",
  "hiddenConversations.lostSessions": "hiddenConversations.lostSessions.one",
} as const;

export const counted = (t: Translate, key: keyof typeof ONE, count: number) =>
  t(count === 1 ? ONE[key] : key, { count });

const PLACES = {
  channel: "hiddenConversations.place.channel",
  private_channel: "hiddenConversations.place.private_channel",
  dm: "hiddenConversations.place.dm",
  web: "hiddenConversations.place.web",
  routine: "hiddenConversations.place.routine",
} as const;

/** Where a conversation was held, in words that hold none of its own. */
export function placeText(
  t: Translate,
  { kind, channel_name: name }: HidingConversationView["place"],
): string {
  return name
    ? t("hiddenConversations.place.thread", { name: `#${name}` })
    : t(PLACES[kind]);
}

export function amountText(
  t: Translate,
  { sessions }: HidingConversationView,
): string {
  const copies = sessions.filter(({ relation }) => relation === "copy").length;
  return [
    counted(t, "hiddenConversations.sessions", sessions.length - copies),
    copies > 0 ? counted(t, "hiddenConversations.copies", copies) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const REASON = {
  sensitive: "hiddenConversations.reason.sensitive",
  mistake: "hiddenConversations.reason.mistake",
  other: "hiddenConversations.reason.other",
  asked: "hiddenConversations.reason.asked",
} as const satisfies Record<HiddenConversationView["reason"], MessageKey>;

/** The reason an owner picks; `asked` is never picked. */
export const HIDE_REASONS = ["sensitive", "mistake", "other"] as const;
export type HideReason = (typeof HIDE_REASONS)[number];

export const reasonText = (t: Translate, reason: string) =>
  t(
    Object.hasOwn(REASON, reason)
      ? REASON[reason as keyof typeof REASON]
      : "hiddenConversations.reason.unknown",
  );

/** People's and agents' names by id; "—" for one that is not known. */
export function useConversationNames(
  conversations: readonly (HidingConversationView | null)[],
  more: readonly (string | null)[] = [],
) {
  const { client } = useWerft();
  const people = [
    ...new Set(
      [
        ...more,
        ...conversations.flatMap((one) => [
          one?.requested_by_user_id ?? null,
          ...(one?.sessions ?? []).map((held) => held.requested_by_user_id),
        ]),
      ].filter((id) => id !== null),
    ),
  ];
  const members = useQuery({
    ...memberSummariesQuery(client, people),
    enabled: people.length > 0,
  });
  const agents = useQuery(agentsQuery(client));
  const assistant = useQuery(assistantQuery(client)).data?.assistant;
  return {
    person: (id: string | null) =>
      members.data?.items.find((member) => member.user_id === id)
        ?.display_name ?? "—",
    photo: (id: string | null) =>
      members.data?.items.find((member) => member.user_id === id)?.photo_url,
    agent: (id: string | null) =>
      agents.data?.items.find((agent) => agent.id === id)?.name ??
      (assistant && assistant.id === id ? assistant.name : "—"),
  };
}

export type ConversationNames = ReturnType<typeof useConversationNames>;

/** Whose conversation it is, with their photo; "—" for one nobody knows. */
export function Requester({
  id,
  names,
}: {
  readonly id: string | null;
  readonly names: ConversationNames;
}) {
  const name = names.person(id);
  if (name === "—") return name;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 align-middle">
      <Avatar
        initials={personInitials(name)}
        photo={names.photo(id)}
        className="size-5"
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A radio per reason in a row, one under another on a phone. */
export function ReasonChoice<R extends string>({
  choices,
  value,
  onChange,
}: {
  readonly choices: readonly (readonly [R, string])[];
  readonly value: R | null;
  readonly onChange: (reason: R) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <RadioGroup
      value={value ?? ""}
      onValueChange={(next) => onChange(next as R)}
      aria-label={t("hiddenConversations.reason")}
      aria-required
      className="flex flex-wrap gap-x-6 gap-y-0 max-md:flex-col"
    >
      {choices.map(([reason, label]) => (
        <Field key={reason} orientation="horizontal" className="min-h-8 w-auto">
          <RadioGroupItem id={`${id}-${reason}`} value={reason} />
          <FieldLabel htmlFor={`${id}-${reason}`} className="font-normal">
            {label}
          </FieldLabel>
        </Field>
      ))}
    </RadioGroup>
  );
}

/** Which conversation a step is about. */
export function ConversationHead({
  conversation,
  names,
}: {
  readonly conversation: HidingConversationView;
  readonly names: ConversationNames;
}) {
  const { t, locale } = useI18n();
  const place = placeText(t, conversation.place);
  const id = conversation.session_id ?? conversation.topic_id ?? "";
  return (
    <div className="flex flex-col gap-1">
      <Text weight="medium" className="[overflow-wrap:anywhere]">
        {conversation.title ?? place}
      </Text>
      <Text variant="sub">
        {[
          conversation.title ? place : "",
          names.agent(conversation.agent_id),
          names.person(conversation.requested_by_user_id),
          formatTableDateTime(conversation.last_at, locale, {
            now: Date.now(),
          }),
        ]
          .filter(Boolean)
          .join(" · ")}
        {" · "}
        <Code title={id}>{shortSessionId(id)}</Code>
      </Text>
    </div>
  );
}

/** The step's buttons, in reach whatever is opened above them. */
export function StepActions({ children }: { readonly children: ReactNode }) {
  return (
    <div className="sticky bottom-(--werft-shell-foot) z-10 flex justify-end gap-2 border-t bg-background pt-3 pb-4 max-md:[&>*]:flex-1">
      {children}
    </div>
  );
}

/** One session, by its id and what else may be said of it. */
export function SessionLine({
  id,
  title,
  children,
}: {
  readonly id: string;
  readonly title?: string | null;
  readonly children?: ReactNode;
}) {
  return (
    <span className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5">
      {title ? <span className="[overflow-wrap:anywhere]">{title}</span> : null}
      <Code className="text-subtle-foreground" title={id}>
        {shortSessionId(id)}
      </Code>
      {children}
    </span>
  );
}

export function SlackThreadButton({ url }: { readonly url: string }) {
  const { t } = useI18n();
  return (
    <Button asChild variant="outline" size="sm">
      <TextLink
        href={url}
        target="_blank"
        newTabLabel={t("auditView.newTab")}
        className="text-foreground hover:no-underline"
      >
        {t("hiddenConversations.slackOpen")}
      </TextLink>
    </Button>
  );
}

export function AgentMemoryButton({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const assistant = useQuery(assistantQuery(client)).data?.assistant;
  const label = t("hiddenConversations.memoryOpen");
  return (
    <Button asChild variant="outline" size="sm">
      {assistant?.id === agentId ? (
        // It remembers of each person alone, beside their own talk with it.
        <Link
          to="/dm/$agentId"
          params={{ agentId }}
          search={{ view: "memory" }}
        >
          {label}
        </Link>
      ) : (
        <Link
          to="/agents/$id"
          params={{ id: agentId }}
          search={{ tab: "memory" }}
        >
          {label}
        </Link>
      )}
    </Button>
  );
}

/**
 * What neither hiding nor deleting the conversation here reaches, a row each;
 * null where there is nothing. `left` counts the copies not hidden with it.
 */
export function staysRows(
  t: Translate,
  conversation: HidingConversationView,
  left = 0,
): readonly ReactNode[] {
  const { place, agent_id: agentId, pull_request_urls: pulls } = conversation;
  const memories = conversation.memory_file_count;
  const unseen = conversation.routine_count - conversation.routines.length;
  return [
    place.thread_url ? (
      <SettingRow
        key="slack"
        title={t("hiddenConversations.slack")}
        description={t("hiddenConversations.slackHint")}
        actions={<SlackThreadButton url={place.thread_url} />}
      />
    ) : null,
    memories > 0 ? (
      <SettingRow
        key="memory"
        title={counted(t, "hiddenConversations.memory", memories)}
        description={t("hiddenConversations.memoryHint")}
        actions={agentId ? <AgentMemoryButton agentId={agentId} /> : undefined}
      />
    ) : null,
    left > 0 ? (
      <SettingRow
        key="left"
        title={counted(t, "hiddenConversations.left", left)}
        description={t("hiddenConversations.leftHint")}
      />
    ) : null,
    pulls.length > 0 ? (
      <SettingRow
        key="pulls"
        title={counted(t, "hiddenConversations.pulls", pulls.length)}
        description={`${pulls.map(pullName).join(", ")} · ${t("hiddenConversations.pullsHint")}`}
      />
    ) : null,
    ...conversation.routines.map(({ id, agent_id, name }) => (
      <SettingRow
        key={id}
        title={t("hiddenConversations.made", { name })}
        description={t("hiddenConversations.madeHint")}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link
              to="/agents/$id/routines/$routineId"
              params={{ id: agent_id, routineId: id }}
            >
              {t("hiddenConversations.madeOpen")}
            </Link>
          </Button>
        }
      />
    )),
    unseen > 0 ? (
      <SettingRow
        key="made"
        title={counted(t, "hiddenConversations.madeUnseen", unseen)}
        description={t("hiddenConversations.madeHint")}
      />
    ) : null,
    place.kind === "routine" ? (
      <SettingRow
        key="routine"
        title={t("hiddenConversations.routine")}
        description={t("hiddenConversations.routineHint")}
      />
    ) : null,
  ].filter((row) => row !== null);
}

/** "owner/repo#12" of a pull request's address. */
function pullName(url: string): string {
  const named = /github[^/]*\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  return named ? `${named[1]}#${named[2]}` : url;
}

/**
 * The answer is about something no longer as it was drawn: reading it again
 * takes the button away, and a note beside it would go too.
 */
export const hasMoved = ({ code }: ApiError) =>
  code === "NOT_FOUND" || code === "REQUEST_STALE";

/** What a change of a hidden conversation was refused for. */
export function hiddenRefusalKey(error: ApiError): MessageKey {
  switch (reasonCode(error)) {
    case "already_hidden":
      return "hiddenConversations.already";
    case "sessions_changed":
      return "hiddenConversations.sessionsChanged";
    case "scheduled_by_another":
      return "hiddenConversations.bookedOnly";
    case "role":
      return "guard.only.owner";
  }
  if (error.code === "FORBIDDEN") return "guard.only.primaryOwner";
  return hasMoved(error) ? "hiddenConversations.moved" : errorKey(error.code);
}

/** Asks once more, then brings the conversation back. */
export function RestoreDialog({
  row,
  names,
  onClose,
  onRestored,
}: {
  readonly row: HiddenConversationView | null;
  readonly names: ConversationNames;
  readonly onClose: () => void;
  /** For a screen that goes elsewhere, which then says it was restored. */
  readonly onRestored?: () => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const reread = useRereadHidden();
  const restore = useMutation<unknown, ApiError, string>({
    mutationFn: (id) =>
      unwrap(
        client.POST("/v1/workspace/hidden-conversations/{id}/restore", {
          params: { path: { id } },
        }),
      ),
    onSuccess: () =>
      onRestored ? onRestored() : notify(t("hiddenConversations.restored")),
    onError: (error) => notify(t(hiddenRefusalKey(error)), { tone: "error" }),
    onSettled: () => {
      onClose();
      void reread();
    },
  });
  const conversation = row?.conversation;
  if (!row || !conversation) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open && !restore.isPending) onClose();
      }}
      title={t("hiddenConversations.restoreTitle")}
      consequence={
        <span className="flex flex-col gap-2">
          <span>
            <span className="font-medium text-foreground">
              {placeText(t, conversation.place)}
            </span>
            {` · ${names.agent(conversation.agent_id)} · ${names.person(conversation.requested_by_user_id)} · `}
            <Code>{shortSessionId(row.name_id)}</Code>
          </span>
          <span>
            {t("hiddenConversations.restoreBy", {
              who: `${hiddenByText(t, row, names)} ${formatTableDateTime(row.hidden_at, locale, { now: Date.now() })} · ${reasonText(t, row.reason)}`,
            })}
          </span>
          <span>
            {t("hiddenConversations.restoreSet", {
              set: amountText(t, conversation),
            })}
          </span>
          <span>{t("hiddenConversations.restoreWho")}</span>
          <span>{t("hiddenConversations.restoreStopped")}</span>
        </span>
      }
      confirmLabel={t("hiddenConversations.restore")}
      cancelLabel={t("common.cancel")}
      busy={restore.isPending}
      onConfirm={() => restore.mutate(row.id)}
    />
  );
}

/** Who hid it; one hidden again after a restore from a backup has nobody. */
export const hiddenByText = (
  t: Translate,
  row: HiddenConversationView,
  names: ConversationNames,
) =>
  row.hidden_by_user_id === null
    ? t("hiddenConversations.byBackup")
    : names.person(row.hidden_by_user_id);

/** Whether the viewer may call its deletion off: who booked it, and the primary owner. */
export function useMayUndo() {
  const me = useMe()?.user;
  return (row: HiddenConversationView) =>
    row.state === "delete_scheduled" &&
    (row.deletion_cancellable ??
      (me?.primary_owner === true || row.delete_by_user_id === me?.id));
}

/** Calls a booked deletion off; the conversation stays hidden. */
export function UndoDeletionButton({
  row,
  label,
}: {
  readonly row: HiddenConversationView;
  readonly label?: string;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const reread = useRereadHidden();
  const undo = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.DELETE("/v1/workspace/hidden-conversations/{id}/deletion", {
          params: { path: { id: row.id } },
        }),
      ),
    onSuccess: () => notify(t("hiddenConversations.undone")),
    onError: (error) => {
      if (hasMoved(error))
        notify(t(hiddenRefusalKey(error)), { tone: "error" });
    },
    onSettled: () => void reread(),
  });
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={label}
        aria-busy={undo.isPending || undefined}
        onClick={() => {
          if (!undo.isPending) undo.mutate();
        }}
      >
        {t("hiddenConversations.undo")}
      </Button>
      {undo.error && !hasMoved(undo.error) ? (
        <RefusalNote>{t(hiddenRefusalKey(undo.error))}</RefusalNote>
      ) : null}
    </>
  );
}

/** The column every screen of one conversation keeps to. */
export const ONE_COLUMN = "flex w-full max-w-190 min-w-0 flex-col gap-6";
