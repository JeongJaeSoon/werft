import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { MemberRow, WorkspaceRole } from "@werft-ai/contracts";
import { DEPARTED_MEMORY_KEPT_DAYS } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  RefusalNote,
  Link as TextLink,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { memberDepartureQuery, queryKeysOf } from "../api/queries.ts";
import { roleLabel } from "../auth/guard.tsx";
import { isStuck, WayForStuck } from "../components/company-account-apart.tsx";
import { useNotify } from "../components/toast.tsx";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";

/** What the ⋯ menu asked for, until it is confirmed or dropped. */
export type AskedOfMember = {
  readonly member: MemberRow;
  readonly to: "owner" | "member" | "disable" | "enable";
};

const WORDS: Record<
  AskedOfMember["to"],
  { title: MessageKey; confirm: MessageKey }
> = {
  owner: { title: "members.promoteTitle", confirm: "members.promote" },
  member: { title: "members.demoteTitle", confirm: "members.demote" },
  disable: { title: "members.disableTitle", confirm: "members.disable" },
  enable: { title: "members.enableTitle", confirm: "members.enable" },
};

const Line = ({ children }: { readonly children: ReactNode }) => (
  <span className="block [overflow-wrap:anywhere]">{children}</span>
);

/** Says what a change of a member's role or access does before it is made. */
export function MemberActionDialog({
  asked,
  open,
  busy,
  onClose,
  onConfirm,
  fallbackFocus,
}: {
  /** Kept while the dialog closes, which says it to the end. */
  readonly asked: AskedOfMember | null;
  readonly open: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (asked: AskedOfMember) => void;
  readonly fallbackFocus: () => HTMLElement | null;
}) {
  const { t } = useI18n();
  const words = WORDS[asked?.to ?? "disable"];
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={t(words.title, { name: asked?.member.display_name ?? "" })}
      consequence={asked === null ? null : <Consequence {...asked} />}
      confirmLabel={t(words.confirm)}
      cancelLabel={t("common.cancel")}
      tone={asked?.to === "disable" ? "danger" : "default"}
      busy={busy}
      onConfirm={() => {
        if (asked) onConfirm(asked);
      }}
      fallbackFocus={fallbackFocus}
    />
  );
}

function Consequence({ member, to }: AskedOfMember) {
  const { t } = useI18n();
  switch (to) {
    case "owner":
      return <Line>{t("members.promoteConsequence")}</Line>;
    case "member":
      return (
        <>
          <Line>{t("members.demoteConsequence")}</Line>
          <InvitesLost member={member} />
        </>
      );
    case "disable":
      return (
        <>
          <Line>{t("members.disableStops")}</Line>
          <Line>{t("members.disableConnections")}</Line>
          <Line>{t("members.disableSessions")}</Line>
          <Line>
            {t("members.disableMemory", { days: DEPARTED_MEMORY_KEPT_DAYS })}
          </Line>
          <LeftToSee member={member} />
        </>
      );
    case "enable":
      return <Returning member={member} />;
  }
}

/** Read as each dialog opens: what an earlier one counted may have changed. */
const useDeparture = (member: MemberRow) => {
  const { client } = useWerft();
  return useQuery({
    ...memberDepartureQuery(client, member.user_id),
    gcTime: 0,
  });
};

/** On no longer being an owner: the invites nobody can accept from then on. */
function InvitesLost({ member }: { readonly member: MemberRow }) {
  const { t } = useI18n();
  const { data, isPending } = useDeparture(member);
  if (isPending) return <Line>{t("members.demoteInvitesReading")}</Line>;
  if (data === undefined)
    return <Line>{t("members.demoteInvitesUnknown")}</Line>;
  return data.pending_invites > 0 ? (
    <Line>{t("members.demoteInvites", { count: data.pending_invites })}</Line>
  ) : null;
}

/** On being disabled: what falls to the rest of the team, when anything does. */
function LeftToSee({ member }: { readonly member: MemberRow }) {
  const { t } = useI18n();
  const { data, isPending } = useDeparture(member);
  const agents = data?.agents_without_manager ?? [];
  const invites = data?.pending_invites ?? 0;
  if (data !== undefined && agents.length === 0 && invites === 0) return null;
  return (
    <span className="mt-3 block">
      <span className="block font-medium text-foreground">
        {t("members.toSee")}
      </span>
      {isPending ? <Line>{t("members.toSeeReading")}</Line> : null}
      {!isPending && data === undefined ? (
        <Line>{t("members.toSeeUnknown")}</Line>
      ) : null}
      {agents.length > 0 ? (
        <Line>
          {t("members.toSeeAgents", {
            count: agents.length,
            agents: agents.map(({ name }) => name).join(", "),
          })}
        </Line>
      ) : null}
      {invites > 0 ? (
        <Line>{t("members.toSeeInvites", { count: invites })}</Line>
      ) : null}
    </span>
  );
}

