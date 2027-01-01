import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type components, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  FieldSet,
  Input,
  RefusalNote,
  RowAction,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { resendHeaders } from "../../../api/retry.ts";
import { useManagesAgent } from "../../../components/agent-access.tsx";
import { useListDraft } from "../../../components/list-draft.ts";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey, useSlackBots } from "./queries.ts";
import { slackFailure, slackReason } from "./shared.ts";

type SlackBot =
  components["schemas"]["GetSlackAppBotsResponse"]["items"][number];

/** The bots whose direct mentions the agent answers, picked from Slack's list. */
export function SlackAllowedBots({
  agentId,
  notify,
}: {
  readonly agentId: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const manages = useManagesAgent();
  const bots = useSlackBots(agentId);
  const key = [...slackKey(client, agentId), "bots"];
  const [picking, setPicking] = useState(false);
  const items = bots.data?.items ?? [];
  const allowed = items.filter((bot) => bot.allowed);
  const draft = useListDraft(allowed.map((bot) => bot.user_id));
  const put = (body: components["schemas"]["PutSlackAppBotsRequest"]) =>
    unwrap(
      client.PUT("/v1/agents/{id}/slack/app/bots", {
        params: { path: { id: agentId } },
        headers: resendHeaders(),
        body,
      }),
    );
  const save = useMutation({
    mutationFn: () =>
      put({ add_user_ids: draft.add, remove_user_ids: draft.remove }),
    onSuccess: (saved) => {
      cache.setQueryData(key, saved);
      setPicking(false);
      notify(t("slack.botsSaved"));
    },
    // Slack's list may have moved on; read it again either way.
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  const unverified = items.some((bot) => bot.state === "unverified");
  const lost = bots.isError && !bots.data;
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");
  const typedId = useId();
  // Slack's list stopped short: a bot past it is added by its id, which the
  // server looks up. It saves at once, beside what is saved already, so the
  // ticks not yet saved stay as they are.
  const add = useMutation({
    mutationFn: (id: string) => put({ add_user_ids: [id] }),
    onSuccess: (saved) => {
      cache.setQueryData(key, saved);
      setTyped("");
      notify(t("slack.botAdded"));
    },
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  // One at a time: each answers the list, and the later answer is shown.
  const busy = save.isPending || add.isPending;
  const addTyped = () => {
    const id = typed.trim();
    setTypedError("");
    add.reset();
    if (!/^[UW][A-Z0-9]{2,20}$/.test(id)) {
      setTypedError(t("slack.botIdInvalid"));
      return;
    }
    // Saved already, or live: ticked, since sending it again repeats the id.
    if (
      items.some(
        (bot) => bot.user_id === id && (bot.allowed || bot.state === "active"),
      )
    ) {
      draft.set(id, true);
      setTyped("");
      return;
    }
    add.mutate(id);
  };
  const open = () => {
    save.reset();
    add.reset();
    setTyped("");
    setTypedError("");
    draft.reset();
    setPicking(true);
  };
  return (
    <>
      <SettingRow
        title={t("slack.bots")}
        description={t("slack.botsHint")}
        badge={
          unverified ? (
            <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
          ) : undefined
        }
        status={
          lost
            ? "—"
            : bots.data
              ? allowed.length === 0
                ? t("slack.botsNone")
                : t("slack.botsCount", { count: allowed.length })
              : undefined
        }
        locked={manages ? undefined : t("guard.only.agentManager")}
        result={
          bots.error ? (
            <LoadFailure
              error={bots.error}
              guidance={slackReason(bots.error, t)}
              kept={bots.data !== undefined}
              onRetry={() => void bots.refetch()}
            />
          ) : undefined
        }
        details={
          unverified || allowed.length > 0 ? (
            <>
              {unverified ? (
                <Text variant="sub">{t("slack.botsUnverifiedHint")}</Text>
              ) : null}
              {allowed.length > 0 ? (
                <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                  {allowed.map((bot) => (
                    <li key={bot.user_id}>
                      <BotName bot={bot} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : undefined
        }
        actions={
          lost || !manages ? undefined : (
            <RowAction
              // Opening resets both writes; one still running stays tracked.
              disabled={!bots.isSuccess || busy}
              onClick={open}
            >
              {t("slack.botsEdit")}
            </RowAction>
          )
        }
      />
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("slack.botsTitle")}</DialogTitle>
            <DialogDescription>{t("slack.botsDialogHint")}</DialogDescription>
          </DialogHeader>
          {save.error ? (
            <RefusalNote>{slackFailure(save.error, t)}</RefusalNote>
          ) : null}
          {items.length === 0 ? (
            <Text>{t("slack.botsEmpty")}</Text>
          ) : (
            // -m-1 p-1 keeps the checkboxes' focus ring (4px out) from being cut by the scroll box.
            <FieldSet className="-m-1 max-h-80 overflow-y-auto p-1">
              {items.map((bot) => (
                <Field key={bot.user_id} orientation="horizontal">
                  <Checkbox
                    id={`slack-bot-${bot.user_id}`}
                    checked={draft.isOn(bot.user_id)}
                    // A bot Slack lost can be let go but not picked again.
                    disabled={bot.state === "gone" && !draft.isOn(bot.user_id)}
                    onCheckedChange={(checked) =>
                      draft.set(bot.user_id, checked === true)
                    }
                  />
                  <FieldLabel htmlFor={`slack-bot-${bot.user_id}`}>
                    <BotName bot={bot} />
                  </FieldLabel>
                </Field>
              ))}
            </FieldSet>
          )}
          {bots.data?.truncated ? (
            <Field>
              <FieldLabel htmlFor={typedId}>{t("slack.botAddById")}</FieldLabel>
              <FieldDescription>{t("slack.botsTruncated")}</FieldDescription>
              <div className="flex gap-2">
                <Input
                  id={typedId}
                  value={typed}
                  maxLength={21}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="U0123ABCD"
                  aria-invalid={typedError !== "" || add.isError}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (!busy) addTyped();
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || typed.trim() === ""}
                  onClick={addTyped}
                >
                  {t("slack.botAdd")}
                </Button>
              </div>
              <RefusalNote>
                {typedError || (add.error && slackFailure(add.error, t))}
              </RefusalNote>
            </Field>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setPicking(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={busy}
              onClick={() => {
                if (draft.add.length + draft.remove.length > 0) save.mutate();
                else setPicking(false);
              }}
            >
              {t("slack.botsSave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function BotName({ bot }: { readonly bot: SlackBot }) {
  const { t } = useI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Text as="span">{bot.name ?? bot.user_id}</Text>
      {bot.state === "gone" ? (
        <Badge variant="gray">{t("slack.botGone")}</Badge>
      ) : bot.state === "unverified" ? (
        <Badge variant="gray">{t("slack.botUnverified")}</Badge>
      ) : null}
    </span>
  );
}
