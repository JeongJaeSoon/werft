import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { ChannelReadingSetting } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  buttonVariants,
  Field,
  FieldError,
  FieldLabel,
  Input,
  RowList,
  SettingRow,
  StatusText,
  Switch,
  Text,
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
import { ReasonButton } from "../auth/reason-button.tsx";
import {
  SLACK_APPROVALS_PATH,
  slackApprovalsQuery,
  useSlackApprovals,
} from "../components/slack-approvals.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./section-target.ts";
import { FormDialog } from "./settings-entries.tsx";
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
const WORDS = {
  channel_history_days: {
    title: "workspace.channelReadingDays",
    value: "workspace.channelReadingDaysValue",
    hint: "workspace.channelReadingDaysHint",
  },
  channel_history_posts: {
    title: "workspace.channelReadingPosts",
    value: "workspace.channelReadingPostsValue",
    hint: null,
  },
} as const satisfies Record<
  HistoryField,
  { title: MessageKey; value: MessageKey; hint: MessageKey | null }
>;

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
  const [refused, setRefused] = useState(false);
  const { max } = CHANNEL_HISTORY[name];
  const { title, value, hint } = WORDS[name];
  const range = t("workspace.channelReadingRange", { max });

  const submit = (form: FormData) => {
    const next = Number(form.get(name));
    const bad = !Number.isInteger(next) || next < 1 || next > max;
    setRefused(bad);
    if (bad) return;
    if (next === stored[name]) return setOpener(null);
    save.mutate({ [name]: next }, { onSuccess: () => setOpener(null) });
  };

  return (
    <>
      <SettingRow
        title={t(title)}
        description={hint ? t(hint) : undefined}
        actions={
          <>
            <Text as="span" variant="sub">
              {t(value, { count: stored[name] })}
            </Text>
            <ReasonButton
              className={buttonVariants({ variant: "outline", size: "sm" })}
              data-size="sm"
              reason={reason}
              aria-label={t("limits.changeOf", { name: t(title) })}
              disabled={!ready}
              onClick={(event) => {
                save.reset();
                setRefused(false);
                setOpener(event.currentTarget);
              }}
            >
              {t("limits.change")}
            </ReasonButton>
          </>
        }
      />
      <FormDialog
        open={opener !== null}
        onOpenChange={(open) => {
          if (!open) setOpener(null);
        }}
        opener={opener}
        pending={save.isPending}
        title={t(title)}
        description={hint ? t(hint) : range}
        error={save.error ? refusal(save.error) : null}
        submitLabel={t("limits.save")}
        pendingLabel={t("limits.saving")}
        onSubmit={submit}
      >
        <Field>
          {/* The window's title says it to whoever sees. */}
          <FieldLabel htmlFor={id} className="sr-only">
            {t(title)}
          </FieldLabel>
          <Input
            id={id}
            name={name}
            className="max-w-50"
            type="number"
            inputMode="numeric"
            // Said below in the reader's language, not by the browser.
            step="any"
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
  const reasonId = useId();
  const { stored, reason, save, refusal, ready } = useChannelReading(
    onOutcome,
    "workspace.channelSearchSaved",
  );
  const on = stored.channel_search;
  return (
    <RowList
      {...sectionTarget("slack-search")}
      variant="joined"
      aria-label={t("workspace.channelSearch")}
    >
      <SettingRow
        title={t("workspace.channelSearchLabel")}
        description={`${t("workspace.channelSearchDescription")} ${t("workspace.channelSearchHint")}`}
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
