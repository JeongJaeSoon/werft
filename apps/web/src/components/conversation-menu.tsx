import { useQuery } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type { SessionSummary } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import type { SessionHostMenu } from "@werft-ai/react/blocks";
import { RowMenu, RowMenuItem, Skeleton, Text } from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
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
} {
  const { t } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const reread = useRereadHidden();
  const [deleting, setDeleting] = useState(false);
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
              setDeleting(true);
            }}
          >
            {t("hiddenConversations.delete")}
          </RowMenuItem>
        )
      : undefined,
    dialog: deleting ? (
      <DeleteConversationDialog
        conversation={conversation}
        leave={leave}
        onClose={() => setDeleting(false)}
      />
    ) : null,
  };
}

/** The ⋯ of a talk's or a thread's title line; none where neither is allowed. */
export function ConversationMenu({
  conversation,
  leave,
}: {
  readonly conversation: string;
  readonly leave?: () => unknown;
}) {
  const { t } = useI18n();
  const { items, adminItems, dialog } = useConversationActs(conversation, {
    ...(leave ? { leave } : {}),
  });
  return (
    <>
      {items || adminItems ? (
        <RowMenu label={t("hiddenConversations.menu")}>
          {(close) => (
            <>
              {items?.(close)}
              {adminItems?.(close)}
            </>
          )}
        </RowMenu>
      ) : null}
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
  const { items, adminItems, dialog, loading, error } = useConversationActs(
    session.id,
    { asked },
  );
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

function MenuWords({ children }: { readonly children: ReactNode }) {
  return (
    <Text role="status" variant="sub" className="max-w-60 p-2">
      {children}
    </Text>
  );
}
