import {
  type UseQueryResult,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, lazyRouteComponent, useRouter } from "@tanstack/react-router";
import { type ApiClient, type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentCharacter,
  AgentDetail,
  ListConnectionOptionsResponse,
  SaveAgentResponse,
} from "@werft-ai/contracts";
import { agentCardStep, agentIdentityStep } from "@werft-ai/core/forms";
import {
  formAlerts,
  type StepForm,
  submitStep,
  useStepForm,
  useStepper,
  useWerft,
} from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Alert,
  AlertActions,
  AlertDescription,
  Button,
  Checkbox,
  ConfirmDialog,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  KeyValueList,
  ModelMark,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  Skeleton,
  Stepper,
  Text,
  Textarea,
} from "@werft-ai/ui";
import {
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useWatch } from "react-hook-form";
import type { z } from "zod";
import {
  agentListsFilter,
  agentQuery,
  connectionsQuery,
  queryKeysOf,
  scopedKey,
} from "../api/queries.ts";
import { resendHeaders } from "../api/retry.ts";
import { useHasPermission, useRole } from "../auth/guard.tsx";
import { AGENT_DESCRIPTION_MAX_LENGTH } from "../auth/limits.ts";
import { FunnelResetNotice, useFunnel } from "../funnel/tanstack-funnel.tsx";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { BUDGET_USD_MAX, budgetUsdOf } from "../routes/agent-detail/budget.tsx";
import { saveFailureText } from "../routes/agent-detail/held-settings.tsx";
import { settingsConnection } from "../routes/agent-detail/settings-history.tsx";
import {
  AGENT_FORM,
  AgentCardFields,
  CARD_ERROR_FIELDS,
  type CardDraft,
  type CardErrors,
  cardDraftOf,
  draftFromCard,
  EMPTY_DRAFT,
  toApiCard,
} from "./agent-card-form.tsx";
import {
  AgentInstructionsField,
  InstructionWarnings,
  instructionsLimit,
  instructionsTooBig,
  instructionWarnings,
} from "./agent-instructions-field.tsx";
import {
  PreviewChat,
  PublishDialog,
  savedSettingsOf,
  usePublishAgent,
} from "./agent-preview.tsx";
import { agentRefusal } from "./agent-refusal.ts";
import {
  AgentSettingsConflict,
  revisionsOf,
  settingsChanged,
} from "./agent-settings-conflict.tsx";
import { published as isPublished } from "./agent-state.tsx";
import { Notice } from "./auth-page.tsx";
import { BudgetZeroBanner } from "./budget-zero.tsx";
import { CharacterPicker } from "./character-picker.tsx";
import { characterIn, sameCharacter } from "./character-value.ts";
import { LoadFailure } from "./load-failure.tsx";
import { focusFirstInvalid, MakingFoot } from "./making-foot.tsx";
import { useTeamChoices } from "./managing-team.tsx";
import { StepHeading, useStepMoved } from "./step-heading.tsx";
import { useAskFirst } from "./window-steps.tsx";

const SlackConnect = lazyRouteComponent(
  () => import("../routes/agent-detail/slack.tsx"),
  "SlackConnect",
);

/**
 * `flow` names one run of the flow; every step's input carries it. `card` is
 * the job step's input as typed, kept so a reload does not lose it.
 */
type Steps = {
  channels: {
    flow: string;
    name: string;
    slug: string;
    agentId: string;
    /** Set by the publish that led here; the history keeps it without storage. */
    published?: true;
    card?: unknown;
  };
  preview: {
    flow: string;
    name: string;
    slug: string;
    agentId: string;
    settingsId: string;
    card?: unknown;
  };
  name: {
    flow: string;
    name?: string;
    slug?: string;
    description?: string;
    managing_team_id?: string;
    character?: AgentCharacter;
    memory?: boolean;
  };
  job: {
    flow: string;
    name: string;
    slug: string;
    description?: string;
    managing_team_id?: string;
    character?: AgentCharacter;
    /** Whether it starts with its memory on. */
    memory?: boolean;
    card?: unknown;
    /** The agent's instructions as typed; the card sent carries them. */
    instructions?: string;
    /** The monthly budget as typed. */
    budget?: string;
  };
};

const hasText = (data: unknown, keys: readonly string[]) =>
  typeof data === "object" &&
  data !== null &&
  keys.every(
    (key) => typeof (data as Record<string, unknown>)[key] === "string",
  );

const STEP_IDS = ["name", "job", "preview", "channels"] as const;
const STEP_LABEL = {
  channels: "agents.flow.channels",
  preview: "agents.flow.preview",
  name: "agents.flow.name",
  job: "agents.flow.job",
} as const satisfies Record<keyof Steps, MessageKey>;
/** What comes after each step, said over its buttons. */
const STEP_NEXT = {
  name: "agents.summary.next.name",
  job: "agents.summary.next.job",
  preview: "agents.summary.next.preview",
  channels: "agents.summary.next.channels",
} as const satisfies Record<keyof Steps, MessageKey>;

const NEW_CARD_STEP = agentCardStep();
const CARD_FIELDS = Object.keys(EMPTY_DRAFT) as (keyof CardDraft)[];
const KEEP_INPUT_DELAY_MS = 300;
const BUDGET_FIELD = "new-agent-budget";
/** Room for what a save sends beside the typed input: capabilities, ids. */
const BODY_REST_BYTES = 1024;

