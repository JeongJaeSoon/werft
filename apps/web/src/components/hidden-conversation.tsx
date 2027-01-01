import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  HiddenConversationView,
  HidingConversationView,
  HidingRefusalReason,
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
  FieldDescription,
  FieldLabel,
  formatTableDateTime,
  PageBreadcrumbLink,
  personInitials,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
  SettingRow,
  Text,
  Textarea,
  Link as TextLink,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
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
import { reasonKey } from "./refusal.ts";
import { useNotify } from "./toast.tsx";

export const hiddenConversationsKey = (client: ApiClient) =>
  scopedKey(client, "hidden-conversations");

/** What a change came to, for the screen the person is taken to after it. */
export interface HiddenConversationNews {
  /** The conversation just hidden. */
  readonly hid?: string;
  /** Its deletion was just booked. */
  readonly booked?: true;
  readonly restored?: true;
  /** Its deletion was called off, and it is hidden no more. */
  readonly undone?: true;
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

export const oneHiddenQuery = (client: ApiClient, id: string) =>
  queryOptions({
    queryKey: [...hiddenConversationsKey(client), "one", id],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/workspace/hidden-conversations/{id}", {
          params: { path: { id } },
        }),
      )) as HiddenConversationView,
    retry: false,
  });

export function HiddenListCrumb() {
  const { t } = useI18n();
  return (
    <PageBreadcrumbLink asChild>
      <Link to="/sessions/hidden" activeOptions={{ exact: true }}>
        {t("menu.hiddenConversations")}
      </Link>
    </PageBreadcrumbLink>
  );
}

/** Every screen that reads what a hide, a restore or a delete changes. */
export function useRereadHidden() {
  const { client } = useWerft();
  const cache = useQueryClient();
  return () =>
    Promise.all(
      [
        hiddenConversationsKey(client),
        queryKeysOf(client).sessions,
        scopedKey(client, "dm-messages"),
        scopedKey(client, "dm-topics"),
      ].map((queryKey) => cache.invalidateQueries({ queryKey })),
    );
}

