import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Link,
  useCanGoBack,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  HiddenConversationView,
  HidingConversationView,
  PreviewConversationHidingResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { sessionStateName } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  Code,
  DisabledReason,
  EmptyState,
  Field,
  FieldLabel,
  Page,
  PageBreadcrumb,
  PageBreadcrumbLink,
  RefusalNote,
  RowList,
  Section,
  SettingRow,
  Text,
} from "@werft-ai/ui";
import { ChevronRight, CircleStop, Lock } from "lucide-react";
import { useId, useState } from "react";
import { useHasPermission } from "../auth/guard.tsx";
import {
  ConversationHead,
  type ConversationNames,
  counted,
  HIDE_REASONS,
  type HideReason,
  hiddenConversationsKey,
  hiddenRefusalKey,
  ONE_COLUMN,
  ReasonChoice,
  reasonText,
  SessionLine,
  StepActions,
  staysRows,
  useConversationNames,
  useIsPrimaryOwner,
  useRereadHidden,
} from "../components/hidden-conversation.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider } from "../components/toast.tsx";
import { useI18n } from "../i18n/i18n.tsx";

export type HideConversationSearch = {
  /** An id or a link that names the conversation. */
  readonly conversation?: string;
};

export function hideConversationSearch(
  search: Record<string, unknown>,
): HideConversationSearch {
  return typeof search.conversation === "string"
    ? { conversation: search.conversation }
    : {};
}

/** What hiding one conversation does and leaves, before it is hidden. */
export function HideConversationScreen() {
  const { t } = useI18n();
  const { conversation = "" } = hideConversationSearch(
    useSearch({ strict: false }),
  );
  if (!useHasPermission("conversation.hide")) {
    return <StatusScreen kind="not-found" />;
  }
  return (
    <ToastProvider dismissLabel={t("common.dismiss")}>
      <Page
        title={t("hiddenConversations.hide")}
        breadcrumb={
          <PageBreadcrumb label={t("shell.breadcrumb")}>
            <PageBreadcrumbLink asChild>
              <Link to="/sessions/hidden">{t("hiddenConversations.nav")}</Link>
            </PageBreadcrumbLink>
          </PageBreadcrumb>
        }
      >
        <Named key={conversation} name={conversation} />
      </Page>
    </ToastProvider>
  );
}

/** Looks up what the address names. */
function Named({ name }: { readonly name: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const preview = useQuery({
    queryKey: [...hiddenConversationsKey(client), "preview", name],
    queryFn: async () =>
      (await unwrap(
        client.GET("/v1/workspace/conversation-hiding-preview", {
          params: { query: { conversation: name } },
        }),
      )) as PreviewConversationHidingResponse,
    enabled: name !== "",
    retry: false,
    // What runs and what is copied is read again for each hiding.
    staleTime: 0,
    gcTime: 0,
  });
  if (name === "" || preview.error) {
    const error = preview.error as ApiError | null;
    if (error && error.code !== "NOT_FOUND")
      return (
        <LoadFailure error={error} onRetry={() => void preview.refetch()} />
      );
    return <EmptyState title={t("hiddenConversations.findNone")} />;
  }
  if (preview.isPending) return <StatusScreen kind="loading" />;
  return preview.data.state === "hidden" ? (
    <EmptyState title={t("hiddenConversations.already")} />
  ) : (
    <Hiding name={name} conversation={preview.data.conversation} />
  );
}

function Hiding({
  name,
  conversation,
}: {
  readonly name: string;
  readonly conversation: HidingConversationView | null;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const navigate = useNavigate();
  const reread = useRereadHidden();
  const primary = useIsPrimaryOwner();
  const names = useConversationNames([conversation]);
  const [reason, setReason] = useState<HideReason | null>(null);
  const [kept, setKept] = useState<readonly string[]>([]);
  const hide = useMutation<HiddenConversationView, ApiError, HideReason>({
    mutationFn: async (picked) =>
      (await unwrap(
        client.POST("/v1/workspace/hidden-conversations", {
          body: {
            conversation: name,
            reason: picked,
            keep_session_ids: [...kept],
          },
        }),
      )) as HiddenConversationView,
    onSuccess: async ({ id }) => {
      void reread();
      await navigate({
        to: "/sessions/hidden",
        replace: true,
        state: (previous) => ({
          ...previous,
          hiddenConversations: { hid: { id, left: kept.length } },
        }),
      });
    },
  });
  const stays = conversation ? (
    staysRows(t, conversation, kept.length)
  ) : (
    <SettingRow
      title={t("hiddenConversations.slack")}
      description={t("hiddenConversations.staysUnseenHint")}
    />
  );
  return (
    <form
      noValidate
      className={ONE_COLUMN}
      onSubmit={(event) => {
        event.preventDefault();
        if (reason && !hide.isPending) hide.mutate(reason);
      }}
    >
      {conversation ? (
        <Seen conversation={conversation} names={names} primary={primary} />
      ) : (
        <Unseen name={name} />
      )}
      {conversation ? (
        <Copies
          conversation={conversation}
          names={names}
          kept={kept}
          onKeep={setKept}
        />
      ) : null}
      <Section title={t("hiddenConversations.reason")}>
        <ReasonChoice
          choices={HIDE_REASONS.map((one) => [one, reasonText(t, one)])}
          value={reason}
          onChange={setReason}
        />
      </Section>
      <div className="flex flex-col gap-3">
        {Array.isArray(stays) && stays.length === 0 ? null : (
          <Section title={t("hiddenConversations.stays")}>
            <RowList variant="joined">{stays}</RowList>
          </Section>
        )}
        <Text variant="meta">
          {t(
            primary
              ? "hiddenConversations.footOwner"
              : conversation
                ? "hiddenConversations.foot"
                : "hiddenConversations.footUnseen",
          )}
        </Text>
      </div>
      <RefusalNote>
        {hide.error ? t(hiddenRefusalKey(hide.error)) : null}
      </RefusalNote>
      <StepActions>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void navigate({ to: "/sessions/hidden" })
          }
        >
          {t("common.cancel")}
        </Button>
        <DisabledReason
          mode="control"
          reason={reason ? undefined : t("hiddenConversations.reasonNeeded")}
        >
          <Button type="submit" busy={hide.isPending && t("common.working")}>
            {t("hiddenConversations.ok")}
          </Button>
        </DisabledReason>
      </StepActions>
    </form>
  );
}

function Unseen({ name }: { readonly name: string }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-4">
      <Alert icon={<Lock strokeWidth={1.5} />}>
        <AlertDescription>
          {t("hiddenConversations.unseenHint")}
        </AlertDescription>
      </Alert>
      <div className="flex flex-col gap-1">
        <Text variant="meta">{t("hiddenConversations.given")}</Text>
        <Code className="wrap-anywhere">{name}</Code>
      </div>
      <Text>{t("hiddenConversations.leadUnseen")}</Text>
    </div>
  );
}