/**
 * The slug a name suggests: what is left of it in lowercase kebab-case. A
 * name with no Latin letters or digits suggests nothing.
 */
function slugFromName(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/** JSON with object keys sorted, so two equal cards compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}

const latestCard = (detail: AgentDetail) =>
  [...detail.versions].sort((a, b) => b.version_no - a.version_no)[0]?.card;

/** What the job step saved, kept per flow so a reload or a return finds it. */
interface SavedDraft {
  readonly agentId: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly managingTeamId: string | null;
  readonly managingTeamName: string;
  readonly character: AgentCharacter | undefined;
  readonly memory: boolean;
  readonly card: CardDraft;
  readonly instructions: string;
  readonly connectionId: string | null;
  /** The settings the last save made; the preview tries them. */
  readonly settingsId: string | null;
  /** The monthly budget this flow last sent, in USD. */
  readonly budgetUsd: number;
  /** Set once the publish went through; channels open only after it. */
  readonly published: boolean;
  /** The agent's revisions as this flow last saw it; null in an older draft. */
  readonly seen: ReturnType<typeof revisionsOf> | null;
}

const seenIn = (value: unknown): SavedDraft["seen"] => {
  const kept = value as Partial<ReturnType<typeof revisionsOf>> | null;
  return typeof kept?.behavior_revision === "number" &&
    typeof kept.activation_revision === "number"
    ? {
        behavior_revision: kept.behavior_revision,
        activation_revision: kept.activation_revision,
      }
    : null;
};

/** The start of every flow id of who is signed in, in their workspace. */
const flowOwner = (client: ApiClient) => {
  const [{ actor, workspace }] = scopedKey(client);
  return `${actor}@${workspace}/`;
};

const draftKey = (flow: string) => `new-agent.${flow}`;

function readDraft(flow: string): SavedDraft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(flow));
    if (!raw) return null;
    const draft = JSON.parse(raw) as SavedDraft;
    // The agent was saved, so the draft stays even when its input does not.
    return {
      ...draft,
      description:
        typeof draft.description === "string" ? draft.description : "",
      managingTeamId:
        typeof draft.managingTeamId === "string" ? draft.managingTeamId : null,
      managingTeamName:
        typeof draft.managingTeamName === "string"
          ? draft.managingTeamName
          : "",
      character: characterIn(draft.character),
      memory: draft.memory !== false,
      card: cardDraftOf(draft.card) ?? EMPTY_DRAFT,
      instructions:
        typeof draft.instructions === "string" ? draft.instructions : "",
      connectionId:
        typeof draft.connectionId === "string" ? draft.connectionId : null,
      settingsId:
        typeof draft.settingsId === "string" ? draft.settingsId : null,
      budgetUsd: typeof draft.budgetUsd === "number" ? draft.budgetUsd : 0,
      published: draft.published === true,
      seen: seenIn(draft.seen),
    };
  } catch {
    return null;
  }
}

function writeDraft(flow: string, draft: SavedDraft) {
  try {
    sessionStorage.setItem(draftKey(flow), JSON.stringify(draft));
  } catch {
    // Without storage the draft is known only while this page stays open.
  }
}

