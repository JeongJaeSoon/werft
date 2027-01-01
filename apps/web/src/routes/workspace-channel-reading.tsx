import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { ChannelReadingSetting } from "@werft-ai/contracts";
import { takesNumber, useWerft, VALUES } from "@werft-ai/react";
import {
  Button,
  Field,
  FieldError,
  FieldLabel,
  RowAction,
  RowList,
  SettingInput,
  SettingRow,
  StatusText,
  Switch,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { queryKeys, queryKeysOf } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import {
  SLACK_APPROVALS_PATH,
  slackApprovalsQuery,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { limitsIn } from "../menu/setting-places.ts";
import { InstallationRows, useNumberText, useRangeText } from "./limit-row.tsx";
import { FormDialog } from "./settings-entries.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

/** What the server reads by until a value is saved; a test holds them equal. */
export const FIRST_HISTORY = {
  channel_history_days: 7,
  channel_history_posts: 50,
} as const satisfies Partial<ChannelReadingSetting>;
type HistoryField = keyof typeof FIRST_HISTORY;
const UNIT = {
  channel_history_days: "limits.unit.day",
  channel_history_posts: "limits.unit.post",
} as const satisfies Record<HistoryField, MessageKey>;

/** The setting as stored, why it cannot be changed, and its save. */
function useChannelReading(onOutcome: OnOutcome, saved: MessageKey) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const role = useRole();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);
  const stored: ChannelReadingSetting = {
    channel_history_days:
      workspace?.settings.channel_history_days ??
      FIRST_HISTORY.channel_history_days,
    channel_history_posts:
      workspace?.settings.channel_history_posts ??
      FIRST_HISTORY.channel_history_posts,
    channel_search: workspace?.settings.channel_search ?? true,
  };
  const save = useMutation<unknown, ApiError, Partial<ChannelReadingSetting>>({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/channel-reading", {
          params: { path: { id: workspace?.id ?? "" } },
          body,
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async () => {
      onOutcome({ kind: "notice", text: t(saved) });
      // What Slack apps are asked to hold follows the search switch.
      void queryClient.invalidateQueries({
        queryKey: queryKeysOf(client).agents,
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  const refusal = (error: ApiError) =>
    refusalText(t, error, "workspace.manage", role);
  return { stored, reason, save, refusal, ready: workspace !== undefined };
}

/** How far back, or how many posts at a time, agents read a Slack channel. */
export function ChannelReadingRow({
  name,
  onOutcome,
}: {
  readonly name: HistoryField;
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const id = useId();
  const { stored, reason, save, refusal, ready } = useChannelReading(
    onOutcome,
    "workspace.channelReadingSaved",
  );
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState(false);
  const numberText = useNumberText();
  const rule = VALUES[name];
  const range = useRangeText()(rule);
  const title = t(`setting.${name}.name`);
  const hint =
    name === "channel_history_days"
      ? t("workspace.channelReadingDaysHint")
      : undefined;

  const submit = (form: FormData) => {
    const next = Number(form.get(name));
    const bad = !takesNumber(rule, next);
    setRefused(bad);
    if (bad) return;
    if (next === stored[name]) return setOpen(false);
    save.mutate({ [name]: next }, { onSuccess: () => setOpen(false) });
  };

  return (
    <>
      <SettingRow
        id={name}
        title={title}
        description={hint}
        status={numberText(rule, stored[name])}
        locked={reason}
        opensAll
        actions={
          <RowAction
            aria-label={t("limits.changeOf", { name: title })}
            disabled={!ready}
            onClick={(event) => {
              save.reset();
              setRefused(false);
              setOpener(event.currentTarget);
              setOpen(true);
            }}
          >
            {t("limits.change")}
          </RowAction>
        }
      />
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        opener={opener}
        pending={save.isPending}
        title={title}
        description={hint ?? range}
        error={save.error ? refusal(save.error) : null}
        submitLabel={t("limits.save")}
        pendingLabel={t("limits.saving")}
        onSubmit={submit}
      >
        <Field>
          {/* The window's title says it to whoever sees. */}
          <FieldLabel htmlFor={id} className="sr-only">
            {title}
          </FieldLabel>
          <SettingInput
            kind="number"
            id={id}
            name={name}
            unit={t(UNIT[name], { value: "" }).trim()}
            required
            defaultValue={stored[name]}
            disabled={save.isPending}
          />
          <FieldError>{refused ? range : undefined}</FieldError>
        </Field>
      </FormDialog>
    </>
  );
}

/** Whether agents may search the public channels they are not in. */
export function ChannelSearch({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { stored, reason, save, refusal, ready } = useChannelReading(
    onOutcome,
    "workspace.channelSearchSaved",
  );
  const on = stored.channel_search;
  return (
    <RowList variant="joined" aria-label={t("connection.features")}>
      <SettingRow
        id="channel_search"
        title={t("setting.channel_search.name")}
        description={`${t("workspace.channelSearchDescription")} ${t("workspace.channelSearchHint")}`}
        locked={reason}
        control={
          <Switch
            checked={on}
            aria-disabled={save.isPending || undefined}
            disabled={!ready}
            onCheckedChange={(next) =>
              save.mutate(
                { channel_search: next },
                {
                  onError: (error) =>
                    onOutcome({ kind: "error", text: refusal(error) }),
                },
              )
            }
          />
        }
      />
      {on ? <SearchApprovalRow /> : null}
      <InstallationRows ids={limitsIn("slack", "slack-features")} />
    </RowList>
  );
}

/** Apps a sentence names before it counts the rest. */
const NAMED = 2;

/**
 * The apps the reader may approve that do not hold the search permission yet;
 * nothing while there is none.
 */
function SearchApprovalRow() {
  const { t } = useI18n();
  const { client } = useWerft();
  const { access } = useSlackApprovals();
  const workspaceId = useMe()?.workspace?.id;
  const lacking = useQuery({
    ...slackApprovalsQuery(client, workspaceId ?? "", {
      feature: "channel_search",
    }),
    enabled: access === "some" && workspaceId !== undefined,
  });
  const { items = [], total = 0 } = lacking.data ?? {};
  if (total === 0) return null;
  const shown = items
    .slice(0, NAMED)
    .map((app) => app.agent.name)
    .join(", ");
  return (
    <SettingRow
      title={t("workspace.channelSearchNeeds")}
      status={
        <StatusText status="wait">
          {t("workspace.channelSearchNeedsCount", { count: total })}
        </StatusText>
      }
      description={t("workspace.channelSearchNeedsHint", {
        apps:
          total > NAMED
            ? t("slackApprovals.andMore", {
                names: shown,
                count: total - NAMED,
              })
            : shown,
      })}
      actions={
        <Button asChild variant="outline" size="sm">
          <Link
            to={SLACK_APPROVALS_PATH}
            search={{ feature: "channel_search" }}
          >
            {t("slackApprovals.go")}
          </Link>
        </Button>
      }
    />
  );
}
