import { useQuery } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type {
  ConversationHidingResponse,
  SessionSummary,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import type { SessionHostMenu } from "@werft-ai/react/blocks";
import {
  formatTableDateTime,
  RowMenu,
  RowMenuItem,
  Skeleton,
  Text,
  writeClipboard,
} from "@werft-ai/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { DeleteConversationDialog } from "./delete-conversation.tsx";
import {
  hiddenRefusalKey,
  hidingQuery,
  useHide,
  useRereadHidden,
} from "./hidden-conversation.tsx";
import { useNotify } from "./toast.tsx";

/** Items of a ⋯ menu, and the window one of them opens. */
export interface MenuPart {
  readonly item: SessionHostMenu["items"];
  readonly dialog: ReactNode;
}

/**
 * Hiding and deleting one conversation, as the items of a ⋯ menu, for whoever
 * the server says may. `leave` takes the reader off a screen that shows it.
 */
export function useConversationActs(
  conversation: string,
  {
    leave,
    asked = true,
  }: {
    readonly leave?: () => unknown;
    /** Whether to ask the server yet. */
    readonly asked?: boolean;
  } = {},
): Pick<SessionHostMenu, "items" | "adminItems"> & {
  readonly dialog: ReactNode;
  readonly loading: boolean;
  readonly error: ApiError | null;
  /** Out of sight already, and how; null where it is not. */
  readonly hidden: ConversationHidingResponse["hidden"];
} {
  const { t } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const reread = useRereadHidden();
  // Which one the window asks about: the talk under this menu can become another.
  const [deleting, setDeleting] = useState<string | null>(null);
  const read = useQuery({
    ...hidingQuery(client, conversation),
    enabled: asked,
  });
  const hide = useHide({
    leave,
    onError: (error) => {
      notify(t(hiddenRefusalKey(error)), { tone: "error" });
      void reread();
    },
  });
  const told = read.data;
  return {
    loading: asked && read.isPending,
    error: read.error as ApiError | null,
    hidden: told?.hidden ?? null,
    items: told?.may_hide
      ? (close) => (
          <RowMenuItem
            onSelect={() => {
              close()?.focus();
              if (!hide.isPending) hide.mutate({ conversation });
            }}
          >
            {t("hiddenConversations.hide")}
          </RowMenuItem>
        )
      : undefined,
    adminItems: told?.may_delete
      ? (close) => (
          <RowMenuItem
            tone="danger"
            onSelect={() => {
              close()?.focus();
              setDeleting(conversation);
            }}
          >
            {t("hiddenConversations.delete")}
          </RowMenuItem>
        )
      : undefined,
    dialog:
      deleting === conversation ? (
        <DeleteConversationDialog
          conversation={conversation}
          leave={leave}
          onClose={() => setDeleting(null)}
        />
      ) : null,
  };
}

/**
 * The ⋯ of a talk's or a thread's title line. Its link is there for anyone: an
 * owner who sees neither finds the conversation by it.
 */
export function ConversationMenu({
  conversation,
  link,
  leave,
  first,
}: {
  /** Null before anything is said in it. */
  readonly conversation: string | null;
  readonly link: string | null;
  readonly leave?: () => unknown;
  /** The screen's own items, before these. */
  readonly first?: MenuPart["item"];
}) {
  const { t } = useI18n();
  const notify = useNotify();
  const { items, adminItems, dialog } = useConversationActs(
    conversation ?? "",
    { asked: conversation !== null, ...(leave ? { leave } : {}) },
  );
  if (link === null && !first) return null;
  return (
    <>
      <RowMenu label={t("hiddenConversations.menu")}>
        {(close) => (
          <>
            {first?.(close)}
            {link === null ? null : (
              <RowMenuItem
                onSelect={() => {
                  close()?.focus();
                  writeClipboard(link).then((copied) =>
                    copied
                      ? notify(t("hiddenConversations.linkCopied"))
                      : notify(t("hiddenConversations.copyLinkFailed"), {
                          tone: "error",
                        }),
                  );
                }}
              >
                {t("hiddenConversations.copyLink")}
              </RowMenuItem>
            )}
            {items?.(close)}
            {adminItems?.(close)}
          </>
        )}
      </RowMenu>
      {dialog}
    </>
  );
}

/**
 * The one control at the end of a session's row. What may be done to it is
 * asked as the menu opens, not once for each row of a list.
 */
export function SessionRowMenu({
  session,
  first,
}: {
  readonly session: SessionSummary;
  /** An item of the list's own, before these. */
  readonly first?: MenuPart;
}) {
  const { t } = useI18n();
  const [asked, setAsked] = useState(false);
  const { items, adminItems, dialog, loading, error, hidden } =
    useConversationActs(session.id, { asked });
  return (
    <>
      <RowMenu
        // A title withheld or never given would say nothing: the id names it.
        label={t("hiddenConversations.menuOf", {
          name: session.title ?? session.id,
        })}
        onOpen={() => setAsked(true)}
        loading={loading}
      >
        {(close) => (
          <>
            {first?.item?.(close)}
            {items?.(close)}
            {adminItems?.(close)}
            {loading ? (
              <div className="p-2">
                <Skeleton lines={1} label={t("status.loading.title")} />
              </div>
            ) : error ? (
              <MenuWords>{t(errorKey(error.code))}</MenuWords>
            ) : hidden ? (
              <AlreadyHidden hidden={hidden} />
            ) : first?.item || items || adminItems ? null : (
              <MenuWords>{t("hiddenConversations.menuNone")}</MenuWords>
            )}
          </>
        )}
      </RowMenu>
      {first?.dialog}
      {dialog}
    </>
  );
}

/**
 * The list was read before the session went out of sight. Reading it again
 * takes the row away, and this menu with it, so a notice says why as well.
 */
function AlreadyHidden({
  hidden,
}: {
  readonly hidden: NonNullable<ConversationHidingResponse["hidden"]>;
}) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const reread = useRereadHidden();
  const words = hidden.deletion
    ? t("hiddenConversations.gone.deletedTitle")
    : hidden.delete_after
      ? t("hiddenConversations.menuBooked", {
          at: formatTableDateTime(hidden.delete_after, locale, {
            now: Date.now(),
          }),
        })
      : t("hiddenConversations.menuHidden");
  const told = useRef(false);
  useEffect(() => {
    if (told.current) return;
    told.current = true;
    notify(words);
    void reread();
  }, [notify, reread, words]);
  return (
    <Text variant="sub" className="max-w-60 p-2">
      {words}
    </Text>
  );
}

function MenuWords({ children }: { readonly children: ReactNode }) {
  return (
    <Text role="status" variant="sub" className="max-w-60 p-2">
      {children}
    </Text>
  );
}
