import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentDetail,
  SessionDetail,
  SessionShareView,
  SetSessionShareResponse,
} from "@werft-ai/contracts";
import { agentQuery, myTeamsQuery, sessionShareQuery } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  RadioGroup,
  RadioGroupItem,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, useId, useState } from "react";
import { useMe } from "../auth/guard.tsx";
import { FormError } from "../components/auth-page.tsx";
import { reasonCode } from "../components/refusal.ts";
import { errorKey, useI18n } from "../i18n/i18n.tsx";
import {
  NewSessionButton,
  useNewSessionStart,
} from "./agent-detail/new-session.tsx";

type Choice = "workspace" | "team" | "people" | "private";
type ShareBody = {
  scope: Choice;
  user_ids?: string[];
  team_ids?: string[];
  expected_revision: number;
};

/**
 * After who sees a session, for the person who started it: a team's session
 * changes who on the team sees it, or narrows to them alone; a private one is
 * not widened, and goes on with the team in a new session instead. A key's
 * session is left to its admins, who change it over the API.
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
  if (share.scope === "private") {
    return session.agent ? <ContinueInTeam agentId={session.agent.id} /> : null;
  }
  const { scope } = share;
  if (scope === "workspace" || scope === "team" || scope === "people") {
    return (
      <ShareChange
        sessionId={session.id}
        share={share}
        scope={scope}
        inSlack={session.channel === "slack"}
      />
    );
  }
  return null;
}

function ContinueInTeam({ agentId }: { readonly agentId: string }) {
  const { client } = useWerft();
  // The session's screen reads it; drawn once the share is known, this would
  // ask a second time. An agent the viewer cannot read leaves no way to start
  // one from here.
  const agent = useQuery({ ...agentQuery(client, agentId), enabled: false });
  return agent.data ? <ContinueFrom detail={agent.data} /> : null;
}

function ContinueFrom({ detail }: { readonly detail: AgentDetail }) {
  return (
    <NewSessionButton
      start={useNewSessionStart(detail)}
      audienceLimited={detail.agent.audience_limited}
      continuing
    />
  );
}

const LABELS = {
  workspace: "session.shareChange.workspace",
  team: "session.shareChange.team",
  private: "session.shareChange.private",
} as const satisfies Record<Exclude<Choice, "people">, string>;

const HINTS = {
  workspace: "session.shareChange.workspaceHint",
  team: "session.shareChange.teamHint",
  people: "session.shareChange.peopleHint",
  private: "session.shareChange.privateWarning",
} as const satisfies Record<Choice, string>;

function ShareChange({
  sessionId,
  share,
  scope,
  inSlack,
}: {
  readonly sessionId: string;
  readonly share: SessionShareView;
  /** `share.scope`, one a team's session has. */
  readonly scope: "workspace" | "team" | "people";
  /** Started in a Slack thread, which only a `workspace` session keeps. */
  readonly inSlack: boolean;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const legendId = useId();
  const hintId = useId();
  const slackId = useId();
  const itemId = useId();
  const teamsId = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>(scope);
  const [teamIds, setTeamIds] = useState<readonly string[]>(share.team_ids);
  const [noTeam, setNoTeam] = useState(false);
  const mine = useQuery({ ...myTeamsQuery(client), enabled: open });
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
    },
    // A refusal may mean the share moved meanwhile: read it again.
    onError: () =>
      void queryClient.invalidateQueries({ queryKey: shareKey, exact: true }),
  });
  const myTeamIds = new Set((mine.data?.items ?? []).map((team) => team.id));
  // Teams named over the API that the person is not in are kept as named.
  const otherTeams = teamIds.filter((id) => !myTeamIds.has(id));
  const choices: readonly Choice[] =
    scope === "people"
      ? ["workspace", "team", "people", "private"]
      : ["workspace", "team", "private"];
  // A public channel's session goes back to following its channel.
  const channel = share.audience === "agent_users";
  const hint =
    choice !== "workspace"
      ? HINTS[choice]
      : channel
        ? "session.shareChange.channelHint"
        : share.audience_limited
          ? "session.shareChange.workspaceLimitedHint"
          : HINTS[choice];
  const leavesSlack =
    inSlack && scope === "workspace" && choice !== "workspace";
  const failure = save.error
    ? reasonCode(save.error) === "private_session"
      ? t("session.shareChange.privateRefused")
      : save.error.code === "REVISION_CONFLICT"
        ? t("session.shareChange.conflict")
        : t(errorKey(save.error.code))
    : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const expected = { expected_revision: share.revision };
    if (choice === "team" && teamIds.length === 0) {
      setNoTeam(true);
      return;
    }
    save.mutate(
      choice === "team"
        ? { scope: "team", team_ids: [...teamIds], ...expected }
        : choice === "people"
          ? { scope: "people", user_ids: [...share.user_ids], ...expected }
          : { scope: choice, ...expected },
    );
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
          setNoTeam(false);
          save.reset();
        }
      }}
    >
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
              onValueChange={(next) => {
                setChoice(next as Choice);
                setNoTeam(false);
              }}
              disabled={save.isPending}
              aria-labelledby={legendId}
              aria-describedby={leavesSlack ? `${hintId} ${slackId}` : hintId}
              className="grid gap-2"
            >
              {choices.map((value) => (
                <Field key={value} orientation="horizontal" className="w-auto">
                  <RadioGroupItem id={`${itemId}-${value}`} value={value} />
                  <FieldLabel htmlFor={`${itemId}-${value}`}>
                    {value === "people"
                      ? t(
                          share.user_ids.length === 1
                            ? "session.shareChange.people.one"
                            : "session.shareChange.people",
                          { count: share.user_ids.length },
                        )
                      : t(
                          value === "workspace" && channel
                            ? "session.shareChange.channel"
                            : LABELS[value],
                        )}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
            <FieldDescription id={hintId}>{t(hint)}</FieldDescription>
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
          {choice === "team" ? (
            <FieldSet aria-describedby={noTeam ? teamsId : undefined}>
              <FieldLegend variant="label">
                {t("session.shareChange.teams")}
              </FieldLegend>
              {mine.isPending ? (
                <Text variant="meta">
                  {t("session.shareChange.teamsLoading")}
                </Text>
              ) : mine.error ? (
                <Text variant="meta" role="alert">
                  {t("session.shareChange.teamsFailed")}
                </Text>
              ) : (mine.data?.items.length ?? 0) === 0 ? (
                <Text variant="meta">{t("session.shareChange.teamsNone")}</Text>
              ) : (
                (mine.data?.items ?? []).map((team) => (
                  <Field key={team.id} orientation="horizontal">
                    <Checkbox
                      id={`${teamsId}-${team.id}`}
                      checked={teamIds.includes(team.id)}
                      disabled={save.isPending}
                      onCheckedChange={(checked) => {
                        setNoTeam(false);
                        setTeamIds((now) =>
                          checked === true
                            ? [...now, team.id]
                            : now.filter((id) => id !== team.id),
                        );
                      }}
                    />
                    <FieldLabel htmlFor={`${teamsId}-${team.id}`}>
                      {team.name}
                    </FieldLabel>
                  </Field>
                ))
              )}
              {mine.data && otherTeams.length > 0 ? (
                <FieldDescription>
                  {t(
                    otherTeams.length === 1
                      ? "session.shareChange.teamsOther.one"
                      : "session.shareChange.teamsOther",
                    { count: otherTeams.length },
                  )}
                </FieldDescription>
              ) : null}
              <FieldError id={teamsId}>
                {noTeam ? t("session.shareChange.teamsRequired") : null}
              </FieldError>
            </FieldSet>
          ) : null}
          {failure ? <FormError>{failure}</FormError> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={save.isPending}>
                {t("session.shareChange.cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending
                ? t("session.shareChange.submitting")
                : choice === "private"
                  ? t("session.shareChange.narrow")
                  : t("session.shareChange.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