function Returning({ member }: { readonly member: MemberRow }) {
  const { t } = useI18n();
  const account = member.company_account;
  const { new_account: anew, way_in: wayIn } = account ?? {};
  const teams = member.teams?.map((team) => team.name).join(", ");
  return (
    <>
      <Line>
        {t("members.enableRole", {
          role: member.primary_owner
            ? t("role.primaryOwner")
            : roleLabel(t, member.role as WorkspaceRole),
        })}
      </Line>
      {account && (anew || wayIn) ? (
        <span className="my-3 block text-foreground [overflow-wrap:anywhere]">
          {isStuck(account) ? (
            <WayForStuck account={account} off />
          ) : (
            t(
              anew
                ? "members.companyAccount.notLinked"
                : "members.companyAccount.connects",
            )
          )}
        </span>
      ) : null}
      {member.departure?.slack_deactivated ? (
        <span className="my-3 block text-foreground">
          {t("members.enableSlackOff")}
        </span>
      ) : null}
      {teams === undefined ? null : (
        <Line>
          {teams === ""
            ? t("members.enableNoTeams")
            : t("members.enableTeams", { teams })}
        </Line>
      )}
      <Line>{t("members.enableSessions")}</Line>
      <span className="mt-3 block">
        <Line>{t("members.enableGone")}</Line>
        {wayIn === "none" ? null : <Line>{t("members.enableReconnect")}</Line>}
      </span>
    </>
  );
}

/** What a phone's two lines of a member have no room for, each in full. */
export function MemberDetailsDialog({
  member,
  standing,
  open,
  onClose,
  returnFocus,
}: {
  readonly member: MemberRow | undefined;
  readonly standing:
    | {
        readonly state: ReactNode;
        readonly notes: readonly ReactNode[];
        readonly lastSeen: ReactNode;
        readonly teams: string | undefined;
      }
    | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly returnFocus: () => void;
}) {
  const { t } = useI18n();
  const facts: [MessageKey, ReactNode][] = [
    [
      "members.column.status",
      [standing?.state, ...(standing?.notes ?? [])].map((line, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a member's notes keep their order
        <Line key={at}>{line}</Line>
      )),
    ],
    ["members.column.email", member?.email],
    // An older server names no teams: that is not "none".
    [
      "members.column.teams",
      standing?.teams === "" ? t("members.noTeams") : standing?.teams,
    ],
    ["members.column.lastSeen", standing?.lastSeen],
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        closeLabel={t("common.close")}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogTitle>{member?.display_name}</DialogTitle>
        <dl className="flex flex-col gap-3">
          {facts.map(([name, value]) =>
            value ? (
              <div key={name}>
                <dt className="text-description text-muted-foreground">
                  {t(name)}
                </dt>
                <dd className="[overflow-wrap:anywhere]">{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

/** The services that may still take a token of a member who left, and where. */
export function UnconfirmedTokensDialog({
  member,
  open,
  onClose,
  returnFocus,
}: {
  readonly member: MemberRow | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  /** The button that opened it leaves with the last service said to be done. */
  readonly returnFocus: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const left =
    member?.token_revocations?.filter(({ state }) => state === "unconfirmed") ??
    [];
  const confirm = useMutation<unknown, ApiError, string>({
    mutationFn: (revocationId) =>
      unwrap(
        client.POST(
          "/v1/members/{user_id}/token-revocations/{revocation_id}/confirm",
          {
            params: {
              path: {
                user_id: member?.user_id ?? "",
                revocation_id: revocationId,
              },
            },
          },
        ),
      ),
    onSuccess: async () => {
      if (left.length <= 1) onClose();
      notify(t("members.tokens.confirmed"));
      await queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).members,
      });
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogTitle>{t("members.tokens.title")}</DialogTitle>
        <DialogDescription>
          {t("members.tokens.intro", { name: member?.display_name ?? "" })}
        </DialogDescription>
        <ul className="flex flex-col gap-3">
          {left.map((token) => (
            <li
              key={token.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="min-w-0">
                <span className="block font-medium [overflow-wrap:anywhere]">
                  {token.server_name}
                </span>
                <TextLink
                  className="[overflow-wrap:anywhere]"
                  href={token.server_origin}
                  target="_blank"
                  rel="noreferrer"
                  newTabLabel={t("members.frozen.newTab")}
                >
                  {token.server_origin}
                </TextLink>
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={confirm.isPending}
                busy={
                  confirm.isPending &&
                  confirm.variables === token.id &&
                  t("common.working")
                }
                aria-label={t("members.tokens.confirmFor", {
                  service: token.server_name,
                })}
                onClick={() => confirm.mutate(token.id)}
              >
                {t("members.tokens.confirm")}
              </Button>
            </li>
          ))}
        </ul>
        {confirm.error ? (
          <RefusalNote>{t(errorKey(confirm.error.code))}</RefusalNote>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