const STOPPED: readonly string[] = ["queued", "running", "needs_input"];

function Seen({
  conversation,
  names,
  primary,
}: {
  readonly conversation: HidingConversationView;
  readonly names: ConversationNames;
  readonly primary: boolean;
}) {
  const { t } = useI18n();
  const { sessions } = conversation;
  const running = sessions.filter(({ status }) => STOPPED.includes(status));
  const waiting = sessions.reduce((sum, one) => sum + one.waiting_count, 0);
  const opened = sessions.filter(({ relation }) => relation !== "copy");
  return (
    <div className="flex flex-col gap-4">
      <ConversationHead conversation={conversation} names={names} />
      {running.length + waiting > 0 ? (
        <Alert icon={<CircleStop strokeWidth={1.5} />}>
          <AlertDescription>
            {[
              running.length > 0
                ? counted(t, "hiddenConversations.stopsRun", running.length)
                : "",
              waiting > 0
                ? counted(t, "hiddenConversations.stopsAsk", waiting)
                : "",
              t("hiddenConversations.stopsStay"),
            ]
              .filter(Boolean)
              .join(" ")}
          </AlertDescription>
        </Alert>
      ) : null}
      <Text>
        {t(
          primary
            ? "hiddenConversations.leadOwner"
            : "hiddenConversations.lead",
        )}
      </Text>
      <details className="group">
        <summary className="flex min-h-7 w-fit max-lg:min-h-11 cursor-pointer list-none items-center gap-2 rounded-control text-control text-muted-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          {t("hiddenConversations.all")}
        </summary>
        <RowList variant="joined" className="mt-2">
          <SettingRow
            title={t("hiddenConversations.words")}
            description={t("hiddenConversations.wordsHint")}
          />
          {opened.length > 0 ? (
            <SettingRow
              title={counted(t, "hiddenConversations.opened", opened.length)}
              description={
                <span className="flex flex-col">
                  {opened.map((session) => (
                    <SessionLine
                      key={session.id}
                      id={session.id}
                      title={session.title}
                    >
                      {[
                        session.id === conversation.session_id
                          ? t("hiddenConversations.thisSession")
                          : session.agent_id !== conversation.agent_id
                            ? t("hiddenConversations.handed")
                            : "",
                        t(
                          `sessions.status.${sessionStateName({ admission_state: "active", ...session })}`,
                        ),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </SessionLine>
                  ))}
                </span>
              }
            />
          ) : null}
          <SettingRow
            title={t("hiddenConversations.files")}
            description={t("hiddenConversations.filesHint")}
          />
          <SettingRow
            title={t("hiddenConversations.memoryToo")}
            description={t("hiddenConversations.memoryTooHint")}
          />
          {conversation.in_channel_summary ? (
            <SettingRow
              title={t("hiddenConversations.summary")}
              description={t("hiddenConversations.summaryHint")}
            />
          ) : null}
        </RowList>
      </details>
    </div>
  );
}

/** The sessions forked from it or carrying it on, each hidden with it unless unticked. */
function Copies({
  conversation,
  names,
  kept,
  onKeep,
}: {
  readonly conversation: HidingConversationView;
  readonly names: ConversationNames;
  readonly kept: readonly string[];
  readonly onKeep: (kept: readonly string[]) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const copies = conversation.sessions.filter(
    ({ relation }) => relation === "copy",
  );
  if (copies.length === 0) return null;
  return (
    <Section
      title={t("hiddenConversations.withCopies")}
      description={t("hiddenConversations.withCopiesHint")}
    >
      <div className="flex flex-col">
        {copies.map((copy) => (
          <Field
            key={copy.id}
            orientation="horizontal"
            className="min-h-8 w-auto"
          >
            <Checkbox
              id={`${id}-${copy.id}`}
              checked={!kept.includes(copy.id)}
              onCheckedChange={(checked) =>
                onKeep(
                  checked === true
                    ? kept.filter((one) => one !== copy.id)
                    : [...kept, copy.id],
                )
              }
            />
            <FieldLabel htmlFor={`${id}-${copy.id}`} className="font-normal">
              <SessionLine id={copy.id} title={copy.title}>
                <span className="text-muted-foreground">
                  {names.person(copy.requested_by_user_id)}
                </span>
              </SessionLine>
            </FieldLabel>
          </Field>
        ))}
      </div>
    </Section>
  );
}
