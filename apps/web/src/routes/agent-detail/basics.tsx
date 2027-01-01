import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, type components, unwrap } from "@werft-ai/client";
import type {
  Agent,
  AgentCharacter,
  AgentDetail,
  ListConnectionOptionsResponse,
  SaveAgentResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { AgentFace } from "@werft-ai/react/components";
import {
  Alert,
  AlertDescription,
  Badge,
  Code,
  CopyButton,
  Field,
  FieldError,
  FieldLabel,
  Input,
  ModelMark,
  RefusalNote,
  RowAction,
  type SettingChoice,
  SettingRow,
  SettingsSection,
  Textarea,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import {
  agentListsFilter,
  connectionsQuery,
  queryKeysOf,
} from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import { AGENT_DESCRIPTION_MAX_LENGTH } from "../../auth/limits.ts";
import {
  AGENT_CARD_LANGUAGE_VALUES,
  cardFromDraft,
  draftFromCard,
  languageLabel,
  modelOptions,
} from "../../components/agent-card-form.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import {
  AgentSettingsConflict,
  revisionsOf,
  settingsChanged,
} from "../../components/agent-settings-conflict.tsx";
import { published } from "../../components/agent-state.tsx";
import { CharacterPicker } from "../../components/character-picker.tsx";
import { sameCharacter } from "../../components/character-value.ts";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { errorKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { FormDialog } from "../settings-entries.tsx";
import { DmSetting } from "./dm-setting.tsx";
import { HeldSettings, savedOutcome } from "./held-settings.tsx";
import { TakesFocus } from "./placement.tsx";
import { settingsConnection } from "./settings-history.tsx";
import { draftVersion, shownVersion } from "./versions.tsx";

type TextSetting =
  | "name"
  | "description"
  | "model"
  | "judgmentModel"
  | "language";
type Setting = TextSetting | "character";

type Change =
  | { readonly setting: TextSetting; readonly value: string }
  | { readonly setting: "character"; readonly value: AgentCharacter };

/** They change the agent's row alone, never what it runs. */
const isIdentity = (setting: Setting) =>
  setting === "name" || setting === "description" || setting === "character";

/**
 * The card a save starts from: the one saved last, in use or held, so a save
 * never drops what a held one changed.
 */
const savedCard = (detail: AgentDetail) =>
  (draftVersion(detail) ?? shownVersion(detail))?.card;
const savedConnection = (detail: AgentDetail) =>
  detail.draft?.connection_id ?? settingsConnection(detail);

/** A model is picked with the connection that offers it. */
const modelKey = (connection: string | undefined, model: string) =>
  JSON.stringify([connection ?? "", model]);

/**
 * Saves one setting. The API takes the whole card, so only this setting is
 * changed on the card the screen shows, and the save names the revisions the
 * screen shows: one made over another person's save is refused.
 */
function useSaveSetting(detail: AgentDetail) {
  const agentId = detail.agent.id;
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const [outcome, setOutcome] = useState<
    (Outcome & { readonly setting: Setting }) | null
  >(null);
  const [conflict, setConflict] = useState<Setting | null>(null);
  const save = useMutation<SaveAgentResponse, ApiError, Change>({
    mutationFn: async (change) => {
      const { setting, value } = change;
      const send = (body: components["schemas"]["UpdateAgentRequest"]) =>
        unwrap(
          client.PATCH("/v1/agents/{id}", {
            params: { path: { id: agentId } },
            body,
          }),
        ) as Promise<SaveAgentResponse>;
      if (isIdentity(setting)) return send({ [setting]: value });
      const card = savedCard(detail);
      if (!card) throw new Error("the agent has no card to change");
      let connection = savedConnection(detail);
      let changed = { [setting]: value };
      if (change.setting === "model") {
        const [picked, model] = JSON.parse(change.value) as [string, string];
        connection = picked;
        changed = { model };
      }
      return send({
        card: cardFromDraft({ ...draftFromCard(card), ...changed }, card),
        ...(connection ? { connection_id: connection } : {}),
        // An unpublished agent is published only by its own button.
        activate: published(detail.agent),
        expected_revisions: revisionsOf(detail),
      });
    },
    onMutate: () => {
      setOutcome(null);
      setConflict(null);
    },
    onSuccess: async ({ settings_save: save, ...updated }, { setting }) => {
      queryClient.setQueryData(queryKeysOf(client).agent(agentId), updated);
      setOutcome(
        isIdentity(setting)
          ? { setting, kind: "notice", text: t("agent.identitySaved") }
          : // A refused save is said by the held line above the rows.
            updated.draft?.failure
            ? null
            : { setting, ...savedOutcome(t, save, savedCard(updated)) },
      );
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
    onError: (error, { setting }) =>
      settingsChanged(error)
        ? setConflict(setting)
        : setOutcome({
            setting,
            kind: "error",
            text: agentRefusal(t, error, role),
          }),
  });
  /** Said beside the setting it is of. */
  const said = (setting: Setting) =>
    conflict === setting ? (
      <TakesFocus on>
        <AgentSettingsConflict
          agentId={agentId}
          onReloaded={() => setConflict(null)}
        />
      </TakesFocus>
    ) : outcome?.setting === setting ? (
      <OutcomeLine outcome={outcome} />
    ) : null;
  return { save, outcome, said, clear: () => setOutcome(null) };
}

interface SettingsProps {
  readonly detail: AgentDetail;
  readonly manages: boolean;
}

/** What the agent is called and looks like; each setting saves by itself. */
export function AgentBasics({ detail, manages }: SettingsProps) {
  const { t } = useI18n();
  const { agent } = detail;
  const [copyFailed, setCopyFailed] = useState(false);
  const { save, outcome, said, clear } = useSaveSetting(detail);
  const [changing, setChanging] = useState<{
    readonly setting: "name" | "description";
    readonly opener: HTMLElement;
  } | null>(null);
  const values = { name: agent.name, description: agent.description ?? "" };
  const labels = {
    name: t("agents.name"),
    description: t("agents.description"),
  };
  const withheld = manages ? undefined : t("guard.only.agentManager");
  const change = (setting: keyof typeof values) => (
    <RowAction
      aria-label={t("agent.basic.changeOf", { setting: labels[setting] })}
      onClick={(event) => {
        clear();
        setChanging({ setting, opener: event.currentTarget });
      }}
    >
      {t("agent.basic.change")}
    </RowAction>
  );

  return (
    <SettingsSection
      title={t("agent.basic.title")}
      rows={
        <>
          <SettingRow
            title={labels.name}
            status={agent.name}
            locked={withheld}
            actions={change("name")}
            result={changing ? undefined : said("name")}
          />
          {agent.character ? (
            <CharacterRow
              agent={{ ...agent, character: agent.character }}
              save={manages ? save : null}
              said={said("character")}
            />
          ) : null}
          <SettingRow
            title={t("agents.slug")}
            description={t("agent.basic.slugHint")}
            status={<Code>{agent.slug}</Code>}
            actions={
              <CopyButton
                value={agent.slug}
                variant="outline"
                size="sm"
                label={t("agent.basic.copySlug")}
                description={t("agents.slug")}
                copiedMessage={t("agent.card.copied")}
                iconClassName="size-3.5"
                onResult={(ok) => setCopyFailed(!ok)}
              />
            }
            result={
              copyFailed ? (
                <RefusalNote>{t("agent.card.copyFailed")}</RefusalNote>
              ) : undefined
            }
          />
          <SettingRow
            title={labels.description}
            // As long as its writer made it: read where there is room.
            description={agent.description || undefined}
            describesValue={true}
            status={agent.description ? undefined : t("agent.panel.none")}
            locked={withheld}
            actions={change("description")}
            result={changing ? undefined : said("description")}
          />
          <DmSetting agent={agent} manages={manages} />
        </>
      }
    >
      {changing ? (
        <ChangeText
          setting={changing.setting}
          opener={changing.opener}
          label={labels[changing.setting]}
          value={values[changing.setting]}
          save={save}
          error={outcome?.kind === "error" ? outcome.text : null}
          onClose={() => setChanging(null)}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Which models the agent runs and what it answers in. */
export function AgentModel({ detail, manages }: SettingsProps) {
  const { t } = useI18n();
  const { client } = useWerft();
  const { save, said } = useSaveSetting(detail);
  const catalog = useQuery({ ...connectionsQuery(client), enabled: manages });
  const card = savedCard(detail);
  const connection = savedConnection(detail);
  // The choice being saved shows until the answer; a refusal puts the saved
  // one back.
  const pick = (
    setting: TextSetting,
    value: string,
    options: readonly { value: string; label: string; model?: string }[],
  ): SettingChoice => ({
    value:
      save.isPending && save.variables.setting === setting
        ? save.variables.value
        : value,
    busy: save.isPending,
    options: options.map(({ model, ...option }) => ({
      ...option,
      mark: model ? <ModelMark model={model} /> : undefined,
    })),
    onChange: (next) => save.mutate({ setting, value: next }),
  });
  const withheld = manages ? undefined : t("guard.only.agentManager");
  const models = card
    ? modelChoices(catalog.data?.items, connection, card.model)
    : [];
  const current = models.find((option) => option.current);
  const judging = card?.judgment_model ?? "";
  const judges = modelOptions(
    catalog.data?.items.find((item) => item.id === connection),
    judging,
  );
  const unlisted = (option: { offered: boolean } | undefined) =>
    catalog.isSuccess && option?.offered === false;
  const uncataloged = (model: string) =>
    catalog.isSuccess ? t("agentCard.modelUncataloged", { model }) : model;

  return (
    <SettingsSection
      title={t("agent.model.title")}
      description={t("agent.basic.intro")}
      rows={
        card ? (
          <>
            <SettingRow
              title={t("agentCard.model")}
              locked={withheld}
              {...(unlisted(current) &&
                warned(t, t("agentCard.modelUncatalogedWarning")))}
              choice={pick(
                "model",
                modelKey(connection, card.model),
                models.map(({ value, label, model, offered }) => ({
                  value,
                  model,
                  label: offered ? label : uncataloged(label),
                })),
              )}
              result={
                catalog.error ? (
                  <FieldError>
                    {t("agentCard.modelsFailed", {
                      reason: t(errorKey((catalog.error as ApiError).code)),
                    })}
                  </FieldError>
                ) : catalog.data?.items.length === 0 ? (
                  <FieldError>{t("agentCard.connectionNone")}</FieldError>
                ) : (
                  said("model")
                )
              }
            />
            <SettingRow
              title={t("agentCard.judgmentModel")}
              description={t("agent.basic.judgmentHint")}
              locked={withheld}
              {...(unlisted(judges.find(({ model }) => model === judging)) &&
                warned(t, t("agentCard.judgmentModelUncatalogedWarning")))}
              choice={pick("judgmentModel", judging, [
                { value: "", label: t("agent.basic.judgmentSame") },
                ...judges.map(({ model, offered }) => ({
                  value: model,
                  model,
                  label: offered ? model : uncataloged(model),
                })),
              ])}
              result={said("judgmentModel")}
            />
            <SettingRow
              title={t("agentCard.language")}
              description={t("agentCard.language.hint")}
              locked={withheld}
              choice={pick(
                "language",
                card.language,
                AGENT_CARD_LANGUAGE_VALUES.map((value) => ({
                  value,
                  label: languageLabel(t, value),
                })),
              )}
              result={said("language")}
            />
          </>
        ) : null
      }
    >
      <HeldSettings detail={detail} manages={manages} />
    </SettingsSection>
  );
}

/** The picture beside the agent's name, and the board that changes it. */
function CharacterRow({
  agent,
  save,
  said,
}: {
  readonly agent: Agent & { readonly character: AgentCharacter };
  /** Null for a reader who may not change it. */
  readonly save: ReturnType<typeof useSaveSetting>["save"] | null;
  readonly said: ReactNode;
}) {
  const { t } = useI18n();
  const pending =
    save?.isPending && save.variables.setting === "character"
      ? save.variables.value
      : null;
  return (
    <SettingRow
      title={t("agent.basic.character")}
      status={
        <AgentFace
          agent={{ ...agent, character: pending ?? agent.character }}
          size="lg"
        />
      }
      locked={save ? undefined : t("guard.only.agentManager")}
      actions={
        save ? (
          <CharacterPicker
            label={t("agent.basic.characterNext")}
            value={agent.character}
            busy={save.isPending}
            onPick={(value) => {
              if (!sameCharacter(value, agent.character))
                save.mutate({ setting: "character", value });
            }}
          />
        ) : undefined
      }
      result={said}
    />
  );
}

/** Every model a connection offers, and the saved one even when none does. */
function modelChoices(
  connections: ListConnectionOptionsResponse["items"] | undefined,
  connection: string | undefined,
  model: string,
) {
  const saved = modelKey(connection, model);
  const choices = (connections ?? []).flatMap((item) =>
    item.models.map((offered) => ({
      value: modelKey(item.id, offered),
      label: `${item.id} · ${offered}`,
      model: offered,
      offered: true,
      current: modelKey(item.id, offered) === saved,
    })),
  );
  return choices.some((choice) => choice.current)
    ? choices
    : [
        ...choices,
        {
          value: saved,
          label: connection ? `${connection} · ${model}` : model,
          model,
          offered: false,
          current: true,
        },
      ];
}

/** A warning a row says before it is pressed, and whole in its window. */
const warned = (t: Translate, text: string) => ({
  badge: <Badge variant="amber">{t("isolationChecks.warning")}</Badge>,
  details: (
    <Alert variant="amber">
      <AlertDescription>{text}</AlertDescription>
    </Alert>
  ),
});

/** The name's and the description's window, mounted with each opening. */
function ChangeText({
  setting,
  opener,
  label,
  value,
  save,
  error,
  onClose,
}: {
  readonly setting: "name" | "description";
  readonly opener: HTMLElement;
  readonly label: string;
  readonly value: string;
  readonly save: ReturnType<typeof useSaveSetting>["save"];
  readonly error: string | null;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(value);
  // What it was opened on: sending that would undo a change made elsewhere.
  const [began] = useState(value);
  return (
    <FormDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      opener={opener}
      pending={save.isPending}
      title={t("agent.basic.changeOf", { setting: label })}
      description={t("agent.card.identityHint")}
      error={error}
      submitLabel={t("agent.card.save")}
      pendingLabel={t("agent.card.saving")}
      blocked={
        setting === "name" && !text.trim() ? t("common.fillFirst") : false
      }
      onSubmit={() => {
        const next = text.trim();
        if (next === began) onClose();
        else save.mutate({ setting, value: next }, { onSuccess: onClose });
      }}
    >
      <Field>
        <FieldLabel>{label}</FieldLabel>
        {setting === "name" ? (
          <Input
            required
            maxLength={120}
            value={text}
            readOnly={save.isPending}
            onChange={(event) => setText(event.target.value)}
          />
        ) : (
          <Textarea
            maxLength={AGENT_DESCRIPTION_MAX_LENGTH}
            rows={3}
            value={text}
            readOnly={save.isPending}
            onChange={(event) => setText(event.target.value)}
          />
        )}
      </Field>
    </FormDialog>
  );
}