export function NewAgentFlow({
  refuse,
}: {
  /** The sentence for a refused request. */
  readonly refuse: (error: unknown) => string;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const ownSize = useHasPermission("workspace.manage");
  const owner = flowOwner(client);
  const [newFlow] = useState(() => `${owner}${crypto.randomUUID()}`);
  // Input this tab kept from someone else signed in before fails every
  // guard, so the flow starts over instead of showing it.
  const ours = (data: unknown, keys: readonly string[]) =>
    hasText(data, keys) && (data as { flow: string }).flow.startsWith(owner);
  const funnel = useFunnel<Steps>({
    id: "new-agent",
    initial: { step: "name", context: { flow: newFlow } },
    steps: {
      // Channels open only once the agent is published.
      channels: {
        guard: (data): data is Steps["channels"] =>
          ours(data, ["flow", "name", "slug", "agentId"]) &&
          ((data as { published?: unknown }).published === true ||
            readDraft((data as { flow: string }).flow)?.published === true),
      },
      preview: {
        guard: (data): data is Steps["preview"] =>
          ours(data, ["flow", "name", "slug", "agentId", "settingsId"]),
      },
      name: {
        guard: (data): data is Steps["name"] => ours(data, ["flow"]),
      },
      job: {
        // A job step kept from before the team was asked for starts over,
        // unless its agent is already saved.
        guard: (data): data is Steps["job"] =>
          ours(data, ["flow", "name", "slug"]) &&
          (hasText(data, ["managing_team_id"]) ||
            readDraft((data as { flow: string }).flow) !== null),
      },
    },
  });
  const { flow } = funnel.context;
  const restored = funnel.context as Partial<Steps["job"]>;
  // The draft this flow saved; going back to the first steps edits it.
  const [saved, setSaved] = useState(() => readDraft(flow));
  const identity = useStepForm(agentIdentityStep, {
    defaultValues: {
      name: restored.name ?? saved?.name ?? "",
      slug: restored.slug ?? saved?.slug ?? "",
      description:
        (typeof restored.description === "string"
          ? restored.description
          : undefined) ??
        saved?.description ??
        "",
    },
  });
  const [team, setTeam] = useState(
    (typeof restored.managing_team_id === "string"
      ? restored.managing_team_id
      : undefined) ??
      saved?.managingTeamId ??
      "",
  );
  // Unset until someone chooses: the server gives one no other agent wears.
  const [character, setCharacter] = useState(
    characterIn(restored.character) ?? saved?.character,
  );
  const [memory, setMemory] = useState(
    (restored.memory ?? saved?.memory) !== false,
  );
  // The first entry holds no context until written, so coming back to it
  // would start a new flow, apart from the draft this one saved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival
  useEffect(() => {
    if (funnel.index === 0)
      void funnel.history.replace(funnel.step, funnel.context);
  }, []);
  const card = useStepForm(NEW_CARD_STEP, {
    defaultValues: cardDraftOf(restored.card) ?? saved?.card ?? EMPTY_DRAFT,
  });
  const [connectionId, setConnectionId] = useState<string>(
    saved?.connectionId ?? "",
  );
  const setsBudget = useHasPermission("agent.budget.manage");
  const [budget, setBudget] = useState(
    typeof restored.budget === "string"
      ? restored.budget
      : `${saved?.budgetUsd ?? 0}`,
  );
  const [instructions, setInstructions] = useState(
    typeof restored.instructions === "string"
      ? restored.instructions
      : (saved?.instructions ?? ""),
  );
  const [warnings, setWarnings] = useState<readonly string[]>([]);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const cardInput = useWatch({ control: card.control }) as CardDraft;
  const identityInput = useWatch({ control: identity.control });
  const router = useRouter();
  const keepTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the funnel object is new each render
  useEffect(() => {
    if (funnel.step !== "job") return;
    const kept = funnel.context as Steps["job"];
    if (
      canonical(kept.card ?? EMPTY_DRAFT) === canonical(cardInput) &&
      (kept.instructions ?? "") === instructions &&
      (kept.budget ?? "0") === budget
    )
      return;
    keepTimer.current = setTimeout(() => {
      // A back or forward lands before this component hears of it; writing
      // then would put the job step over the entry just reached.
      const at = new URLSearchParams(router.history.location.search);
      if (at.get("new-agent.step") === "job")
        void funnel.history.replace("job", {
          card: cardInput,
          instructions,
          budget,
        });
    }, KEEP_INPUT_DELAY_MS);
    return () => clearTimeout(keepTimer.current);
  }, [cardInput, instructions, budget, funnel.step]);

  // Moving between steps keeps the input; leaving the flow drops what the
  // draft does not hold.
  const kept = saved ?? {
    name: "",
    slug: "",
    description: "",
    managingTeamId: null,
    character: undefined,
    card: EMPTY_DRAFT,
    instructions: "",
    budgetUsd: 0,
  };
  const unsaved = useRef(false);
  unsaved.current =
    identityInput.name !== kept.name ||
    identityInput.slug !== kept.slug ||
    identityInput.description !== kept.description ||
    (saved === null && (team !== "" || !memory)) ||
    !sameCharacter(character, kept.character) ||
    budgetUsdOf(budget) !== kept.budgetUsd ||
    instructions !== kept.instructions ||
    canonical(cardInput) !== canonical(kept.card);
  const { asking } = useAskFirst(
    (from, to) => unsaved.current && from.pathname !== to.pathname,
    () => unsaved.current,
  );
  const catalog = useQuery(connectionsQuery(client));
  const published = funnel.step === "channels";
  const moved = useStepMoved(funnel.step);
  const { choices } = useTeamChoices();

  const stepper = useStepper({
    steps: STEP_IDS.map((id) => ({ id, label: t(STEP_LABEL[id]) })),
    currentStepId: funnel.step,
    onStepSelect: (id) => {
      const at = funnel.historySteps
        .map(({ step }): string => step)
        .lastIndexOf(id);
      if (at >= 0) void funnel.history.go(at - funnel.index);
    },
  });
  const steps = stepper.steps.map((step) => ({
    ...step,
    // Once published, the stepper does not lead back to changing it here.
    disabled: step.disabled || (published && step.id !== funnel.step),
  }));
  const back = () => void funnel.history.go(-1);

  const saveAgent = async (
    values: z.output<typeof NEW_CARD_STEP>,
    context: Steps["job"],
    connection: string,
    budgetUsd: number,
  ) => {
    const input = card.getValues();
    // An edit of the draft starts from its latest card, so fields the form
    // has no input for, set elsewhere since, survive it.
    const base = saved
      ? latestCard(
          await queryClient.fetchQuery(agentQuery(client, saved.agentId)),
        )
      : undefined;
    const { agents_md: elsewhere, ...rest } = base
      ? agentCardStep(base).parse(input)
      : values;
    // Left as this flow saved them, the instructions stay what they are now.
    const agentsMd =
      saved && instructions === saved.instructions ? elsewhere : instructions;
    const sent = { ...rest, ...(agentsMd ? { agents_md: agentsMd } : {}) };
    const description =
      typeof context.description === "string" ? context.description : "";
    // Only creation takes the budget with the rest. Sent again after a save
    // that failed, it changes nothing.
    if (saved && setsBudget && budgetUsd !== saved.budgetUsd)
      await unwrap(
        client.PUT("/v1/agents/{id}/budget-limit", {
          params: { path: { id: saved.agentId } },
          headers: resendHeaders(),
          body: { cost_usd: budgetUsd },
        }),
      );
    // Saved, not published: the preview step tries it first.
    const unpublished = { connection_id: connection, activate: false };
    const response = (await unwrap(
      saved
        ? client.PATCH("/v1/agents/{id}", {
            params: { path: { id: saved.agentId } },
            body: {
              ...(context.name !== saved.name ? { name: context.name } : {}),
              ...(description !== saved.description ? { description } : {}),
              ...(character && !sameCharacter(character, saved.character)
                ? { character }
                : {}),
              card: toApiCard(sent),
              ...unpublished,
              ...(saved.seen ? { expected_revisions: saved.seen } : {}),
            },
          })
        : client.POST("/v1/agents", {
            body: {
              slug: context.slug,
              name: context.name,
              ...(description === "" ? {} : { description }),
              // The job guard lets no unsaved flow here without a team.
              managing_team_id: context.managing_team_id ?? "",
              ...(character ? { character } : {}),
              card: toApiCard(sent),
              // Refused from anyone who may not set it, even at 0.
              ...(setsBudget ? { monthly_budget_usd: budgetUsd } : {}),
              ...(memory ? {} : { memory_access: "off" as const }),
              ...unpublished,
            },
          }),
    )) as SaveAgentResponse;
    const {
      settings_save: outcome,
      warnings: _warnings,
      agents_md_secret_lines: _secretLines,
      ...detail
    } = response;
    setWarnings(instructionWarnings(t, locale, response));
    // A save that changed nothing made no settings: the ones already made for
    // what it saved stand, which another owner may have made meanwhile.
    const settingsId =
      outcome.status === "saved" || outcome.status === "applied"
        ? outcome.settings_id
        : outcome.status === "unchanged"
          ? (savedSettingsOf(detail, outcome.version_id, connection)?.id ??
            null)
          : null;
    const draft: SavedDraft = {
      agentId: detail.agent.id,
      name: detail.agent.name,
      slug: detail.agent.slug,
      description: detail.agent.description ?? "",
      managingTeamId: detail.agent.managing_team_id,
      managingTeamName: detail.agent.managing_team_name,
      character: detail.agent.character,
      memory,
      card: { ...input, judgmentModel: input.judgmentModel ?? "" },
      instructions,
      connectionId: connection,
      settingsId: settingsId ?? saved?.settingsId ?? null,
      budgetUsd,
      published: isPublished(detail.agent),
      seen: revisionsOf(detail),
    };
    setSaved(draft);
    setTeam(draft.managingTeamId ?? "");
    setCharacter(draft.character);
    writeDraft(flow, draft);
    // The fields show what was saved, trimmed as the server keeps it.
    identity.reset({
      name: draft.name,
      slug: draft.slug,
      description: draft.description,
    });
    queryClient.setQueryData(
      queryKeysOf(client).agent(detail.agent.id),
      detail,
    );
    await queryClient.invalidateQueries(agentListsFilter(client));
    return {
      agentId: detail.agent.id,
      card: input,
      settingsId,
      failure:
        settingsId !== null
          ? null
          : outcome.status === "superseded"
            ? t("agent.save.superseded")
            : t("agents.flow.settingsFailed", {
                reason: saveFailureText(t, outcome.reason),
              }),
    };
  };

  /**
   * Goes on from the agent as it is now: what was not changed here takes its
   * value, and what was stays as typed.
   */
  const goOnFrom = (latest: AgentDetail) => {
    const now = latestCard(latest);
    if (!saved || !now) return;
    const fields = draftFromCard(now);
    for (const key of CARD_FIELDS)
      if (card.getValues(key) === saved.card[key])
        card.setValue(key, fields[key]);
    const text = now.agents_md ?? "";
    if (instructions === saved.instructions) setInstructions(text);
    const connection =
      latest.draft?.connection_id ?? settingsConnection(latest) ?? null;
    if (connectionId === saved.connectionId && connection)
      setConnectionId(connection);
    const next = {
      ...saved,
      card: fields,
      instructions: text,
      connectionId: connection,
      seen: revisionsOf(latest),
    };
    setSaved(next);
    writeDraft(flow, next);
    setConflict(false);
  };

  const markPublished = () => {
    if (!saved) return;
    const next = { ...saved, published: true };
    setSaved(next);
    writeDraft(flow, next);
  };

  const teamName =
    saved?.managingTeamName ||
    choices?.find((choice) => choice.id === team)?.name ||
    "";
  const summary = (
    <AgentSummary
      name={identityInput.name ?? ""}
      slug={identityInput.slug ?? ""}
      team={teamName}
      model={cardInput.model}
      published={published}
    />
  );
  return (
    <>
      <FunnelResetNotice funnel={funnel} />
      <Stepper label={t("agents.flow.label")} {...stepper} steps={steps} />
      <div className="max-w-[35rem]">
        <funnel.Render
          name={({ history }) => (
            <NameStep
              form={identity}
              locked={saved !== null}
              spareSlug={`agent-${flow.slice(-6)}`}
              focus={moved}
              team={team}
              onTeamChange={setTeam}
              character={character}
              onCharacterChange={setCharacter}
              memory={memory}
              onMemoryChange={setMemory}
              onNext={(values) =>
                history.push("job", {
                  ...values,
                  managing_team_id: team,
                  memory,
                  ...(character ? { character } : {}),
                })
              }
            />
          )}
          job={({ context, history }) => (
            <JobStep
              form={card}
              catalog={catalog}
              focus={moved}
              connectionId={connectionId}
              onConnectionChange={setConnectionId}
              instructions={instructions}
              instructionsMax={instructionsLimit(ownSize, instructions, {
                ...context,
                card: { ...cardInput, agents_md: instructions },
                rest: " ".repeat(BODY_REST_BYTES),
              })}
              onInstructionsChange={setInstructions}
              budget={budget}
              onBudgetChange={setBudget}
              failure={saveFailure}
              conflict={
                conflict && saved ? (
                  <AgentSettingsConflict
                    agentId={saved.agentId}
                    onReloaded={goOnFrom}
                  />
                ) : null
              }
              onBack={back}
              onSave={async (values, connection, budgetUsd) => {
                clearTimeout(keepTimer.current);
                setSaveFailure(null);
                setConflict(false);
                const result = await saveAgent(
                  values,
                  context,
                  connection,
                  budgetUsd,
                ).catch((error: ApiError) => {
                  if (!settingsChanged(error)) throw error;
                  setConflict(true);
                  return null;
                });
                if (result === null) return;
                if (result.settingsId !== null) {
                  await history.push("preview", {
                    agentId: result.agentId,
                    settingsId: result.settingsId,
                    card: result.card,
                  });
                } else {
                  setSaveFailure(result.failure);
                }
              }}
              refuse={refuse}
            />
          )}
          preview={({ context, history }) => (
            <PreviewStep
              focus={moved}
              agentId={context.agentId}
              settingsId={context.settingsId}
              name={context.name}
              team={teamName}
              teamId={team}
              summary={summary}
              warnings={warnings}
              onEdit={back}
              onPublished={async () => {
                markPublished();
                await history.push("channels", {
                  agentId: context.agentId,
                  published: true,
                });
              }}
            />
          )}
          channels={({ context }) => (
            <section className={AGENT_FORM}>
              <StepHeading focus={moved}>
                {t("agents.flow.channels")}
              </StepHeading>
              <Notice>
                {t("agents.flow.done", {
                  name: context.name,
                  team: teamName,
                })}
              </Notice>
              <FlowBudgetBanner agentId={context.agentId} />
              {summary}
              <Suspense fallback={<Skeleton label={t("slack.working")} />}>
                <SlackConnect agentId={context.agentId} name={context.name} />
              </Suspense>
              <StepFooter next="channels">
                <LaterLink agentId={context.agentId} />
              </StepFooter>
            </section>
          )}
        />
      </div>
      <ConfirmDialog
        {...asking}
        title={t("agents.flow.leaveTitle")}
        consequence={t("agents.flow.leaveConsequence")}
        confirmLabel={t("agents.flow.leave")}
        cancelLabel={t("agents.flow.stay")}
        tone="danger"
      />
    </>
  );
}

/** The agent this flow made, as last read. */
function useMadeAgent(agentId: string) {
  const { client } = useWerft();
  return useQuery(agentQuery(client, agentId)).data?.agent;
}

function FlowBudgetBanner({ agentId }: { readonly agentId: string }) {
  return <BudgetZeroBanner agent={useMadeAgent(agentId)} />;
}

/**
 * The new agent's monthly budget: a workspace owner's to set. Anyone else
 * reads that it starts at $0 and who sets it.
 */
function BudgetField({
  value,
  error,
  onChange,
}: {
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (text: string) => void;
}) {
  const { t } = useI18n();
  const sets = useHasPermission("agent.budget.manage");
  if (!sets)
    return (
      <div className="flex min-w-0 flex-col gap-2" data-slot="budget-by-admin">
        <Text weight="medium">{t("agentBudget.amount")}</Text>
        <Text className="tabular-nums">$0.00</Text>
        <Text variant="meta">{t("agents.flow.budgetByAdmin")}</Text>
      </div>
    );
  return (
    <Field>
      <FieldLabel htmlFor={BUDGET_FIELD}>{t("agentBudget.amount")}</FieldLabel>
      <Input
        id={BUDGET_FIELD}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>
        {t(
          (budgetUsdOf(value) ?? 0) > 0
            ? "agents.flow.budgetSome"
            : "agents.flow.budgetZero",
        )}
      </FieldDescription>
      <FieldError>{error}</FieldError>
    </Field>
  );
}

function Alerts({ lines }: { readonly lines: readonly string[] }) {
  return lines.map((line) => <FieldError key={line}>{line}</FieldError>);
}

/** The picture shown beside the name, given when the agent is made or chosen here. */
function CharacterField({
  name,
  character,
  onChange,
}: {
  readonly name: string;
  readonly character: AgentCharacter | undefined;
  readonly onChange: (character: AgentCharacter) => void;
}) {
  const { t } = useI18n();
  const label = useId();
  return (
    <Field role="group" aria-labelledby={label}>
      <Text id={label} weight="medium">
        {t("agent.basic.character")}
      </Text>
      <div className="flex items-center gap-3">
        {character ? <AgentFace agent={{ name, character }} size="lg" /> : null}
        <CharacterPicker
          label={t(
            character ? "agent.basic.characterNext" : "agents.flow.character",
          )}
          value={character}
          onPick={onChange}
        />
      </div>
    </Field>
  );
}

function NameStep({
  form,
  locked,
  spareSlug,
  focus,
  team,
  onTeamChange,
  character,
  onCharacterChange,
  memory,
  onMemoryChange,
  onNext,
}: {
  readonly form: StepForm<typeof agentIdentityStep>;
  readonly locked: boolean;
  /** The identifier for a name that suggests none, such as a Korean one. */
  readonly spareSlug: string;
  readonly focus: boolean;
  readonly team: string;
  readonly onTeamChange: (teamId: string) => void;
  readonly character: AgentCharacter | undefined;
  readonly onCharacterChange: (character: AgentCharacter) => void;
  readonly memory: boolean;
  readonly onMemoryChange: (memory: boolean) => void;
  readonly onNext: (values: Omit<Steps["job"], "flow">) => void;
}) {
  const { t } = useI18n();
  const { errors } = form.formState;
  const { everywhere, choices, error, refetch } = useTeamChoices();
  const typedName = useWatch({ control: form.control, name: "name" });
  const teamSelect = useId();
  const [tried, setTried] = useState(false);
  const only = choices?.length === 1 ? choices[0]?.id : undefined;
  const stale =
    !locked &&
    team !== "" &&
    choices !== undefined &&
    !choices.some((choice) => choice.id === team);
  useEffect(() => {
    if (!locked && (team === "" || stale) && only !== undefined)
      onTeamChange(only);
    else if (stale) onTeamChange("");
  }, [locked, team, stale, only, onTeamChange]);
  if (error) return <LoadFailure error={error} onRetry={refetch} />;
  if (!locked && choices === undefined)
    return <Skeleton label={t("agents.flow.team")} />;
  if (!locked && choices?.length === 0)
    return (
      <section className={AGENT_FORM}>
        <StepHeading focus={focus}>{t("agents.flow.name")}</StepHeading>
        <Alert variant="amber">
          <AlertDescription>
            {t(everywhere ? "agents.flow.noTeamAdmin" : "agents.flow.noTeam")}
          </AlertDescription>
          {everywhere ? (
            <AlertActions>
              <Button asChild variant="outline" size="sm">
                <Link to="/teams">{t("agents.flow.toTeams")}</Link>
              </Button>
            </AlertActions>
          ) : null}
        </Alert>
      </section>
    );
  const savedTeam = choices?.find((choice) => choice.id === team)?.name;
  const teamless = !locked && team === "";
  const derived = slugFromName(typedName ?? "");
  const name = form.register("name", {
    onChange: (event: { target: { value: string } }) => {
      // The identifier follows the name until someone types their own.
      if (!locked && !form.getFieldState("slug").isDirty)
        form.setValue(
          "slug",
          slugFromName(event.target.value) ||
            (event.target.value.trim() === "" ? "" : spareSlug),
        );
    },
  });
  return (
    <form
      className={AGENT_FORM}
      noValidate
      onSubmit={async (event) => {
        const page = event.currentTarget;
        setTried(true);
        await form.handleSubmit((values) => {
          if (!teamless) onNext(values);
        })(event);
        focusFirstInvalid(page);
      }}
    >
      {/* The name field's label says the same word; the step keeps its
          heading for readers and for focus. */}
      <StepHeading focus={focus} hidden>
        {t("agents.flow.name")}
      </StepHeading>
      <Field>
        <FieldLabel htmlFor={teamSelect}>{t("agents.flow.team")}</FieldLabel>
        {locked ? (
          <Text id={teamSelect}>{savedTeam ?? team}</Text>
        ) : (
          <NativeSelect
            id={teamSelect}
            required
            value={team}
            onChange={(event) => onTeamChange(event.target.value)}
          >
            <NativeSelectOption value="" disabled>
              {t("managingTeam.pickPlaceholder")}
            </NativeSelectOption>
            {choices?.map((choice) => (
              <NativeSelectOption key={choice.id} value={choice.id}>
                {choice.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <FieldDescription>
          {t(locked ? "agents.flow.teamLocked" : "agents.flow.teamHint")}
        </FieldDescription>
        <FieldError>
          {tried && teamless ? t("agents.flow.teamRequired") : null}
        </FieldError>
      </Field>
      <Field>
        <FieldLabel>{t("agents.name")}</FieldLabel>
        <Input maxLength={120} {...name} />
        <FieldError>{errors.name?.message}</FieldError>
      </Field>
      <Field>
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <FieldLabel>{t("agents.slug")}</FieldLabel>
          {locked || derived === "" ? null : (
            <Text as="span" variant="meta" className="wrap-anywhere">
              {t("agents.slugFromName", { slug: derived })}
            </Text>
          )}
        </div>
        <Input maxLength={64} readOnly={locked} {...form.register("slug")} />
        <FieldDescription>
          {t(locked ? "agents.slugLocked" : "agents.slugHint")}
        </FieldDescription>
        <FieldError>
          {errors.slug?.type === "invalid_format"
            ? t("field.slugFormat")
            : errors.slug?.message}
        </FieldError>
      </Field>
      <Field>
        <FieldLabel>{t("agents.descriptionOptional")}</FieldLabel>
        <Textarea
          maxLength={AGENT_DESCRIPTION_MAX_LENGTH}
          rows={3}
          {...form.register("description")}
        />
        <FieldDescription>{t("agents.descriptionHint")}</FieldDescription>
        <FieldError>{errors.description?.message}</FieldError>
      </Field>
      <CharacterField
        name={typedName ?? ""}
        character={character}
        onChange={onCharacterChange}
      />
      <Field orientation="horizontal">
        <Checkbox
          checked={memory}
          disabled={locked}
          onCheckedChange={(checked) => onMemoryChange(checked === true)}
        />
        <FieldContent>
          <FieldLabel>{t("agents.flow.memory")}</FieldLabel>
          <FieldDescription>
            {t(locked ? "agents.flow.memoryLocked" : "agents.flow.memoryHint")}
          </FieldDescription>
        </FieldContent>
      </Field>
      <Alerts lines={formAlerts(errors, ["name", "slug", "description"])} />
      <StepFooter
        next="name"
        back={
          <Button asChild variant="outline">
            <Link to="/agents">{t("common.cancel")}</Link>
          </Button>
        }
      >
        <Button type="submit">{t("agents.flow.next")}</Button>
      </StepFooter>
    </form>
  );
}

function JobStep({
  form,
  catalog,
  focus,
  connectionId,
  onConnectionChange,
  instructions,
  instructionsMax,
  onInstructionsChange,
  budget,
  onBudgetChange,
  failure,
  conflict,
  onBack,
  onSave,
  refuse,
}: {
  readonly form: StepForm<typeof NEW_CARD_STEP>;
  readonly catalog: UseQueryResult<ListConnectionOptionsResponse>;
  readonly focus: boolean;
  readonly connectionId: string;
  readonly onConnectionChange: (connectionId: string) => void;
  readonly instructions: string;
  readonly instructionsMax: number;
  readonly onInstructionsChange: (text: string) => void;
  readonly budget: string;
  readonly onBudgetChange: (text: string) => void;
  readonly failure: string | null;
  readonly conflict: ReactNode;
  readonly onBack: () => void;
  readonly onSave: (
    card: z.output<typeof NEW_CARD_STEP>,
    connectionId: string,
    budgetUsd: number,
  ) => Promise<unknown>;
  readonly refuse: (error: unknown) => string;
}) {
  const { t, locale } = useI18n();
  const [budgetInvalid, setBudgetInvalid] = useState(false);
  const draft = useWatch({ control: form.control }) as CardDraft;
  const { errors, isSubmitted, isSubmitting } = form.formState;
  // Until one is picked, the first connection listed.
  const chosen =
    connectionId !== "" ? connectionId : (catalog.data?.items[0]?.id ?? "");
  const connection = catalog.data?.items.find((item) => item.id === chosen);
  // The card's model has to be one the chosen connection offers.
  const runs = connection?.models.includes(draft.model) === true;
  const change = (next: CardDraft) => {
    for (const key of CARD_FIELDS)
      if (next[key] !== draft[key])
        form.setValue(key, next[key], {
          shouldDirty: true,
          shouldValidate: isSubmitted,
        });
  };
  const fieldErrors: CardErrors = Object.fromEntries(
    CARD_ERROR_FIELDS.map((key) => [key, errors[key]?.message]),
  );
  return (
    <form
      className={AGENT_FORM}
      noValidate
      onSubmit={async (event) => {
        const page = event.currentTarget;
        const budgetUsd = budgetUsdOf(budget);
        setBudgetInvalid(budgetUsd === null);
        await submitStep(
          form,
          async (values) => {
            if (runs && budgetUsd !== null)
              await onSave(values, chosen, budgetUsd);
          },
          refuse,
        )(event);
        focusFirstInvalid(page);
      }}
    >
      <StepHeading focus={focus}>{t("agents.flow.job")}</StepHeading>
      <Text variant="sub">{t("agents.flow.jobIntro")}</Text>
      <AgentInstructionsField
        label={t("agents.flow.instructions")}
        hint={t("agent.instructions.intro")}
        rows={8}
        value={instructions}
        max={instructionsMax}
        onChange={onInstructionsChange}
      />
      <AgentCardFields
        draft={draft}
        catalog={catalog}
        connectionId={chosen}
        onConnectionChange={onConnectionChange}
        onChange={change}
        errors={fieldErrors}
      />
      <BudgetField
        value={budget}
        error={
          budgetInvalid
            ? t("agentBudget.amount.invalid", {
                max: new Intl.NumberFormat(locale).format(BUDGET_USD_MAX),
              })
            : undefined
        }
        onChange={(text) => {
          onBudgetChange(text);
          setBudgetInvalid(false);
        }}
      />
      <Alerts lines={formAlerts(errors, CARD_ERROR_FIELDS)} />
      {catalog.isSuccess && !runs && draft.model !== "" ? (
        <Alerts lines={[t("agents.flow.noConnection")]} />
      ) : null}
      {failure ? <Alerts lines={[failure]} /> : null}
      {conflict}
      <StepFooter
        next="job"
        back={
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={onBack}
          >
            {t("agents.flow.back")}
          </Button>
        }
      >
        <Button
          type="submit"
          disabled={
            isSubmitting ||
            !catalog.isSuccess ||
            (draft.model !== "" && !runs) ||
            instructionsTooBig(instructions, instructionsMax)
          }
          busy={isSubmitting && t("agents.flow.saving")}
        >
          {t("agents.flow.saveNext")}
        </Button>
      </StepFooter>
    </form>
  );
}

/**
 * Tries the saved settings in a preview session, then publishes them. Until
 * then only the agent's managers and the workspace's owners see the agent.
 */
function PreviewStep({
  focus,
  agentId,
  settingsId,
  name,
  team,
  teamId,
  summary,
  warnings,
  onEdit,
  onPublished,
}: {
  readonly focus: boolean;
  readonly agentId: string;
  readonly settingsId: string;
  readonly name: string;
  readonly team: string;
  readonly teamId: string;
  /** What was typed so far, over the try. */
  readonly summary: ReactNode;
  /** What the save warned about in the instructions. */
  readonly warnings: readonly string[];
  readonly onEdit: () => void;
  readonly onPublished: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const agent = useMadeAgent(agentId);
  const publish = usePublishAgent(agentId);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = () => {
    setFailure(null);
    // The revision the save left; a refused publish reads it again below.
    const seen = queryClient.getQueryData(agentQuery(client, agentId).queryKey)
      ?.agent.activation_revision;
    publish.mutate(
      { settingsId, expected: seen ?? -1 },
      {
        onSuccess: async () => {
          setConfirming(false);
          await onPublished();
        },
        onError: async (error) => {
          // A lost answer may still have published it, and a stale
          // revision needs the agent read again before the next press.
          const now = await queryClient
            .fetchQuery({ ...agentQuery(client, agentId), staleTime: 0 })
            .catch(() => null);
          setConfirming(false);
          if (now?.agent.active_settings_id === settingsId) {
            await onPublished();
            return;
          }
          setFailure(agentRefusal(t, error, role));
        },
      },
    );
  };
  return (
    <section className={AGENT_FORM}>
      <StepHeading focus={focus}>{t("agents.flow.preview")}</StepHeading>
      <Alert variant="blue">
        <AlertDescription>{t("agents.preview.unpublished")}</AlertDescription>
      </Alert>
      <InstructionWarnings lines={warnings} />
      {summary}
      {/* A preview calls the model too, so it waits for a budget. */}
      {agent?.awaiting_budget ? (
        <BudgetZeroBanner agent={agent} />
      ) : (
        <PreviewChat
          key={settingsId}
          settingsId={settingsId}
          agentName={name}
        />
      )}
      <RefusalNote>{failure}</RefusalNote>
      <StepFooter
        next="preview"
        back={
          <Button type="button" variant="outline" onClick={onEdit}>
            {t("agents.flow.editSettings")}
          </Button>
        }
      >
        <LaterLink agentId={agentId} label="agents.flow.publishLater" />
        <Button
          type="button"
          disabled={publish.isPending}
          onClick={() => setConfirming(true)}
        >
          {t("agents.publish.confirm")}
        </Button>
      </StepFooter>
      <PublishDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!publish.isPending) setConfirming(open);
        }}
        agent={name}
        team={team}
        teamId={teamId}
        busy={publish.isPending}
        onConfirm={run}
      />
    </section>
  );
}

/**
 * Every step's last rows: what comes next, then the way back and the way on
 * side by side, in the same place on each step.
 */
function StepFooter({
  next,
  back,
  children,
}: {
  readonly next: keyof Steps;
  readonly back?: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="mt-2 flex flex-col gap-4">
      <Text variant="sub">{t(STEP_NEXT[next])}</Text>
      <MakingFoot>
        {back}
        {children}
      </MakingFoot>
    </div>
  );
}

/** What was made, once it is saved. */
function AgentSummary({
  name,
  slug,
  team,
  model,
  published,
}: {
  readonly name: string;
  readonly slug: string;
  readonly team: string;
  readonly model: string;
  readonly published: boolean;
}) {
  const { t } = useI18n();
  return (
    <KeyValueList
      items={[
        { label: t("agents.flow.team"), value: team },
        { label: t("agents.name"), value: name },
        {
          label: t("agents.slug"),
          value: (
            <Text as="span" className="font-mono wrap-anywhere">
              {slug}
            </Text>
          ),
        },
        {
          label: t("agentCard.model"),
          value: (
            <span className="inline-flex min-w-0 items-center gap-2">
              <ModelMark model={model} />
              <span className="min-w-0 wrap-anywhere">{model}</span>
            </span>
          ),
        },
        {
          label: t("agents.summary.state"),
          value: t(published ? "agents.state.published" : "agents.state.draft"),
        },
      ]}
    />
  );
}

function LaterLink({
  agentId,
  label = "agents.flow.later",
}: {
  readonly agentId: string;
  readonly label?: MessageKey;
}) {
  const { t } = useI18n();
  return (
    <Button asChild variant="ghost">
      <Link to="/agents/$id" params={{ id: agentId }}>
        {t(label)}
      </Link>
    </Button>
  );
}