/** What is said of one, by what is said of more. */
const ONE = {
  "hiddenConversations.sessions": "hiddenConversations.sessions.one",
  "hiddenConversations.copies": "hiddenConversations.copies.one",
  "hiddenConversations.opened": "hiddenConversations.opened.one",
  "hiddenConversations.madeUnseen": "hiddenConversations.madeUnseen.one",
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
  const me = useMe()?.user;
  return {
    // Only who reads the members is told of the others' names.
    person: (id: string | null) =>
      members.data?.items.find((member) => member.user_id === id)
        ?.display_name ?? (me && me.id === id ? me.display_name : "—"),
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

/** The reason written for a conversation whose person has left. */
export function WrittenReason({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (text: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Field>
      <FieldLabel>{t("hiddenConversations.written")}</FieldLabel>
      <Textarea
        required
        maxLength={1000}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>
        {t("hiddenConversations.writtenHint")}
      </FieldDescription>
    </Field>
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

/**
 * The step's buttons, in reach whatever is opened above them. On a phone they
 * share the row, and one whose words do not fit goes to the next.
 */
export function StepActions({ children }: { readonly children: ReactNode }) {
  return (
    <div className="sticky bottom-(--werft-shell-foot) z-10 flex justify-end gap-2 border-t bg-background pt-3 pb-4 max-md:flex-wrap max-md:[&>*]:min-w-fit max-md:[&>*]:flex-1">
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

/**
 * What neither hiding nor deleting the conversation here reaches, a row each;
 * null where there is nothing.
 */
export function staysRows(
  t: Translate,
  conversation: HidingConversationView,
): readonly ReactNode[] {
  const { place, pull_request_urls: pulls } = conversation;
  const unseen = conversation.routine_count - conversation.routines.length;
  return [
    place.thread_url || place.in_slack ? (
      <SettingRow
        key="slack"
        title={t("hiddenConversations.slack")}
        description={t("hiddenConversations.slackHint")}
        actions={
          place.thread_url ? <SlackThreadButton url={place.thread_url} /> : null
        }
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

/** Why the viewer may not hide or delete a conversation. */
export const REFUSED = {
  role: "guard.only.owner",
  primary_owner_only: "guard.only.primaryOwner",
  conversation_unseen: "hiddenConversations.refused.conversation_unseen",
  owner_in_channel: "hiddenConversations.refused.owner_in_channel",
  owner_in_share: "hiddenConversations.refused.owner_in_share",
  channel_unknown: "hiddenConversations.refused.channel_unknown",
} as const satisfies Record<HidingRefusalReason, MessageKey>;

/** What a change of a hidden conversation was refused for. */
export const hiddenRefusalKey = (error: ApiError): MessageKey =>
  reasonKey(error, REFUSED) ??
  (hasMoved(error) ? "hiddenConversations.moved" : errorKey(error.code));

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
  const [written, setWritten] = useState("");
  const justification = written.trim();
  const asksWhy = row?.justification_required === true;
  const restore = useMutation<unknown, ApiError, string>({
    mutationFn: (id) =>
      unwrap(
        client.POST("/v1/workspace/hidden-conversations/{id}/restore", {
          params: { path: { id } },
          body: asksWhy ? { justification } : {},
        }),
      ),
    onSuccess: () =>
      onRestored ? onRestored() : notify(t("hiddenConversations.restored")),
    onError: (error) => notify(t(hiddenRefusalKey(error)), { tone: "error" }),
    onSettled: () => {
      setWritten("");
      onClose();
      void reread();
    },
  });
  if (!row) return null;
  const { conversation } = row;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (open || restore.isPending) return;
        setWritten("");
        onClose();
      }}
      title={t("hiddenConversations.restoreTitle")}
      consequence={
        <span className="flex flex-col gap-2">
          <span>
            <span className="font-medium text-foreground">
              {conversation
                ? placeText(t, conversation.place)
                : t("hiddenConversations.unseen")}
            </span>
            {conversation
              ? ` · ${names.agent(conversation.agent_id)} · ${names.person(conversation.requested_by_user_id)} · `
              : " · "}
            <Code>{shortSessionId(row.name_id)}</Code>
          </span>
          <span>
            {conversation
              ? t("hiddenConversations.restoreBy", {
                  who: `${hiddenByText(t, row, names)} ${formatTableDateTime(row.hidden_at, locale, { now: Date.now() })}`,
                })
              : `${t("hiddenConversations.hiddenAt")}: ${formatTableDateTime(row.hidden_at, locale, { now: Date.now() })}`}
          </span>
          {conversation ? (
            <span>
              {t("hiddenConversations.restoreSet", {
                set: amountText(t, conversation),
              })}
            </span>
          ) : null}
          <span>{t("hiddenConversations.restoreWho")}</span>
          <span>{t("hiddenConversations.restoreStopped")}</span>
        </span>
      }
      confirmLabel={t("hiddenConversations.restore")}
      cancelLabel={t("common.cancel")}
      busy={restore.isPending}
      confirmReason={
        asksWhy && !justification
          ? t("hiddenConversations.writtenNeeded")
          : undefined
      }
      onConfirm={() => restore.mutate(row.id)}
    >
      {asksWhy ? <WrittenReason value={written} onChange={setWritten} /> : null}
    </ConfirmDialog>
  );
}

/**
 * Who hid one the viewer sees, as of no other it is told; one hidden again
 * after a restore from a backup has nobody.
 */
export const hiddenByText = (
  t: Translate,
  row: HiddenConversationView,
  names: ConversationNames,
) =>
  row.hidden_by_user_id === null
    ? t("hiddenConversations.byBackup")
    : names.person(row.hidden_by_user_id);

/**
 * Calls a booked deletion off. The conversation stays hidden, but for one the
 * booking alone had hidden: `onReturned` says so in place of the button.
 */
export function UndoDeletionButton({
  row,
  label,
  onReturned,
}: {
  readonly row: HiddenConversationView;
  readonly label?: string;
  readonly onReturned?: () => void;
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
    onSuccess: () => {
      if (!row.returns_when_cancelled) {
        notify(t("hiddenConversations.undone"));
      } else if (onReturned) {
        onReturned();
      } else {
        notify(t("hiddenConversations.undoneReturns"));
      }
    },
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
