import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type ApiClient,
  type ApiError,
  isApiError,
  unwrap,
} from "@werft-ai/client";
import type {
  Assistant,
  SaveAssistantResponse,
  UsageBreakdownResponse,
  UsagePeopleResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Button,
  Checkbox,
  DangerZone,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  Page,
  SegmentedControl,
  SegmentedControlItem,
  SettingsSection,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  usePhonePlaces,
} from "@werft-ai/ui";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { assistantQuery } from "../api/assistant.ts";
import { connectionsQuery, queryKeysOf, scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import {
  AGENT_FORM,
  ConnectionSelect,
  ModelSelect,
  modelOptions,
} from "../components/agent-card-form.tsx";
import { AssistantState } from "../components/assistant.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import { useTeamChoices } from "../components/managing-team.tsx";
import { StatusScreen } from "../components/status-screen.tsx";
import { ToastProvider, useNotify } from "../components/toast.tsx";
import { errorKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import {
  AgentBudget,
  BUDGET_USD_MAX,
  budgetUsdOf,
  useAgentBudget,
} from "./agent-detail/budget.tsx";
import { AgentDangerZone } from "./agent-detail/delete-agent.tsx";
import {
  EmergencyStopBanner,
  EmergencyStopButton,
} from "./agent-detail/emergency-stop.tsx";
import { saveFailureText } from "./agent-detail/held-settings.tsx";
import { LandOnHash } from "./agent-detail/placement.tsx";
import {
  useInstalledNotice,
  useSlackApp,
} from "./agent-detail/slack/actions.ts";
import { SlackAppSection, SlackDangerBody } from "./agent-detail/slack/app.tsx";
import { SECTION } from "./agent-detail/slack/shared.ts";
import { UsableByRows, useAgentUsage } from "./agent-detail/usable-by.tsx";

/** What a link to the budget points at. */
const BUDGET_ANCHOR = "set-budget";

/** Where an owner turns the workspace's assistant on, once, and sets it. */
export function AssistantSettingsScreen(): ReactNode {
  const { t } = useI18n();
  const { client } = useWerft();
  const manages = useHasPermission("workspace.manage");
  const read = useQuery({ ...assistantQuery(client), enabled: manages });
  const assistant = read.data?.assistant;
  return (
    <Page
      title={<span data-page-name="">{t("assistant.name")}</span>}
      titleAside={
        assistant === undefined ? undefined : (
          <span className="max-md:hidden">
            <AssistantState assistant={assistant} />
          </span>
        )
      }
      description={t("assistant.settings.about")}
    >
      <ToastProvider dismissLabel={t("common.dismiss")}>
        {!manages ? (
          <StatusScreen kind="forbidden" />
        ) : assistant === undefined ? (
          read.isPending ? (
            <StatusScreen kind="loading" />
          ) : (
            <LoadFailure
              error={read.error}
              onRetry={() => void read.refetch()}
            />
          )
        ) : assistant === null ? (
          <TurnOn />
        ) : (
          <Settings key={assistant.id} assistant={assistant} />
        )}
      </ToastProvider>
    </Page>
  );
}

/** Keeps what a save answered, and reads again what shows it. */
function useSaved() {
  const { client } = useWerft();
  const cache = useQueryClient();
  return ({ assistant }: SaveAssistantResponse) => {
    cache.setQueryData(assistantQuery(client).queryKey, { assistant });
    void cache.invalidateQueries({ queryKey: queryKeysOf(client).agents });
  };
}

function refused(t: Translate, error: ApiError, role: string | undefined) {
  return error.code === "ALREADY_EXISTS"
    ? t("assistant.settings.alreadyOn")
    : error.code === "BAD_REQUEST" || error.code === "UNSUPPORTED_CAPABILITY"
      ? `${t(errorKey(error.code))} ${error.message}`
      : refusalText(t, error, "workspace.manage", role);
}

interface ModelPick {
  readonly connection_id: string;
  readonly model: string;
}

/** The connection and one of its models. */
function ModelFields({
  value,
  onChange,
}: {
  readonly value: ModelPick;
  readonly onChange: (value: ModelPick) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const catalog = useQuery(connectionsQuery(client));
  if (catalog.data === undefined)
    return catalog.isPending ? (
      <Skeleton label={t("agentCard.modelsLoading")} />
    ) : (
      <LoadFailure
        error={catalog.error}
        onRetry={() => void catalog.refetch()}
      />
    );
  const modelsOf = (id: string) =>
    catalog.data.items.find((connection) => connection.id === id);
  return (
    <>
      <ConnectionSelect
        connections={catalog.data.items}
        value={value.connection_id}
        onChange={(connection_id) =>
          onChange({
            connection_id,
            model: modelsOf(connection_id)?.models.includes(value.model)
              ? value.model
              : "",
          })
        }
      />
      <ModelSelect
        options={modelOptions(modelsOf(value.connection_id), value.model)}
        value={value.model}
        error={undefined}
        onChange={(model) => onChange({ ...value, model })}
      />
    </>
  );
}

const WHO = [
  ["workspace", "agentUsage.workspace"],
  ["private", "agentUsage.chosen"],
] as const;

function TurnOn() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const notify = useNotify();
  const cache = useQueryClient();
  const saved = useSaved();
  const { choices, error: teamsError } = useTeamChoices();
  const [scope, setScope] = useState<"workspace" | "private">("workspace");
  const [teamIds, setTeamIds] = useState<readonly string[]>([]);
  const [budget, setBudget] = useState("");
  const [budgetError, setBudgetError] = useState<string>();
  const [pick, setPick] = useState<ModelPick>({ connection_id: "", model: "" });
  const budgetInput = useRef<HTMLInputElement>(null);
  const who = useId();
  const budgetId = useId();
  const turnOn = useMutation<SaveAssistantResponse, ApiError, number>({
    mutationFn: (monthly_budget_usd) =>
      unwrap(
        client.POST("/v1/assistant", {
          body: {
            ...pick,
            monthly_budget_usd,
            usage: {
              scope,
              teams: scope === "private" ? teamIds.map((id) => ({ id })) : [],
            },
          },
        }),
      ) as Promise<SaveAssistantResponse>,
    onSuccess: (answer) => {
      saved(answer);
      if (answer.assistant.ready) notify(t("assistant.settings.turnedOn"));
    },
    onError: (error) => {
      // Another owner was first: what they turned on takes this form's place.
      if (isApiError(error, "ALREADY_EXISTS"))
        void cache.invalidateQueries(assistantQuery(client));
    },
  });
  const ready =
    pick.connection_id !== "" &&
    pick.model !== "" &&
    (scope === "workspace" || teamIds.length > 0);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || turnOn.isPending) return;
    const usd = budgetUsdOf(budget);
    if (usd === null) {
      setBudgetError(
        t("agentBudget.amount.invalid", {
          max: new Intl.NumberFormat(locale).format(BUDGET_USD_MAX),
        }),
      );
      budgetInput.current?.focus();
      return;
    }
    setBudgetError(undefined);
    turnOn.mutate(usd);
  };
  return (
    <form
      noValidate
      onSubmit={submit}
      data-slot="assistant-turn-on"
      className={`${AGENT_FORM} max-w-160 gap-6`}
    >
      <Field role="group" aria-labelledby={who}>
        <Text id={who} weight="medium">
          {t("assistant.settings.who")}
        </Text>
        <SegmentedControl
          aria-label={t("assistant.settings.who")}
          className="w-fit!"
          value={scope}
          onValueChange={(next) => setScope(next as typeof scope)}
        >
          {WHO.map(([value, label]) => (
            <SegmentedControlItem
              key={value}
              value={value}
              disabled={value === "private" && choices === undefined}
            >
              {t(label)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {scope === "private" ? (
          <FieldSet>
            <FieldLegend variant="label">{t("agentUsage.teams")}</FieldLegend>
            <div className="grid gap-2">
              {(choices ?? []).map((team) => (
                <Field key={team.id} orientation="horizontal">
                  <Checkbox
                    id={`${who}-${team.id}`}
                    checked={teamIds.includes(team.id)}
                    onCheckedChange={(checked) =>
                      setTeamIds((now) =>
                        checked === true
                          ? [...now, team.id]
                          : now.filter((id) => id !== team.id),
                      )
                    }
                  />
                  <FieldLabel htmlFor={`${who}-${team.id}`}>
                    {team.name}
                  </FieldLabel>
                </Field>
              ))}
            </div>
            <FieldDescription>
              {t(
                choices?.length === 0
                  ? "agentUsage.teamsNone"
                  : "agentUsage.teamsRequired",
              )}
            </FieldDescription>
          </FieldSet>
        ) : null}
        <FieldDescription>
          {t(
            teamsError
              ? "assistant.settings.teamsFailed"
              : "assistant.settings.whoNote",
          )}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={budgetId}>
          {t("assistant.settings.budget")}
        </FieldLabel>
        <Input
          id={budgetId}
          ref={budgetInput}
          inputMode="decimal"
          autoComplete="off"
          value={budget}
          aria-invalid={budgetError !== undefined || undefined}
          onChange={(event) => setBudget(event.target.value)}
        />
        <FieldDescription>
          {t("assistant.settings.budgetHint")}
        </FieldDescription>
        <FieldError>{budgetError}</FieldError>
      </Field>
      <ModelFields value={pick} onChange={setPick} />
      {turnOn.error ? (
        <FieldError>{refused(t, turnOn.error, role)}</FieldError>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <Link to="/agents">{t("common.cancel")}</Link>
        </Button>
        <Button type="submit" disabled={!ready || turnOn.isPending}>
          {t(
            turnOn.isPending
              ? "assistant.settings.turningOn"
              : "assistant.settings.turnOn",
          )}
        </Button>
      </div>
    </form>
  );
}

/** On the title's line on a phone, as an agent's; elsewhere over the first part. */
function OnPhoneLine({ children }: { readonly children: ReactNode }) {
  const line = usePhonePlaces()?.actions;
  return line ? (
    createPortal(children, line)
  ) : (
    <div className="flex justify-end">{children}</div>
  );
}

function Settings({ assistant }: { readonly assistant: Assistant }) {
  const { t } = useI18n();
  const notify = useNotify();
  const landing = useRef<HTMLDivElement>(null);
  const workspaceId = useMe()?.workspace?.id;
  const usage = useAgentUsage(assistant.id, true);
  const slack = useSlackApp(assistant.id);
  useInstalledNotice(notify);
  const failure = assistant.settings?.failure ?? null;
  return (
    <div
      ref={landing}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-8 outline-none"
    >
      <LandOnHash />
      <EmergencyStopBanner
        agent={assistant}
        canAct
        landing={landing}
        onDone={notify}
      />
      {assistant.emergency_stop || assistant.status === "archived" ? null : (
        <OnPhoneLine>
          <EmergencyStopButton
            agent={assistant}
            landing={landing}
            onDone={notify}
          />
        </OnPhoneLine>
      )}
      {failure === null ? null : (
        <Alert variant="amber" icon={null} role="status">
          <AlertDescription>
            {t("agent.save.failed", { reason: saveFailureText(t, failure) })}
          </AlertDescription>
        </Alert>
      )}
      <div
        id={BUDGET_ANCHOR}
        tabIndex={-1}
        className="scroll-mt-4 outline-none"
      >
        <AgentBudget
          agent={assistant}
          about={t("assistant.settings.budgetHint")}
        />
      </div>
      {usage ? (
        <SettingsSection
          title={t("assistant.settings.who")}
          rows={
            <UsableByRows
              agentId={assistant.id}
              read={usage}
              notify={notify}
              note={t("assistant.settings.whoNote")}
            />
          }
        />
      ) : null}
      <Model assistant={assistant} />
      <div className="flex min-w-0 flex-col gap-4">
        <SlackAppSection
          slack={slack}
          name={assistant.name}
          active={assistant.ready}
          words={{
            about: t("assistant.settings.slackHint"),
            none: t("assistant.settings.slackNone"),
          }}
        />
        {slack.readError && slack.app.data !== undefined ? (
          <LoadFailure
            error={slack.readError}
            onRetry={() => void slack.refresh()}
          />
        ) : null}
        {slack.removable ? (
          <DangerZone
            id={SECTION.danger}
            tabIndex={-1}
            className="scroll-mt-4 outline-none"
            title={t("workspace.danger")}
            titleAs="h3"
          >
            <SlackDangerBody slack={slack} />
          </DangerZone>
        ) : null}
      </div>
      <Spent assistant={assistant} />
      {workspaceId === undefined ? null : (
        <AgentDangerZone
          anchor="set-danger"
          agent={{ ...assistant, workspace_id: workspaceId }}
          assistant
        />
      )}
    </div>
  );
}

function Model({ assistant }: { readonly assistant: Assistant }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const notify = useNotify();
  const keep = useSaved();
  const now: ModelPick = {
    connection_id: assistant.settings?.connection_id ?? "",
    model: assistant.settings?.model ?? "",
  };
  const [draft, setDraft] = useState<ModelPick | null>(null);
  const pick = draft ?? now;
  const save = useMutation<SaveAssistantResponse, ApiError>({
    mutationFn: () =>
      unwrap(
        client.PATCH("/v1/assistant", { body: pick }),
      ) as Promise<SaveAssistantResponse>,
    onSuccess: (answer) => {
      keep(answer);
      setDraft(null);
      if (answer.assistant.settings?.failure === null)
        notify(t("agent.save.applied"));
    },
  });
  // The same model is saved again where the last save was not applied.
  const changed =
    pick.connection_id !== now.connection_id ||
    pick.model !== now.model ||
    assistant.settings?.failure != null;
  return (
    <SettingsSection
      box
      title={t("assistant.settings.model")}
      description={t("assistant.settings.modelHint")}
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && pick.model !== "" && !save.isPending) save.mutate();
      }}
    >
      <div className={AGENT_FORM}>
        <ModelFields value={pick} onChange={setDraft} />
        {save.error ? (
          <FieldError>{refused(t, save.error, role)}</FieldError>
        ) : null}
        <Button
          type="submit"
          size="sm"
          className="self-start"
          disabled={!changed || pick.model === "" || save.isPending}
        >
          {t(save.isPending ? "settings.saving" : "settings.save")}
        </Button>
      </div>
    </SettingsSection>
  );
}

/** When a day of `zone` begins, as the usage reads take it. */
export function dayStart(day: string, zone: string): string {
  const offset = new Intl.DateTimeFormat("en", {
    timeZone: zone,
    timeZoneName: "longOffset",
  })
    .formatToParts(new Date(`${day}T00:00:00Z`))
    .find(({ type }) => type === "timeZoneName")
    ?.value.slice("GMT".length);
  return `${day}T00:00:00${offset || "+00:00"}`;
}

interface PersonSpend {
  readonly userId: string | null;
  readonly name: string | null;
  readonly usd: number;
  readonly complete: boolean;
}

/** What each person spent: their sessions' and routines' cost, and their talk's. */
export function spendByPerson(
  sessions: UsageBreakdownResponse,
  talks: UsagePeopleResponse,
): readonly PersonSpend[] {
  const people = new Map<string | null, PersonSpend>();
  const add = (
    userId: string | null,
    name: string | null,
    cost: string | null,
    complete: boolean,
  ) => {
    const so = people.get(userId);
    people.set(userId, {
      userId,
      name: so?.name ?? name,
      usd: (so?.usd ?? 0) + Number(cost ?? 0),
      complete: (so?.complete ?? true) && complete && cost !== null,
    });
  };
  for (const row of sessions.rows)
    add(row.key, row.label, row.cost_usd, row.cost_usd !== null);
  for (const row of talks.people)
    add(row.user_id, row.label, row.cost_usd, row.cost_complete);
  return [...people.values()].sort((a, b) => b.usd - a.usd);
}

const spendQuery = (client: ApiClient, agentId: string, since: string) => ({
  queryKey: scopedKey(client, "usage-people", since, agentId, "with-sessions"),
  queryFn: async () => {
    const [sessions, talks] = await Promise.all([
      unwrap(
        client.GET("/v1/usage/breakdown", {
          params: {
            query: {
              scope: "installation",
              since,
              by: "user",
              agent_id: agentId,
            },
          },
        }),
      ) as Promise<UsageBreakdownResponse>,
      unwrap(
        client.GET("/v1/usage/people", {
          params: { query: { since, agent_id: agentId } },
        }),
      ) as Promise<UsagePeopleResponse>,
    ]);
    return spendByPerson(sessions, talks);
  },
});

/** Who spent how much this month, and nothing of what they said or asked. */
function Spent({ assistant }: { readonly assistant: Assistant }) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const { usd } = OPERATIONS_MESSAGES[locale].format;
  const month = useAgentBudget(assistant.id).data?.usage;
  const read = useQuery({
    ...spendQuery(
      client,
      assistant.id,
      month ? dayStart(month.period_start, month.time_zone) : "",
    ),
    enabled: month !== undefined,
  });
  if (month === undefined) return null;
  const people = read.data;
  return (
    <SettingsSection
      title={t("assistant.settings.spent")}
      badge={
        people && people.length > 0 ? (
          <Text as="span" variant="meta" className="tabular-nums">
            {people.length}
          </Text>
        ) : undefined
      }
      description={t("assistant.settings.spentNote")}
    >
      {people === undefined ? (
        read.isPending ? (
          <Skeleton lines={3} label={t("status.loading.title")} />
        ) : (
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        )
      ) : people.length === 0 ? (
        <Text variant="sub">{t("assistant.settings.spentNone")}</Text>
      ) : (
        <>
          <TableContainer label={t("assistant.settings.spent")}>
            <Table aria-label={t("assistant.settings.spent")}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" ratio={3}>
                    {t("assistant.settings.spentName")}
                  </TableHead>
                  <TableHead scope="col" variant="numeric">
                    {t("assistant.settings.spentCost")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {people.map((person) => (
                  <TableRow key={person.userId ?? ""}>
                    <TableCell dir="auto" className="wrap-anywhere">
                      {person.name ?? t("assistant.settings.spentNobody")}
                    </TableCell>
                    <TableCell variant="numeric">
                      {person.complete ? "" : "≥ "}
                      {usd(person.usd)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          {people.every(({ complete }) => complete) ? null : (
            <Text variant="meta">{t("assistant.settings.spentPending")}</Text>
          )}
        </>
      )}
    </SettingsSection>
  );
}
