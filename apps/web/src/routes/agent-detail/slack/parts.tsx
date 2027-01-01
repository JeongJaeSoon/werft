import { Link as RouterLink } from "@tanstack/react-router";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  ConfirmDialog,
  DangerZoneRow,
  Link,
  RefusalNote,
  Text,
} from "@werft-ai/ui";
import { useHasPermission, useMe } from "../../../auth/guard.tsx";
import { settingsLine } from "../../../components/settings-id.tsx";
import { SlackAppCheck } from "../../../components/slack-app-check.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import type { SlackApp } from "./actions.ts";
import { SLACK_WARNING_KEY, slackFailure, teamsOf } from "./shared.ts";

type Warning = NonNullable<SlackApp["app"]["data"]>["warnings"][number];

/**
 * At most one reason sessions would fail, after any change of the token. One
 * of another Slack workspace is another user's too, which then goes unsaid.
 */
export function SlackWarnings({ slack }: { readonly slack: SlackApp }) {
  const { t } = useI18n();
  const change = slack.record?.token_team_changed;
  const warnings = (slack.app.data?.warnings ?? []).filter(
    ({ code }) => !(change && code === "config_token_issuer_changed"),
  );
  return (
    <>
      {/* Which of the two it says waits for whether the app is installed. */}
      {change && slack.identities.data ? (
        <Alert variant="amber">
          <AlertTitle>{t("slack.teamChanged.title")}</AlertTitle>
          <AlertDescription className="wrap-anywhere">
            {t(
              slack.identity
                ? "slack.teamChanged.installed"
                : "slack.teamChanged.notInstalled",
              teamsOf(change),
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {warnings.map((warning) => (
        <SlackWarning key={warning.code} warning={warning} />
      ))}
    </>
  );
}

function SlackWarning({ warning }: { readonly warning: Warning }) {
  const { t } = useI18n();
  const body = (vars: { settings: string }) =>
    t(SLACK_WARNING_KEY[warning.code].body, {
      ...vars,
      previous: "previous_user_id" in warning ? warning.previous_user_id : "",
      user: "user_id" in warning ? warning.user_id : "",
    });
  return (
    <Alert variant="amber">
      <AlertTitle>{t(SLACK_WARNING_KEY[warning.code].title)}</AlertTitle>
      <AlertDescription className="wrap-anywhere">
        {"settings_id" in warning
          ? settingsLine(body, warning.settings_id)
          : body({ settings: "" })}
      </AlertDescription>
    </Alert>
  );
}

/** Why the create button is off: the workspace's token is missing or unusable. */
export function SlackTokenBlock({
  id,
  block,
}: {
  readonly id: string;
  readonly block: "unset" | "needs_reentry";
}) {
  const { t } = useI18n();
  const manageWorkspace = useHasPermission("workspace.manage");
  return (
    <p id={id} className="m-0 text-muted-foreground">
      <span>{t(`slack.configToken.${block}`)}</span>{" "}
      {manageWorkspace ? (
        <Link asChild underline="always">
          <RouterLink to="/settings/workspace/integrations/slack">
            {t("slack.configToken.settings")}
          </RouterLink>
        </Link>
      ) : (
        t("slack.configToken.askAdmin")
      )}
    </p>
  );
}

/** An app whose creation was cut short; a workspace owner makes it again. */
export function SlackAppCutShort({
  slack: { connect, busy },
  name,
}: {
  readonly slack: SlackApp;
  /** The agent's name, which Slack would list the app under. */
  readonly name: string;
}) {
  const { t } = useI18n();
  const manageWorkspace = useHasPermission("workspace.manage");
  return (
    <SlackAppCheck
      name={name}
      action={
        manageWorkspace ? (
          <Button
            type="button"
            disabled={busy}
            once={true}
            busy={connect.isPending && t("slack.working")}
            onClick={() => connect.mutate()}
          >
            {t("slack.appCheck.recreate")}
          </Button>
        ) : null
      }
    >
      {manageWorkspace
        ? t("slack.appCheck.cutShort", { name })
        : t("slack.appCheck.askAdmin")}
    </SlackAppCheck>
  );
}

const REMOVAL = {
  delete: {
    mutation: "remove",
    title: "slack.delete",
    consequence: "slack.deleteWarning",
  },
  revoke: {
    mutation: "revoke",
    title: "slack.revoke",
    consequence: "slack.revokeWarning",
  },
} as const;

/** Confirms deleting the app, or disconnecting it from Slack. */
export function SlackRemovalDialog({
  slack,
  action,
  open,
  onOpenChange,
}: {
  readonly slack: SlackApp;
  readonly action: keyof typeof REMOVAL;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const words = REMOVAL[action];
  const mutation = slack[words.mutation];
  const appId = slack.record?.app_id;
  const change =
    action === "delete" ? slack.record?.token_team_changed : undefined;
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(words.title)}
      consequence={t(words.consequence)}
      target={appId ? `${t("slack.appId")} ${appId}` : undefined}
      confirmLabel={t(words.title)}
      cancelLabel={t("common.cancel")}
      tone="danger"
      busy={mutation.isPending}
      onConfirm={() =>
        mutation.mutate(undefined, { onSuccess: () => onOpenChange(false) })
      }
    >
      {change ? (
        <Text>{t("slack.teamChanged.delete", teamsOf(change))}</Text>
      ) : null}
      {mutation.error ? (
        <RefusalNote>{slackFailure(mutation.error, t)}</RefusalNote>
      ) : null}
    </ConfirmDialog>
  );
}

/** The danger zone's rows: disconnect while installed, then delete. */
export function SlackDangerRows({
  slack,
  onRevoke,
  onDelete,
}: {
  readonly slack: SlackApp;
  readonly onRevoke: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  const me = useMe();
  const { record, identity, busy } = slack;
  return (
    <>
      {identity ? (
        <DangerZoneRow
          title={t("slack.revokeTitle")}
          description={t("slack.revokeWarning")}
          actionLabel={t("slack.revoke")}
          disabled={busy}
          onAction={onRevoke}
        />
      ) : null}
      <DangerZoneRow
        title={t("slack.deleteTitle")}
        description={t("slack.deleteWarning")}
        actionLabel={t("workspace.delete")}
        // A delete that failed in Werft leaves the app "deleting";
        // asking again is how it finishes.
        disabled={busy || record?.state === "creating" || !me?.workspace}
        onAction={onDelete}
      />
    </>
  );
}
