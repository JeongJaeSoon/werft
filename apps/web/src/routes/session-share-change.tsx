import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  SessionDetail,
  SessionShareView,
  SetSessionShareResponse,
} from "@werft-ai/contracts";
import { sessionShareQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DisabledReason,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  RadioGroup,
  RadioGroupItem,
  RefusalNote,
} from "@werft-ai/ui";
import { type FormEvent, Fragment, useId, useState } from "react";
import { useMe } from "../auth/guard.tsx";
import { SESSION_SHARE_TARGET_LIMIT } from "../auth/limits.ts";
import { reasonCode } from "../components/refusal.ts";
import { useNotify } from "../components/toast.tsx";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import { CarryToTeam, useAgentHere } from "./session-carry.tsx";
import {
  type ManagingTeam,
  PeoplePicks,
  type Person,
  ShareNotes,
  TeamPicks,
  useShareAccess,
} from "./session-share-pick.tsx";

type Choice = "workspace" | "team" | "people" | "private";
type ShareBody = {
  scope: Choice;
  user_ids?: string[];
  team_ids?: string[];
  view_only_user_ids?: string[];
  view_only_team_ids?: string[];
  expected_revision: number;
};

/**
 * After who sees a session, for the person who started it: a team's session
 * changes who sees it, or narrows to them alone; a private one is not widened,
 * and goes on with the team in a new session instead. One that follows a
 * private channel says why it does not change. A key's session is left to its
 * managers, who change it over the API.
 */
export function SessionShareAction({
  session,
  share,
}: {
  readonly session: SessionDetail;
  readonly share: SessionShareView;
}) {
  const principal = useMe()?.principal;
  const me = principal?.kind === "user" ? principal.id : null;
  if (
    me === null ||
    session.channel === "api" ||
    session.created_by?.user_id !== me ||
    session.preview
  ) {
    return null;
  }
  if (share.scope === "private") return <CarryToTeam session={session} />;
  if (share.scope === "private_channel") return <ShareFollowsChannel />;
  const { scope } = share;
  if (scope === "workspace" || scope === "team" || scope === "people") {
    return (
      <ShareChange
        session={session}
        starterId={me}
        share={share}
        scope={scope}
      />
    );
  }
  return null;
}

function ShareTrigger() {
  const { t } = useI18n();
  return (
    <DialogTrigger asChild>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0 text-caption"
        aria-label={t("session.shareChange.label")}
      >
        {t("session.shareChange")}
      </Button>
    </DialogTrigger>
  );
}

