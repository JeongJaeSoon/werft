import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  ConversationHidingResponse,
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
import { type ReactNode, useId, useRef, useState } from "react";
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

/** What the caller may do to one conversation, and whether it is hidden. */
export const hidingQuery = (client: ApiClient, conversationId: string) =>
  queryOptions({
    queryKey: [...hiddenConversationsKey(client), "told", conversationId],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/conversation-hiding", {
          params: { query: { conversation_id: conversationId } },
        }),
      )) as ConversationHidingResponse,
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
    <span className="inline-flex max-w-full items-center gap-2 align-middle">
      <Avatar
        initials={personInitials(name)}
        photo={names.photo(id)}
        className="size-5"
      />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A radio per reason; `missing` says beside them that one has to be chosen. */
export function ReasonChoice<R extends string>({
  choices,
  value,
  missing = false,
  onChange,
}: {
  readonly choices: readonly (readonly [R, string])[];
  readonly value: R | null;
  readonly missing?: boolean;
  readonly onChange: (reason: R) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const group = useRef<HTMLDivElement>(null);
  return (
    <div className="flex flex-col gap-1">
      <Text weight="medium" id={id}>
        {t("hiddenConversations.reason")}
      </Text>
      <RadioGroup
        ref={group}
        value={value ?? ""}
        onValueChange={(next) => onChange(next as R)}
        aria-labelledby={id}
        aria-required
        aria-invalid={missing || undefined}
        className="flex flex-col gap-0"
      >
        {choices.map(([reason, label]) => (
          <Field
            key={reason}
            orientation="horizontal"
            className="min-h-8 max-lg:min-h-11"
          >
            <RadioGroupItem id={`${id}-${reason}`} value={reason} />
            <FieldLabel htmlFor={`${id}-${reason}`} className="font-normal">
              {label}
            </FieldLabel>
          </Field>
        ))}
      </RadioGroup>
      <RefusalNote over={() => group.current}>
        {missing ? t("hiddenConversations.reasonNeeded") : null}
      </RefusalNote>
    </div>
  );
}

/** The reason written for a conversation whose person has left. */
export function WrittenReason({
  value,
  missing = false,
  onChange,
}: {
  readonly value: string;
  /** It was sent without one. */
  readonly missing?: boolean;
  readonly onChange: (text: string) => void;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLTextAreaElement>(null);
  return (
    <Field>
      <FieldLabel>{t("hiddenConversations.written")}</FieldLabel>
      <Textarea
        ref={box}
        required
        maxLength={1000}
        value={value}
        aria-invalid={missing || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>
        {t("hiddenConversations.writtenHint")}
      </FieldDescription>
      <RefusalNote over={() => box.current}>
        {missing ? t("hiddenConversations.writtenNeeded") : null}
      </RefusalNote>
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
    <span className="flex min-h-6 flex-wrap items-center gap-x-2">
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
        danger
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
        danger
        title={counted(t, "hiddenConversations.pulls", pulls.length)}
        description={`${pulls.map(pullName).join(", ")} · ${t("hiddenConversations.pullsHint")}`}
      />
    ) : null,
    ...conversation.routines.map(({ id, agent_id, name }) => (
      <SettingRow
        key={id}
        danger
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
        danger
        title={counted(t, "hiddenConversations.madeUnseen", unseen)}
        description={t("hiddenConversations.madeHint")}
      />
    ) : null,
    place.kind === "routine" ? (
      <SettingRow
        key="routine"
        danger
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

/** What it is now, where someone else was first. */
const MOVED = {
  shown: "hiddenConversations.movedShown",
  hidden: "hiddenConversations.movedHidden",
  delete_scheduled: "hiddenConversations.movedBooked",
  deleting: "hiddenConversations.movedDeleted",
  deleted: "hiddenConversations.movedDeleted",
} as const satisfies Record<string, MessageKey>;

/** Where what was asked for says more of it. */
const MOVED_FOR = {
  delete: {
    ...MOVED,
    delete_scheduled: "hiddenConversations.movedBookedByOther",
  },
  cancel: {
    ...MOVED,
    shown: "hiddenConversations.movedCancelled",
    hidden: "hiddenConversations.movedCancelled",
  },
} as const satisfies Record<string, typeof MOVED | Record<string, MessageKey>>;

/** What a change of a hidden conversation was refused for. */
export function hiddenRefusalKey(
  error: ApiError,
  asked?: keyof typeof MOVED_FOR,
): MessageKey {
  const reason = reasonKey(error, REFUSED);
  if (reason) return reason;
  if (!hasMoved(error)) return errorKey(error.code);
  const words: Readonly<Record<string, MessageKey>> = asked
    ? MOVED_FOR[asked]
    : MOVED;
  const state = (error.details as { state?: unknown } | null)?.state;
  // A newer server can name a state these words lack.
  return typeof state === "string" && Object.hasOwn(words, state)
    ? (words[state] as MessageKey)
    : "hiddenConversations.moved";
}

/**
 * What becomes of one going to be deleted, past the time to cancel it, and of
 * a cancelled one; `cancels`: the viewer may.
 */
export function bookedWords(
  t: Translate,
  row: Pick<HiddenConversationView, "unused" | "returns_when_cancelled">,
  cancels: boolean,
): string {
  if (row.unused)
    return [
      t("hiddenConversations.bookedUnused"),
      t("hiddenConversations.bookedUnusedUndo"),
    ].join(" ");
  if (cancels)
    return t(
      row.returns_when_cancelled
        ? "hiddenConversations.bookedHintReturns"
        : "hiddenConversations.bookedHint",
    );
  return t(
    row.returns_when_cancelled
      ? "hiddenConversations.bookedOwnerReturns"
      : "hiddenConversations.bookedOwner",
  );
}

/**
 * Hides a conversation where it stands: it is out of sight at once and a notice
 * takes it back, so nothing is asked first. `leave` takes the reader off a
 * screen that shows it; taking it back opens that screen again. One whose
 * deletion was booked meanwhile is told as that.
 */
export function useHide({
  leave,
  onHidden,
  onError,
}: {
  readonly leave?: (() => unknown) | undefined;
  readonly onHidden?: () => void;
  readonly onError: (error: ApiError) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const router = useRouter();
  const notify = useNotify();
  const reread = useRereadHidden();
  const takeBack = async (
    id: string,
    justification: string | undefined,
    from: string | null,
  ) => {
    try {
      await unwrap(
        client.POST("/v1/workspace/hidden-conversations/{id}/restore", {
          params: { path: { id } },
          body: justification ? { justification } : {},
        }),
      );
    } catch (error) {
      notify(t(hiddenRefusalKey(error as ApiError)), { tone: "error" });
      void reread();
      return;
    }
    await reread();
    if (from) router.history.push(from);
  };
  return useMutation<
    HiddenConversationView,
    ApiError,
    { conversation: string; justification?: string }
  >({
    mutationFn: async (body) =>
      (await unwrap(
        client.POST("/v1/workspace/hidden-conversations", { body }),
      )) as HiddenConversationView,
    onSuccess: async (row, { justification }) => {
      const from = leave ? router.state.location.href : null;
      await leave?.();
      onHidden?.();
      void reread();
      if (row.state === "delete_scheduled" && row.delete_after) {
        notify(<JustBooked id={row.id} at={row.delete_after} />, {
          press: true,
        });
        return;
      }
      const done = notify(
        <JustHidden
          row={row}
          onTakeBack={() => {
            done();
            void takeBack(row.id, justification, from);
          }}
        />,
        { press: true },
      );
    },
    onError,
  });
}

/** Until when its deletion can be cancelled, and the way to where that is done. */
export function JustBooked({
  id,
  at,
}: {
  readonly id: string;
  readonly at: string;
}) {
  const { t, locale } = useI18n();
  return (
    <span className="flex flex-col items-start gap-1">
      {t("hiddenConversations.booked", {
        at: formatTableDateTime(at, locale, { now: Date.now() }),
      })}
      <TextLink asChild underline="always">
        <Link to="/sessions/hidden/$id" params={{ id }}>
          {t("hiddenConversations.gone.open")}
        </Link>
      </TextLink>
    </span>
  );
}

/** That it is hidden, what of it is still there to see to, and the way back. */
function JustHidden({
  row: { conversation, restorable },
  onTakeBack,
}: {
  readonly row: HiddenConversationView;
  readonly onTakeBack: () => void;
}) {
  const { t } = useI18n();
  const slack = conversation?.place.thread_url;
  return (
    <span className="flex items-start gap-4">
      <span className="flex min-w-0 flex-col gap-1">
        <span>{t("hiddenConversations.done")}</span>
        <Text as="span" variant="meta">
          {t("hiddenConversations.doneTold")}
        </Text>
        {conversation?.threads_stay ? (
          <Text as="span" variant="meta">
            {t("hiddenConversations.threadsStay")}
          </Text>
        ) : null}
        {slack ? (
          <Text as="span" variant="meta">
            {t("hiddenConversations.gone.slack")}{" "}
            <TextLink
              href={slack}
              target="_blank"
              underline="always"
              newTabLabel={t("auditView.newTab")}
            >
              {t("hiddenConversations.slackOpen")}
            </TextLink>
          </Text>
        ) : null}
      </span>
      {restorable ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto flex-none p-0"
          onClick={onTakeBack}
        >
          {t("hiddenConversations.takeBack")}
        </Button>
      ) : null}
    </span>
  );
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
 * Calls a booked deletion off. Of a conversation that is hidden no more then,
 * `onReturned` says so in place of the button.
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
        notify(t(hiddenRefusalKey(error, "cancel")), { tone: "error" });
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
