import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { ChannelReadingSetting } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  SettingRow,
  SettingsSection,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { queryKeys, queryKeysOf } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { ReasonButton } from "../auth/reason-button.tsx";
import {
  SLACK_APPROVALS_PATH,
  slackApprovalsQuery,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

// The server's bounds and first values; the web takes contracts as types
// only, so a test keeps these equal to the contract's values.
export const CHANNEL_HISTORY = {
  channel_history_days: { first: 7, max: 90 },
  channel_history_posts: { first: 50, max: 100 },
} as const satisfies Partial<
  Record<keyof ChannelReadingSetting, { first: number; max: number }>
>;
type HistoryField = keyof typeof CHANNEL_HISTORY;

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
      CHANNEL_HISTORY.channel_history_days.first,
    channel_history_posts:
      workspace?.settings.channel_history_posts ??
      CHANNEL_HISTORY.channel_history_posts.first,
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
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });
  return { stored, reason, save, ready: workspace !== undefined };
}

/** How far back, and how many posts at a time, agents read a Slack channel. */
export function ChannelReading({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const id = useId();
  const { stored, reason, save, ready } = useChannelReading(
    onOutcome,
    "workspace.channelReadingSaved",
  );
  // Untouched, a field follows the server's value as it refreshes.
  const [draft, setDraft] = useState<Partial<Record<HistoryField, string>>>({});
  const [refused, setRefused] = useState<readonly HistoryField[]>([]);
  const shown = (field: HistoryField) => draft[field] ?? `${stored[field]}`;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const value = {
      channel_history_days: Number(shown("channel_history_days")),
      channel_history_posts: Number(shown("channel_history_posts")),
    };
    const fields = Object.keys(CHANNEL_HISTORY) as HistoryField[];
    const bad = fields.filter(
      (field) =>
        !Number.isInteger(value[field]) ||
        value[field] < 1 ||
        value[field] > CHANNEL_HISTORY[field].max,
    );
    setRefused(bad);
    const changed = fields.filter((field) => value[field] !== stored[field]);
    if (bad.length > 0 || changed.length === 0) return;
    save.mutate(
      Object.fromEntries(changed.map((field) => [field, value[field]])),
      { onSuccess: () => setDraft({}) },
    );
  };

  const field = (
    name: HistoryField,
    label: Parameters<typeof t>[0],
    hint?: Parameters<typeof t>[0],
  ) => {
    const { max } = CHANNEL_HISTORY[name];
    const bad = refused.includes(name);
    return (
      <Field>
        <FieldLabel htmlFor={`${id}${name}`}>{t(label)}</FieldLabel>
        <Input
          id={`${id}${name}`}
          className="max-w-50"
          type="number"
          inputMode="numeric"
          step={1}
          min={1}
          max={max}
          value={shown(name)}
          disabled={reason !== undefined || save.isPending}
          onChange={({ target }) =>
            setDraft((typed) => ({ ...typed, [name]: target.value }))
          }
        />
        {hint ? <FieldDescription>{t(hint)}</FieldDescription> : null}
        <FieldError>
          {bad ? t("workspace.channelReadingRange", { max }) : undefined}
        </FieldError>
      </Field>
    );
  };

  return (
    <SettingsSection
      {...sectionTarget("slack-reading")}
      title={t("workspace.channelReading")}
      description={t("workspace.channelReadingHint")}
      box
      onSubmit={submit}
      foot={
        <ReasonButton
          type="submit"
          className={buttonVariants({ size: "sm" })}
          reason={reason}
          aria-disabled={save.isPending || undefined}
          disabled={!ready}
        >
          {t("workspace.save")}
        </ReasonButton>
      }
    >
      {field(
        "channel_history_days",
        "workspace.channelReadingDays",
        "workspace.channelReadingDaysHint",
      )}
      {field("channel_history_posts", "workspace.channelReadingPosts")}
    </SettingsSection>
  );
}

/** Whether agents may search the public channels they are not in. */
export function ChannelSearch({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const reasonId = useId();
  const { stored, reason, save, ready } = useChannelReading(
    onOutcome,
    "workspace.channelSearchSaved",
  );
  const on = stored.channel_search;
  return (
    <SettingsSection
      {...sectionTarget("slack-search")}
      title={t("workspace.channelSearch")}
      description={t("workspace.channelSearchDescription")}
      rows={
        <>
          <SettingRow
            title={t("workspace.channelSearchLabel")}
            description={t("workspace.channelSearchHint")}
            meta={
              reason === undefined ? undefined : (
                <Text as="div" variant="meta" id={reasonId}>
                  {reason}
                </Text>
              )
            }
            status={
              <Text as="div" variant="meta" aria-hidden="true">
                {t(on ? "workspace.switchOn" : "workspace.switchOff")}
              </Text>
            }
            control={
              <Switch
                checked={on}
                aria-label={t("workspace.channelSearchLabel")}
                aria-describedby={reason === undefined ? undefined : reasonId}
                aria-disabled={save.isPending || undefined}
                disabled={reason !== undefined || !ready}
                onCheckedChange={(next) =>
                  save.mutate({ channel_search: next })
                }
              />
            }
          />
          {on ? <SearchApprovalRow /> : null}
        </>
      }
    />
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
      title={t("workspace.channelSearchNeeds", { count: total })}
      badge={
        <StatusText status="wait">
          {t("slackApprovals.state.needs_approval")}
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