function ShareFollowsChannel() {
  const { t } = useI18n();
  return (
    <Dialog>
      <ShareTrigger />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("session.shareChange.title")}</DialogTitle>
          <DialogDescription>
            {t("session.shareChange.channelFixed")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.close")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const CHOICES = ["workspace", "team", "people", "private"] as const;

const LABELS = {
  workspace: "session.shareChange.workspace",
  team: "session.shareChange.team",
  people: "session.shareChange.people",
  private: "session.shareChange.private",
} as const satisfies Record<Choice, string>;

const HINTS = {
  workspace: "session.shareChange.workspaceHint",
  team: "session.shareChange.teamHint",
  people: "session.shareChange.peopleHint",
  private: "session.shareChange.privateWarning",
} as const satisfies Record<Choice, string>;

const IN_CHANNEL_HINTS = {
  ...HINTS,
  team: "session.shareChange.teamInChannelHint",
  people: "session.shareChange.peopleInChannelHint",
} as const satisfies Record<Choice, string>;

function ShareChange({
  session,
  starterId,
  share,
  scope,
}: {
  readonly session: SessionDetail;
  readonly starterId: string;
  readonly share: SessionShareView;
  /** `share.scope`, one a team's session has. */
  readonly scope: "workspace" | "team" | "people";
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const sessionId = session.id;
  const agent = useAgentHere(session)?.agent;
  const managing: ManagingTeam | undefined = agent && {
    id: agent.managing_team_id,
    name: agent.managing_team_name,
  };
  const legendId = useId();
  const slackId = useId();
  const laterId = useId();
  const itemId = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>(scope);
  // Each kept while another choice is looked at.
  const [teamIds, setTeamIds] = useState<readonly string[]>(share.team_ids);
  const [userIds, setUserIds] = useState<readonly string[]>(share.user_ids);
  // A server from before the choice says nothing of it, and takes none.
  const offersView = share.view_only_user_ids !== undefined;
  const sharedToView = [
    ...(share.view_only_team_ids ?? []),
    ...(share.view_only_user_ids ?? []),
  ];
  const [viewIds, setViewIds] = useState<readonly string[]>(sharedToView);
  const viewOnly = offersView
    ? { ids: viewIds, onChange: setViewIds }
    : undefined;
  const viewsAmong = (ids: readonly string[]) =>
    ids.filter((id) => viewIds.includes(id));
  const [added, setAdded] = useState<readonly Person[]>([]);
  const { access, failed } = useShareAccess(
    sessionId,
    {
      teamIds: choice === "team" ? teamIds : [],
      userIds: choice === "people" ? userIds : [],
    },
    open,
  );
  const shareKey = sessionShareQuery(client, sessionId).queryKey;
  const save = useMutation<SetSessionShareResponse, ApiError, ShareBody>({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/sessions/{id}/share", {
          params: { path: { id: sessionId } },
          body,
        }),
      ) as Promise<SetSessionShareResponse>,
    onSuccess: (saved) => {
      queryClient.setQueryData(shareKey, saved.share);
      setOpen(false);
      notify(t("session.shareChange.saved"));
    },
    // A refusal may mean the share, or someone chosen, moved meanwhile: read
    // both again.
    onError: () => void queryClient.invalidateQueries({ queryKey: shareKey }),
  });
  // A public channel's session goes back to following its channel.
  const channel = share.audience === "agent_users";
  const inPrivateChannel = share.audience === "channel_members";
  const labelOf = (value: Choice) =>
    t(
      value === "workspace" && channel
        ? "session.shareChange.channel"
        : LABELS[value],
    );
  const hintOf = (value: Choice) =>
    value === "workspace" && !channel && share.audience_teams
      ? t("session.shareChange.workspaceTeamsHint", {
          teams: new Intl.ListFormat(locale).format(share.audience_teams),
        })
      : t(
          value !== "workspace"
            ? (inPrivateChannel ? IN_CHANNEL_HINTS : HINTS)[value]
            : channel
              ? "session.shareChange.channelHint"
              : share.audience_limited
                ? "session.shareChange.workspaceLimitedHint"
                : HINTS[value],
        );
  // Only a `workspace` session keeps the Slack thread it was started in.
  const leavesSlack =
    session.channel === "slack" &&
    scope === "workspace" &&
    choice !== "workspace";
  const failure = save.error
    ? reasonCode(save.error) === "private_session"
      ? t("session.shareChange.privateRefused")
      : reasonCode(save.error) === "private_channel_session"
        ? t("session.shareChange.channelRefused")
        : save.error.code === "REVISION_CONFLICT"
          ? t("session.shareChange.conflict")
          : save.error.status === 400
            ? t("session.shareChange.peopleInvalid")
            : t(errorKey(save.error.code))
    : null;
  const missing =
    choice === "team" && teamIds.length === 0
      ? t("session.shareChange.teamsRequired")
      : choice === "people" && userIds.length === 0
        ? t("session.shareChange.peopleRequired")
        : (choice === "team" ? teamIds : choice === "people" ? userIds : [])
              .length > SESSION_SHARE_TARGET_LIMIT
          ? t("session.shareChange.tooMany", {
              max: SESSION_SHARE_TARGET_LIMIT,
            })
          : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || missing !== undefined) return;
    save.mutate({
      scope: choice,
      ...(choice === "team" && {
        team_ids: [...teamIds],
        ...(offersView && { view_only_team_ids: viewsAmong(teamIds) }),
      }),
      ...(choice === "people" && {
        user_ids: [...userIds],
        ...(offersView && { view_only_user_ids: viewsAmong(userIds) }),
      }),
      expected_revision: share.revision,
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (save.isPending) return;
        setOpen(next);
        // Opened again, it starts from the share as now read.
        if (next) {
          setChoice(scope);
          setTeamIds(share.team_ids);
          setUserIds(share.user_ids);
          setViewIds(sharedToView);
          save.reset();
        }
      }}
    >
      <ShareTrigger />
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <form onSubmit={submit} className="grid min-w-0 gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("session.shareChange.title")}</DialogTitle>
            <DialogDescription>
              {t("session.shareChange.description")}
            </DialogDescription>
          </DialogHeader>
          <FieldSet>
            {/* The dialog's title says it on screen already. */}
            <FieldLegend id={legendId} variant="label" className="sr-only">
              {t("session.shareChange.title")}
            </FieldLegend>
            <RadioGroup
              value={choice}
              onValueChange={(next) => setChoice(next as Choice)}
              disabled={save.isPending}
              aria-labelledby={legendId}
              aria-describedby={
                inPrivateChannel ? laterId : leavesSlack ? slackId : undefined
              }
              className="grid gap-3"
            >
              {CHOICES.filter(
                (value) => value !== "workspace" || !inPrivateChannel,
              ).map((value) => (
                <Fragment key={value}>
                  <Field orientation="horizontal" className="max-md:py-1.5">
                    <RadioGroupItem id={`${itemId}-${value}`} value={value} />
                    <FieldContent>
                      <FieldLabel htmlFor={`${itemId}-${value}`}>
                        {labelOf(value)}
                      </FieldLabel>
                      <FieldDescription>{hintOf(value)}</FieldDescription>
                    </FieldContent>
                  </Field>
                  {value === "team" && choice === "team" ? (
                    <TeamPicks
                      managing={managing}
                      chosen={teamIds}
                      onChange={setTeamIds}
                      viewOnly={viewOnly}
                      access={access}
                      failed={failed}
                      disabled={save.isPending}
                    />
                  ) : null}
                  {value === "people" && choice === "people" ? (
                    <PeoplePicks
                      starterId={starterId}
                      named={share.user_ids}
                      added={added}
                      onAdd={(person) => setAdded((now) => [...now, person])}
                      chosen={userIds}
                      onChange={setUserIds}
                      viewOnly={viewOnly}
                      access={access}
                      failed={failed}
                      disabled={save.isPending}
                    />
                  ) : null}
                </Fragment>
              ))}
            </RadioGroup>
            {inPrivateChannel ? (
              <FieldDescription id={laterId}>
                {t("session.shareChange.channelLater")}
              </FieldDescription>
            ) : null}
            {leavesSlack ? (
              <FieldDescription id={slackId}>
                {/* One narrowed to its person alone is never widened again. */}
                {t(
                  choice === "private"
                    ? "session.shareChange.leavesSlackPrivate"
                    : "session.shareChange.leavesSlack",
                )}
              </FieldDescription>
            ) : null}
          </FieldSet>
          <ShareNotes
            choice={choice === "team" || choice === "people" ? choice : null}
            managing={managing}
            teamIds={teamIds}
            viewOnly={
              choice === "team"
                ? viewsAmong(teamIds)
                : choice === "people"
                  ? viewsAmong(userIds)
                  : []
            }
            access={access}
            failed={failed}
          />
          <RefusalNote>{failure}</RefusalNote>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={save.isPending}>
                {t("session.shareChange.cancel")}
              </Button>
            </DialogClose>
            <DisabledReason mode="control" reason={missing}>
              <Button
                type="submit"
                disabled={save.isPending}
                busy={save.isPending && t("session.shareChange.submitting")}
              >
                {choice === "private"
                  ? t("session.shareChange.narrow")
                  : t("session.shareChange.submit")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
