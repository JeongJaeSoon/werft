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
import { useNotify } from "../components/toast.tsx";
import { docsSiteUrl } from "../docs-site.ts";
import { errorKey, type MessageKey, useI18n } from "../i18n/i18n.tsx";

/** What the ⋯ menu asked for, until it is confirmed or dropped. */
export type AskedOfMember = {
  readonly member: MemberRow;
  readonly to: "owner" | "member" | "disable" | "enable";
  /** What was shown at first no longer held, so nothing was done yet. */
  readonly again?: boolean;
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

function Consequence({ member, to, again }: AskedOfMember) {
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
      return (
        <>
          {again ? (
            <span role="alert" className="mb-3 block text-foreground">
              {t("members.companyAccount.again")}
            </span>
          ) : null}
          <Returning member={member} />
          <Unsure member={member} />
        </>
      );
  }
}

/** On coming back with a new company account that cannot be told to be theirs. */
function Unsure({ member }: { readonly member: MemberRow }) {
  const { t, locale } = useI18n();
  const provider = member.company_account?.unsure_at;
  return provider ? (
    <span className="mt-3 block text-foreground [overflow-wrap:anywhere]">
      {t("members.companyAccount.unsure", { provider })}{" "}
      <TextLink
        underline="always"
        href={`${docsSiteUrl(locale)}run-server/self-hosting/sso/#auto-deactivation`}
        target="_blank"
        rel="noreferrer"
        newTabLabel={t("shell.docsNewTab")}
      >
        {t("members.companyAccount.unsureHow")}
      </TextLink>
    </span>
  ) : null;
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
  const teams = member.teams?.map((team) => team.name).join(", ");
  return (
    <>
      <Line>
        {member.company_account?.new_account && member.role !== "member"
          ? t("members.companyAccount.asMember")
          : t("members.enableRole", {
              role: member.primary_owner
                ? t("permissions.owner")
                : roleLabel(t, member.role as WorkspaceRole),
            })}
      </Line>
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
        <Line>{t("members.enableReconnect")}</Line>
      </span>
    </>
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
