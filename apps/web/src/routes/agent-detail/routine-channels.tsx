import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { LookAroundChannelSkip } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  RefusalNote,
  Text,
} from "@werft-ai/ui";
import { useEffect, useState } from "react";
import { resendHeaders } from "../../api/retry.ts";
import { useRole } from "../../auth/guard.tsx";
import { useListDraft } from "../../components/list-draft.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import {
  labelOf,
  type Routine,
  routineRefusal,
  routinesKey,
  runsKey,
} from "./routines.tsx";
import {
  slackKey,
  useSlackBindings,
  useSlackChannels,
} from "./slack/queries.ts";
import { slackReason } from "./slack/shared.ts";

/** Why a channel is not one to watch. */
const CHANNEL_REASON = {
  private_channel: "agent.routines.channel.private_channel",
  external_shared: "agent.routines.channel.external_shared",
  sharing_unconfirmed: "agent.routines.channel.sharing_unconfirmed",
  channel_off: "agent.routines.channel.channel_off",
  not_in_channel: "agent.routines.channel.not_in_channel",
  outsiders_here: "agent.routines.channel.outsiders_here",
  unavailable: "agent.routines.channel.unavailable",
} as const satisfies Record<LookAroundChannelSkip, MessageKey>;

/** The channels a look-around routine watches, by id; not one withheld. */
export const watchedChannels = (routine: Routine): string[] =>
  (routine.sources ?? []).flatMap((source) =>
    source.kind === "channel" && source.channel_id !== null
      ? [source.channel_id]
      : [],
  );

/** Whether it watches a channel the reader is not told of. */
const watchesWithheld = (routine: Routine): boolean =>
  (routine.sources ?? []).some(
    (source) => source.kind === "channel" && source.channel_id === null,
  );

/** The server judges each pick; a row says beforehand what the lists tell. */
export function PickChannels({
  agentId,
  routine,
  channelOf,
  home,
  onClose,
  onSaved,
}: {
  readonly agentId: string;
  readonly routine: Routine;
  readonly channelOf: (id: string) => string;
  /** The home channel's name; null while there is none. */
  readonly home: string | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const watched = watchedChannels(routine);
  const draft = useListDraft(watched);
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 300);
    return () => clearTimeout(timer);
  }, [input]);
  const bindings = useSlackBindings(agentId);
  const channels = useSlackChannels(agentId, query);
  // Kept across searches, so one picked and searched away is still named.
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const listed = channels.data?.pages.flatMap((page) => page.items) ?? [];
  // Private channels cannot be picked, so the search's are not offered; one
  // watched already is said as `channelOf` is told it, and can be dropped.
  const offered = listed.filter((channel) => !channel.is_private);
  const nameOf = (id: string) =>
    offered.find((channel) => channel.id === id)?.name ?? names[id];
  const shownName = (id: string) => {
    const name = nameOf(id);
    return name === undefined ? channelOf(id) : `#${name}`;
  };
  const save = useMutation({
    mutationFn: () =>
      unwrap(
        client.PUT("/v1/routines/{id}/channels", {
          params: { path: { id: routine.id } },
          headers: resendHeaders(),
          body: {
            add_channel_ids: draft.add,
            remove_channel_ids: draft.remove,
          },
        }),
      ),
    onSuccess: async (saved) => {
      await Promise.all(
        [
          routinesKey(client, agentId),
          runsKey(client, routine.id),
          [...slackKey(client, agentId), "bindings"],
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      if (saved.refused.length === 0) onSaved();
      else draft.reset();
    },
  });
  const blockedWhy = (id: string): LookAroundChannelSkip | null => {
    const channel = listed.find((one) => one.id === id);
    const binding = bindings.data?.items.find(
      (one) => one.external_surface_id === id,
    );
    if (channel?.is_private) return "private_channel";
    if (channel?.external_shared) return "external_shared";
    return binding?.mode === "off" || binding?.listen === "off"
      ? "channel_off"
      : null;
  };
  const rows = [
    ...new Set([
      ...(query === "" ? [...watched, ...draft.on] : []),
      ...offered.map((channel) => channel.id),
    ]),
  ];
  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("agent.routines.pick.title")}</DialogTitle>
          <DialogDescription>{t("agent.routines.pick.hint")}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel>{t("slack.search")}</FieldLabel>
          <Input
            value={input}
            maxLength={80}
            onChange={(event) => setInput(event.target.value)}
          />
        </Field>
        {channels.error ? (
          <LoadFailure
            error={channels.error}
            guidance={slackReason(channels.error, t)}
            kept
            onRetry={() => void channels.refetch()}
          />
        ) : null}
        <div
          className="flex max-h-80 min-w-0 flex-col gap-3 overflow-y-auto"
          aria-busy={channels.isFetching || input.trim() !== query}
        >
          {rows.map((id) => {
            const on = draft.isOn(id);
            const why = blockedWhy(id);
            const joins =
              listed.find((channel) => channel.id === id)?.is_member === false;
            const note = why
              ? t(CHANNEL_REASON[why])
              : joins
                ? t(
                    on
                      ? "agent.routines.pick.joining"
                      : "agent.routines.pick.joins",
                  )
                : null;
            return (
              <Field key={id} orientation="horizontal">
                <Checkbox
                  checked={on}
                  // One watched already can always be dropped.
                  disabled={why !== null && !on}
                  onCheckedChange={(checked) => {
                    const name = nameOf(id);
                    if (name) setNames((kept) => ({ ...kept, [id]: name }));
                    draft.set(id, checked === true);
                  }}
                />
                <FieldLabel className="min-w-0 flex-wrap wrap-anywhere">
                  {shownName(id)}
                  {note ? (
                    <Text as="span" variant="sub">
                      {note}
                    </Text>
                  ) : null}
                </FieldLabel>
              </Field>
            );
          })}
          {channels.isSuccess && !channels.hasNextPage && rows.length === 0 ? (
            <p className="m-0">{t("slack.noChannels")}</p>
          ) : null}
          {channels.data?.pages.some((page) => page.stale || page.truncated) ? (
            <Text variant="sub">{t("slack.partial")}</Text>
          ) : null}
          {channels.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              disabled={channels.isFetching}
              onClick={() => void channels.fetchNextPage()}
            >
              {t("slack.more")}
            </Button>
          ) : null}
        </div>
        {watchesWithheld(routine) ? (
          <Text variant="sub">{t("agent.routines.pick.withheld")}</Text>
        ) : null}
        <Text variant="sub">
          {home === null
            ? t("agent.routines.pick.noHome")
            : t("agent.routines.pick.home", { channel: home })}
        </Text>
        {save.data && save.data.refused.length > 0 ? (
          <Alert variant="amber" role="alert">
            {save.data.refused.map((refused) => {
              const why = labelOf(CHANNEL_REASON, refused.reason);
              return (
                <AlertDescription key={refused.channel_id}>
                  {t("agent.routines.pick.refused", {
                    channel: shownName(refused.channel_id),
                  })}
                  {why ? ` ${t(why)}` : null}
                </AlertDescription>
              );
            })}
          </Alert>
        ) : null}
        {save.error ? (
          <RefusalNote>
            {routineRefusal(t, save.error as ApiError, role)}
          </RefusalNote>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            aria-disabled={save.isPending || undefined}
            onClick={() => {
              if (save.isPending) return;
              if (draft.add.length + draft.remove.length > 0) save.mutate();
              else onClose();
            }}
          >
            {t("settings.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
