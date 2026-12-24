import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, isApiError, unwrap } from "@werft-ai/client";
import type { Invite } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  RowAction,
  StatusText,
  TableCell,
  TableHead,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import {
  firstMembersQuery,
  invitesQuery,
  memberSummariesQuery,
  queryKeysOf,
} from "../api/queries.ts";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { INACTIVE_ROW_CLASS } from "../components/inactive-member.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { MemberTableFrame, SummaryDot } from "../components/member-table.tsx";
import { RoleBadge } from "../components/role-badge.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import {
  memberRefusal,
  NoPeople,
  PeopleToolbar,
  peopleSearch,
  type RoleFilter,
} from "./members.tsx";

/**
 * The 초대 tab: invites still waiting and those whose time has passed. Accepted
 * and withdrawn ones are history the audit log keeps. A lost link is never
 * sent again; its invite is withdrawn and a new one made.
 */
export function InvitesScreen() {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("member.manage");
  const role = useRole();
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const invites = useQuery({ ...invitesQuery(client), enabled: manages });
  // The head's invite button is gone when this read fails, as on 구성원.
  const probe = useQuery({ ...firstMembersQuery(client), enabled: manages });

  if (!manages) return null;

  const open =
    invites.data?.items.filter(
      ({ status }) => status === "pending" || status === "expired",
    ) ?? [];
  // The whole list is here, so it is searched here.
  const term = query.trim().toLowerCase();
  const shown = open.filter(
    (invite) =>
      invite.email.toLowerCase().includes(term) &&
      (roleFilter === "all" || invite.role === roleFilter),
  );
  const failed = [invites.error, probe.error].find(
    (error) => error && !isApiError(error, "FORBIDDEN"),
  );

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {open.length > 0 ? (
        <PeopleToolbar
          searchLabel={t("members.invites.search")}
          query={query}
          onQuery={setQuery}
          role={roleFilter}
          onRole={setRoleFilter}
        />
      ) : null}
      {invites.isPending ? (
        <StatusScreen kind="loading" />
      ) : isApiError(invites.error, "FORBIDDEN") ? (
        <FormError>{memberRefusal(t, invites.error, role)}</FormError>
      ) : invites.data ? (
        <InviteTable
          items={shown}
          empty={
            <NoPeople
              title={t(
                term === ""
                  ? "members.invites.empty"
                  : "members.invites.noMatch",
              )}
              searched={term !== ""}
              role={roleFilter}
              onClear={() => setQuery("")}
            />
          }
        />
      ) : null}
      {failed ? (
        <LoadFailure
          error={failed}
          onRetry={() => {
            if (invites.error) void invites.refetch();
            if (probe.error) void probe.refetch();
          }}
        />
      ) : null}
    </div>
  );
}

function InviteTable({
  items,
  empty,
}: {
  readonly items: readonly Invite[];
  /** Stands in for the table while it has no rows. */
  readonly empty: ReactNode;
}) {
  const { t, locale } = useI18n();
  const notify = useNotify();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [withdrawing, setWithdrawing] = useState<Invite | null>(null);
  const senderIds = [...new Set(items.map((invite) => invite.invited_by))];
  const senders = useQuery({
    ...memberSummariesQuery(client, senderIds),
    enabled: senderIds.length > 0,
  });

  const withdraw = useMutation<unknown, ApiError, Invite>({
    mutationFn: (invite) =>
      unwrap(
        client.DELETE("/v1/invites/{id}", {
          params: { path: { id: invite.id } },
        }),
      ),
    onSuccess: async (_result, invite) => {
      notify(t("members.invites.withdrawn", { email: invite.email }));
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).invites,
      });
    },
    // The confirmation has closed: the person reads why it did not happen.
    onError: (error) =>
      notify(memberRefusal(t, error, role), {
        tone: "error",
        persistent: true,
      }),
    onSettled: () => setWithdrawing(null),
  });

  return (
    <>
      {items.length === 0 ? (
        empty
      ) : (
        <MemberTableFrame
          label={t("members.invites.tableLabel")}
          headers={
            <>
              <TableHead scope="col">{t("members.column.email")}</TableHead>
              <TableHead scope="col">{t("members.column.status")}</TableHead>
              <TableHead scope="col">
                {t("members.invites.column.sender")}
              </TableHead>
              <TableHead scope="col">
                {t("members.invites.column.when")}
              </TableHead>
              <TableHead scope="col" variant="actions">
                <span className="sr-only">{t("members.column.actions")}</span>
              </TableHead>
            </>
          }
        >
          {items.map((invite) => {
            const lapsed = invite.status === "expired";
            const state = t(
              lapsed
                ? "members.invites.state.expired"
                : "members.invites.state.pending",
            );
            const sender = senders.data?.items.find(
              (member) => member.user_id === invite.invited_by,
            )?.display_name;
            const expires = (
              <>
                {t("members.invites.expires")}{" "}
                <TableTime value={invite.expires_at} locale={locale} />
              </>
            );
            return (
              <TableRow
                key={invite.id}
                inactive={lapsed}
                className={lapsed ? INACTIVE_ROW_CLASS : undefined}
                data-invite-id={invite.id}
              >
                <TableCell
                  summary={
                    <>
                      {state}
                      {sender ? (
                        <>
                          <SummaryDot />
                          {t("members.invites.column.sender")} {sender}
                        </>
                      ) : null}
                      <SummaryDot />
                      {expires}
                    </>
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Text as="span" weight="medium" truncate>
                      {invite.email}
                    </Text>
                    {invite.role === "member" ? null : (
                      <RoleBadge role={invite.role} />
                    )}
                  </span>
                </TableCell>
                <TableCell>
                  <StatusText status={lapsed ? "idle" : "wait"}>
                    {state}
                  </StatusText>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {sender}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <TableTime value={invite.created_at} locale={locale} />
                  <SummaryDot />
                  {expires}
                </TableCell>
                <TableCell variant="actions" keepOnPhone={true}>
                  {lapsed ? null : (
                    <RowAction
                      aria-label={t("members.invites.withdrawFor", {
                        email: invite.email,
                      })}
                      disabled={withdraw.isPending}
                      onClick={() => setWithdrawing(invite)}
                    >
                      {t("members.invites.withdraw")}
                    </RowAction>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </MemberTableFrame>
      )}
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => {
          if (!open && !withdraw.isPending) setWithdrawing(null);
        }}
        title={t("members.invites.withdrawTitle", {
          email: withdrawing?.email ?? "",
        })}
        consequence={t("members.invites.withdrawConsequence")}
        confirmLabel={t("members.invites.withdraw")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        busy={withdraw.isPending}
        onConfirm={() => {
          if (withdrawing) withdraw.mutate(withdrawing);
        }}
        // The row left with its invite, and the search with the last row.
        fallbackFocus={() => peopleSearch() ?? document.querySelector("main")}
      />
    </>
  );
}
