import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  ListMemberApiKeysResponse,
  MemberApiKey,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  EmptyState,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  GridTable,
  GridTableCell,
  type GridTableColumnAlign,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RowAction,
  TableTime,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { useId, useRef, useState } from "react";

import { scopedKey } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { PagedListFooter } from "../components/paged-list-footer.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";

// The contract's; the web takes contracts as types only, so a test pins it.
export const REVOKE_REASON_MAX = 1000;

const COLUMNS = "minmax(0,1fr) max-content max-content max-content";
const ALIGN: readonly GridTableColumnAlign[] = [
  "start",
  "start",
  "start",
  "action",
];

/** The revoke was turned down, so the key is as it was. */
const refused = (error: ApiError) =>
  error.status === 403 || error.status === 404;

/** One member's personal keys, for an admin to revoke one of. */
export function MemberKeysScreen() {
  const { t } = useI18n();
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <MemberKeys />
    </ToastProvider>
  );
}

function MemberKeys() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const manages = useHasPermission("member.manage");
  const { userId = "" } = useParams({ strict: false });
  const queryKey = scopedKey(client, "member-api-keys", userId);
  const keys = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      unwrap(
        client.GET("/v1/members/{user_id}/api-keys", {
          params: {
            path: { user_id: userId },
            query: pageParam ? { cursor: pageParam } : {},
          },
        }),
      ) as Promise<ListMemberApiKeysResponse>,
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    enabled: manages,
  });
  const [revoking, setRevoking] = useState<MemberApiKey | null>(null);
  // The row that opened the dialog is gone once its key is revoked.
  const heading = useRef<HTMLHeadingElement>(null);

  if (!manages) return <StatusScreen kind="forbidden" />;

  const items = keys.data?.pages.flatMap((page) => page.items) ?? [];
  const member = keys.data?.pages[0]?.member.display_name;
  const nameOf = (key: MemberApiKey) => key.name ?? t("apiKeys.unnamed");

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <PageBreadcrumb label={t("shell.breadcrumb")}>
          <PageBreadcrumbLink asChild={true}>
            <Link to="/members" activeOptions={{ exact: true }}>
              {t("members.tab.members")}
            </Link>
          </PageBreadcrumbLink>
          {member === undefined ? null : <span>{member}</span>}
        </PageBreadcrumb>
        <h2 ref={heading} tabIndex={-1} className="m-0 font-medium text-body">
          {t("members.keys.title")}
        </h2>
        {member === undefined ? null : (
          <Text variant="meta">
            {t("members.keys.intro", { name: member })}
          </Text>
        )}
      </div>
      {keys.isPending ? (
        <StatusScreen kind="loading" />
      ) : keys.data === undefined ? (
        <LoadFailure error={keys.error} onRetry={() => void keys.refetch()} />
      ) : (
        <div className="flex flex-col gap-4">
          {items.length === 0 ? (
            <EmptyState className="w-full" title={t("members.keys.empty")} />
          ) : (
            <GridTable
              aria-label={t("members.keys.title")}
              columns={COLUMNS}
              align={ALIGN}
              narrowAt={640}
              narrowCards={true}
              framed={true}
            >
              <GridTableHeader>
                <GridTableColumnHeader>
                  {t("members.keys.column.name")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("members.keys.column.created")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("members.keys.column.lastUsed")}
                </GridTableColumnHeader>
                <GridTableColumnHeader>
                  {t("members.column.actions")}
                </GridTableColumnHeader>
              </GridTableHeader>
              {items.map((key) => (
                <GridTableRow key={key.id} data-key-id={key.id}>
                  <GridTableCell className="min-w-0">
                    <Text
                      as="span"
                      weight="medium"
                      className="[overflow-wrap:anywhere]"
                    >
                      {nameOf(key)}
                    </Text>
                  </GridTableCell>
                  <GridTableCell cardLabel={t("members.keys.column.created")}>
                    <TableTime value={key.created_at} locale={locale} />
                  </GridTableCell>
                  <GridTableCell cardLabel={t("members.keys.column.lastUsed")}>
                    {key.last_used_at === null ? (
                      t("members.keys.neverUsed")
                    ) : (
                      <TableTime value={key.last_used_at} locale={locale} />
                    )}
                  </GridTableCell>
                  <GridTableCell raised={true}>
                    <RowAction
                      variant="danger"
                      aria-label={t("apiKeys.revokeFor", { key: nameOf(key) })}
                      onClick={() => setRevoking(key)}
                    >
                      {t("apiKeys.revoke")}
                    </RowAction>
                  </GridTableCell>
                </GridTableRow>
              ))}
            </GridTable>
          )}
          <PagedListFooter list={keys} />
        </div>
      )}
      {revoking === null ? null : (
        <RevokeDialog
          userId={userId}
          keyId={revoking.id}
          keyName={nameOf(revoking)}
          memberName={member ?? ""}
          onClose={() => setRevoking(null)}
          onRevoked={async () => {
            notify(t("members.keys.revoked", { key: nameOf(revoking) }));
            await queryClient.invalidateQueries({ queryKey });
          }}
          onUnconfirmed={() => void queryClient.invalidateQueries({ queryKey })}
          fallbackFocus={() => heading.current}
        />
      )}
    </div>
  );
}

