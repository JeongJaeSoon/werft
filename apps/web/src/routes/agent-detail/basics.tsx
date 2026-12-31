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
  Button,
  CopyButton,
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
  FieldError,
  FieldLabel,
  Input,
  ModelMark,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  SettingRow,
  SettingsSection,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type FormEvent, type ReactNode, useState } from "react";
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
import { errorKey, useI18n } from "../../i18n/i18n.tsx";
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

// A long description wraps in its part of the row, beside its button.
const VALUE = "max-w-80 min-w-0 flex-1 text-right wrap-anywhere";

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
  const text = (
    setting: "name" | "description",
    label: string,
    value: string,
  ) => (
    <SettingRow
      title={label}
      meta={said(setting)}
      // The label's word is kept whole first.
      className="grid-cols-[minmax(min-content,1fr)_minmax(0,auto)] break-keep"
      actions={
        <>
          <Text as="span" variant="sub" className={VALUE}>
            {value || t("agent.panel.none")}
          </Text>
          {manages ? (
            <ChangeText
              setting={setting}
              label={label}
              value={value}
              save={save}
              error={
                outcome?.setting === setting && outcome.kind === "error"
                  ? outcome.text
                  : null
              }
              onOpen={clear}
            />
          ) : null}
        </>
      }
    />
  );

  return (
    <SettingsSection
      title={t("agent.basic.title")}
      rows={
        <>
          {text("name", t("agents.name"), agent.name)}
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
            stackOnPhone
            meta={
              copyFailed ? (
                <RefusalNote>{t("agent.card.copyFailed")}</RefusalNote>
              ) : null
            }
            actions={
              <>
                <Badge variant="gray" className="min-w-0 font-mono">
                  {agent.slug}
                </Badge>
                <CopyButton
                  value={agent.slug}
                  variant="outline"
                  size="sm"
                  label={t("agent.basic.copySlug")}
                  description={t("agents.slug")}
                  // Room kept for the longer words would cost the hint a line
                  // on a phone.
                  copiedMessage={t("agent.card.copied")}
                  iconClassName="size-3.5"
                  onResult={(ok) => setCopyFailed(!ok)}
                />
              </>
            }
          />
          {text(
            "description",
            t("agents.description"),
            agent.description ?? "",
          )}
          <DmSetting agent={agent} manages={manages} />
        </>
      }
    />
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
  const select = (
    setting: TextSetting,
    label: string,
    value: string,
    options: readonly { value: string; label: string; model?: string }[],
  ) => {
    if (!manages) return null;
    const shown =
      save.isPending && save.variables.setting === setting
        ? save.variables.value
        : value;
    const model = options.find((option) => option.value === shown)?.model;
    return (
      <NativeSelect
        aria-label={label}
        mark={model && <ModelMark model={model} />}
        className="max-w-full sm:max-w-sm"
        value={shown}
        aria-disabled={save.isPending || undefined}
        onChange={(event) => {
          if (!save.isPending)
            save.mutate({ setting, value: event.target.value });
        }}
      >
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    );
  };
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
              meta={
                <>
                  {manages ? null : (
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <ModelMark model={card.model} />
                      <span className="min-w-0">{current?.label}</span>
                    </span>
                  )}
                  {catalog.error ? (
                    <FieldError>
                      {t("agentCard.modelsFailed", {
                        reason: t(errorKey((catalog.error as ApiError).code)),
                      })}
                    </FieldError>
                  ) : null}
                  {catalog.data?.items.length === 0 ? (
                    <FieldError>{t("agentCard.connectionNone")}</FieldError>
                  ) : null}
                  {unlisted(current) ? (
                    <Warning>{t("agentCard.modelUncatalogedWarning")}</Warning>
                  ) : null}
                  {said("model")}
                </>
              }
              stackOnPhone={manages}
              control={select(
                "model",
                t("agentCard.model"),
                modelKey(connection, card.model),
                models.map(({ value, label, model, offered }) => ({
                  value,
                  model,
                  label: offered ? label : uncataloged(label),
                })),
              )}
            />
            <SettingRow
              title={t("agentCard.judgmentModel")}
              description={t("agent.basic.judgmentHint")}
              meta={
                <>
                  {manages ? null : judging ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <ModelMark model={judging} />
                      <span className="min-w-0">{judging}</span>
                    </span>
                  ) : (
                    t("agent.basic.judgmentSame")
                  )}
                  {unlisted(judges.find(({ model }) => model === judging)) ? (
                    <Warning>
                      {t("agentCard.judgmentModelUncatalogedWarning")}
                    </Warning>
                  ) : null}
                  {said("judgmentModel")}
                </>
              }
              stackOnPhone={manages}
              control={select(
                "judgmentModel",
                t("agentCard.judgmentModel"),
                judging,
                [
                  { value: "", label: t("agent.basic.judgmentSame") },
                  ...judges.map(({ model, offered }) => ({
                    value: model,
                    model,
                    label: offered ? model : uncataloged(model),
                  })),
                ],
              )}
            />
            <SettingRow
              title={t("agentCard.language")}
              description={t("agentCard.language.hint")}
              meta={
                <>
                  {manages ? null : languageLabel(t, card.language)}
                  {said("language")}
                </>
              }
              stackOnPhone={manages}
              control={select(
                "language",
                t("agentCard.language"),
                card.language,
                AGENT_CARD_LANGUAGE_VALUES.map((value) => ({
                  value,
                  label: languageLabel(t, value),
                })),
              )}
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
      meta={said}
      actions={
        <>
          <AgentFace
            agent={{ ...agent, character: pending ?? agent.character }}
            size="lg"
          />
          {save ? (
            <CharacterPicker
              label={t("agent.basic.characterNext")}
              value={agent.character}
              busy={save.isPending}
              onPick={(value) => {
                if (!sameCharacter(value, agent.character))
                  save.mutate({ setting: "character", value });
              }}
            />
          ) : null}
        </>
      }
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

function Warning({ children }: { readonly children: ReactNode }) {
  return (
    <Alert variant="amber">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** The name's and the description's button, and the window it opens. */
function ChangeText({
  setting,
  label,
  value,
  save,
  error,
  onOpen,
}: {
  readonly setting: "name" | "description";
  readonly label: string;
  readonly value: string;
  readonly save: ReturnType<typeof useSaveSetting>["save"];
  readonly error: string | null;
  readonly onOpen: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(value);
  const title = t("agent.basic.changeOf", { setting: label });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const next = text.trim();
    // Sending the value it started from would undo a change made elsewhere.
    if (next === value) setOpen(false);
    else
      save.mutate(
        { setting, value: next },
        { onSuccess: () => setOpen(false) },
      );
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (save.isPending) return;
        if (next) {
          onOpen();
          setText(value);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={title}>
          {t("agent.basic.change")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {t("agent.card.identityHint")}
            </DialogDescription>
          </DialogHeader>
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
            <FieldError>{error}</FieldError>
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                aria-disabled={save.isPending || undefined}
              >
                {t("common.cancel")}
              </Button>
            </DialogClose>
            <DisabledReason
              mode="control"
              reason={
                setting === "name" && !text.trim()
                  ? t("common.fillFirst")
                  : undefined
              }
            >
              <Button
                type="submit"
                aria-disabled={save.isPending || undefined}
                busy={save.isPending && t("agent.card.saving")}
              >
                {t("agent.card.save")}
              </Button>
            </DisabledReason>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
