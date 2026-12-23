import type { TeamView } from "@werft-ai/contracts";
import { Field, RowAction, SettingRow, StatusText } from "@werft-ai/ui";
import { useState } from "react";
import { refusalText, useRole } from "../auth/guard.tsx";
import {
  type ChannelPick,
  pickOf,
  SlackChannelPicker,
} from "../components/slack-channel-picker.tsx";
import { useSetTeamManagingChannel } from "../components/team-channel.ts";
import { useNotify } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { FormDialog } from "./settings-entries.tsx";

/**
 * The Slack channel where the agents this team manages announce themselves.
 * Everyone who reads the team sees it; `canSet` (a manager, or a member of
 * the team) adds the way to change it.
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
  const saved = team.managing_slack_channel_id ?? null;
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  // Null while the dialog is closed.
  const [pick, setPick] = useState<ChannelPick | null>(null);
  const [invalid, setInvalid] = useState(false);
  const set = useSetTeamManagingChannel(team.id);

  const submit = () => {
    if (pick === null) return;
    const blank = pick.text.trim() === "";
    // Text that names no channel yet: an unpicked name, or not a channel id.
    if (!blank && pick.channelId === null) {
      setInvalid(true);
      return;
    }
    const next = blank ? null : pick.channelId;
    if (next === saved) {
      setPick(null);
      return;
    }
    set.mutate(next, {
      onSuccess: () => {
        setPick(null);
        notify(
          next === null
            ? t("teams.channel.cleared")
            : t("teams.channel.saved", { channel: next }),
        );
      },
    });
  };

  return (
    <>
      <SettingRow
        title={t("teams.channel.title")}
        description={t("teams.channel.description")}
        meta={
          <StatusText status={saved === null ? "wait" : "done"}>
            {saved === null
              ? t("teams.channel.none")
              : t("teams.channel.current", { channel: saved })}
          </StatusText>
        }
        actions={
          canSet ? (
            <RowAction
              aria-label={t("teams.channel.change")}
              onClick={(event) => {
                set.reset();
                setInvalid(false);
                setOpener(event.currentTarget);
                setPick(pickOf(saved ?? ""));
              }}
            >
              {t("teams.change")}
            </RowAction>
          ) : undefined
        }
      />
      <FormDialog
        open={pick !== null}
        onOpenChange={(open) => {
          if (!open) setPick(null);
        }}
        opener={opener}
        pending={set.isPending}
        title={t("teams.channel.change")}
        description={t("teams.channel.hint")}
        error={
          set.error ? refusalText(t, set.error, "team.manage", role) : null
        }
        submitLabel={t("settings.save")}
        pendingLabel={t("settings.saving")}
        onSubmit={submit}
      >
        {pick === null ? null : (
          // A Field ties the picker's error text to its input.
          <Field>
            <SlackChannelPicker
              teamId={team.id}
              pick={pick}
              label={t("teams.channel.label")}
              invalid={invalid}
              onChange={(picked) => {
                setInvalid(false);
                setPick(picked);
              }}
            />
          </Field>
        )}
      </FormDialog>
    </>
  );
}
