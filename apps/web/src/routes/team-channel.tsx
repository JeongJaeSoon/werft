import type { TeamView } from "@werft-ai/contracts";
import {
  Button,
  FieldError,
  Input,
  SettingsSection,
  StatusText,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { refusalText, useRole } from "../auth/guard.tsx";
import { FormRow } from "../components/form-row.tsx";
import {
  parseSlackChannelId,
  useSetTeamManagingChannel,
} from "../components/team-channel.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * The Slack channel where the agents this team manages announce themselves.
 * Everyone who reads the team sees it; `canSet` (a manager, or a member of
 * the team) turns it into a form.
 */
export function TeamChannel({
  team,
  canSet,
}: {
  readonly team: TeamView;
  readonly canSet: boolean;
}) {
  const { t } = useI18n();
  const notify = useNotify();
  const role = useRole();
  const id = useId();
  const saved = team.managing_slack_channel_id ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const set = useSetTeamManagingChannel(team.id);
  const typed = draft ?? saved ?? "";
  const changed = typed.trim() !== (saved ?? "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (set.isPending || !changed) return;
    const next = typed.trim() === "" ? null : parseSlackChannelId(typed);
    if (next === null && typed.trim() !== "") {
      setInvalid(true);
      return;
    }
    set.mutate(next, {
      onSuccess: () => {
        setDraft(null);
        notify(
          next === null
            ? t("teams.channel.cleared")
            : t("teams.channel.saved", { channel: next }),
        );
      },
      onError: (error) =>
        notify(refusalText(t, error, "team.manage", role), {
          tone: "error",
          persistent: true,
        }),
    });
  };

  return (
    <SettingsSection
      title={t("teams.channel.title")}
      titleAs="h3"
      description={t("teams.channel.description")}
      onSubmit={canSet ? submit : undefined}
      foot={
        canSet ? (
          <>
            <Text as="span" variant="meta">
              {changed ? t("teams.channel.pending") : t("teams.channel.clean")}
            </Text>
            {/* aria-disabled, not disabled: Enter on it keeps the focus there. */}
            <Button
              type="submit"
              size="sm"
              aria-disabled={set.isPending || !changed || undefined}
            >
              {set.isPending ? t("settings.saving") : t("settings.save")}
            </Button>
          </>
        ) : undefined
      }
    >
      <FormRow label={t("teams.channel.label")} hint={t("teams.channel.hint")}>
        <Text as="div" variant="meta">
          <span className="sr-only">{t("teams.channel.state")}: </span>
          <StatusText status={saved === null ? "wait" : "done"}>
            {saved === null
              ? t("teams.channel.none")
              : t("teams.channel.current", { channel: saved })}
          </StatusText>
        </Text>
        {canSet ? (
          <>
            <Input
              name="managing-slack-channel"
              className="max-w-80"
              autoComplete="off"
              spellCheck={false}
              placeholder={t("teams.channel.placeholder")}
              value={typed}
              aria-label={t("teams.channel.label")}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? `${id}-error` : undefined}
              onChange={(event) => {
                setInvalid(false);
                setDraft(event.target.value);
              }}
            />
            <FieldError id={`${id}-error`}>
              {invalid ? t("teams.channel.invalid") : undefined}
            </FieldError>
          </>
        ) : null}
      </FormRow>
    </SettingsSection>
  );
}