function RevokeDialog({
  userId,
  keyId,
  keyName,
  memberName,
  onClose,
  onRevoked,
  onUnconfirmed,
  fallbackFocus,
}: {
  readonly userId: string;
  readonly keyId: string;
  readonly keyName: string;
  readonly memberName: string;
  readonly onClose: () => void;
  readonly onRevoked: () => Promise<void>;
  readonly onUnconfirmed: () => void;
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const fieldId = useId();
  const hintId = useId();
  // Kept while the dialog is open, so a failed revoke loses nothing typed.
  const [reason, setReason] = useState("");
  const [blank, setBlank] = useState(false);
  const tooLong = reason.trim().length > REVOKE_REASON_MAX;
  const max = REVOKE_REASON_MAX.toLocaleString(locale);
  const revoke = useMutation<unknown, ApiError, string>({
    mutationFn: (why) =>
      unwrap(
        client.POST("/v1/members/{user_id}/api-keys/{key_id}/revoke", {
          params: { path: { user_id: userId, key_id: keyId } },
          body: { reason: why },
        }),
      ),
    onSuccess: async () => {
      await onRevoked();
      onClose();
    },
    // The server may have revoked the key and only its answer got lost.
    onError: (error) => {
      if (!refused(error)) onUnconfirmed();
    },
  });
  const confirm = () => {
    if (revoke.isPending) return;
    const why = reason.trim();
    if (why === "") {
      setBlank(true);
      return;
    }
    if (!tooLong) revoke.mutate(why);
  };
  const failure = revoke.error;

  return (
    <ConfirmDialog
      open={true}
      onOpenChange={(open) => {
        if (!open && !revoke.isPending) onClose();
      }}
      title={t("members.keys.revokeTitle", { key: keyName })}
      consequence={
        <>
          {t("members.keys.revokeStops")} {t("members.keys.revokeUndo")}{" "}
          {t("members.keys.revokeShown")}{" "}
          {t("members.keys.revokeKeeps", { name: memberName })}
        </>
      }
      confirmLabel={t("members.keys.revokeConfirm")}
      cancelLabel={t("common.cancel")}
      tone="danger"
      role="alertdialog"
      busy={revoke.isPending}
      onConfirm={confirm}
      fallbackFocus={fallbackFocus}
    >
      <Field>
        <FieldLabel htmlFor={fieldId}>{t("members.keys.reason")}</FieldLabel>
        <Textarea
          id={fieldId}
          rows={3}
          value={reason}
          readOnly={revoke.isPending}
          required={true}
          aria-describedby={hintId}
          onChange={(event) => {
            setReason(event.target.value);
            setBlank(false);
          }}
        />
        <FieldDescription id={hintId}>
          {t("members.keys.reasonHint", { max })}
        </FieldDescription>
        <FieldError>
          {blank
            ? t("members.keys.reasonRequired")
            : tooLong
              ? t("members.keys.reasonTooLong", { max })
              : null}
        </FieldError>
      </Field>
      {failure ? (
        <FormError>
          {refused(failure)
            ? t(errorKey(failure.code))
            : t("members.keys.revokeFailed")}
        </FormError>
      ) : null}
    </ConfirmDialog>
  );
}
