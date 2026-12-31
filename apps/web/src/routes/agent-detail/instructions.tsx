import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentCard,
  AgentDetail,
  AgentVersion,
  SaveAgentResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  CodeBlock,
  MoreLink,
  Section,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { type FormEvent, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useHasPermission, useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { toApiCard } from "../../components/agent-card-form.tsx";
import {
  AgentInstructionsField,
  InstructionWarnings,
  instructionsLimit,
  instructionsTooBig,
  instructionWarnings,
} from "../../components/agent-instructions-field.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import {
  AgentSettingsConflict,
  revisionsOf,
  settingsChanged,
} from "../../components/agent-settings-conflict.tsx";
import { published } from "../../components/agent-state.tsx";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { useI18n } from "../../i18n/i18n.tsx";
import { savedOutcome } from "./held-settings.tsx";
import { TakesFocus } from "./placement.tsx";
import { settingsConnection } from "./settings-history.tsx";
import { draftVersion, shownVersion } from "./versions.tsx";

/** The save a card with only its instructions changed sends. */
function requestBody(
  detail: AgentDetail,
  card: AgentCard,
  agentsMd: string,
  activate: boolean,
) {
  const { agents_md: _replaced, ...rest } = card;
  const connection = detail.draft?.connection_id ?? settingsConnection(detail);
  return {
    card: toApiCard({
      ...rest,
      ...(agentsMd === "" ? {} : { agents_md: agentsMd }),
    }),
    ...(connection ? { connection_id: connection } : {}),
    activate,
    expected_revisions: revisionsOf(detail),
  };
}

/** The version that gave `shown` its instructions: the last one to change them. */
function changedIn(
  detail: AgentDetail,
  shown: AgentVersion | undefined,
): AgentVersion | undefined {
  if (!shown) return undefined;
  let since: AgentVersion | undefined;
  for (const version of [...detail.versions].sort(
    (a, b) => a.version_no - b.version_no,
  )) {
    if (version.version_no > shown.version_no) break;
    if (since?.card.agents_md !== version.card.agents_md) since = version;
  }
  return since;
}

/**
 * The card an edit starts from: the one a waiting save holds, as the card
 * editor's does, so it never drops that save's other changes.
 */
const editedCard = (detail: AgentDetail) =>
  (draftVersion(detail) ?? shownVersion(detail))?.card;

/** What is typed, over the agent it is typed over. */
interface Edit {
  readonly text: string;
  readonly seen: AgentDetail;
  /** The agent changed under the edit and was read again. */
  readonly reloaded: boolean;
}

interface Result {
  readonly outcome: Outcome;
  /** What the save stored but warns about. */
  readonly warnings: readonly string[];
}

/**
 * The agent's own instructions (`agents_md`): the ones new sessions run, a
 * waiting draft's change to them, and an editor that saves the card with
 * only them changed.
 */
export function AgentInstructions({
  detail,
}: {
  readonly detail: AgentDetail;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const ownSize = useHasPermission("workspace.manage");
  const manages = useManagesAgent();
  const shown = shownVersion(detail);
  const current = shown?.card.agents_md ?? "";
  const changed = current === "" ? undefined : changedIn(detail, shown);
  const draft = draftVersion(detail);
  // Null while not editing. The agent may be read again meanwhile; the edit
  // stays over the one it began on.
  const [edit, setEdit] = useState<Edit | null>(null);
  const base = editedCard(edit?.seen ?? detail);
  const unpublished = !published((edit?.seen ?? detail).agent);
  const [conflict, setConflict] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const close = () => {
    setEdit(null);
    setConflict(false);
  };

  const save = useMutation<
    SaveAgentResponse,
    ApiError,
    {
      readonly seen: AgentDetail;
      readonly card: AgentCard;
      readonly agentsMd: string;
      readonly activate: boolean;
    }
  >({
    mutationFn: ({ seen, card, agentsMd, activate }) =>
      unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: seen.agent.id } },
          body: requestBody(seen, card, agentsMd, activate),
        }),
      ) as Promise<SaveAgentResponse>,
    onMutate: () => setResult(null),
    onSuccess: async (updated) => {
      const {
        settings_save: settingsSave,
        warnings: _warnings,
        agents_md_secret_lines: _secretLines,
        ...stored
      } = updated;
      queryClient.setQueryData(
        queryKeysOf(client).agent(detail.agent.id),
        stored,
      );
      close();
      setResult({
        outcome: savedOutcome(t, settingsSave),
        warnings: instructionWarnings(t, locale, updated),
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
    onError: (error) =>
      settingsChanged(error)
        ? setConflict(true)
        : setResult({
            outcome: { kind: "error", text: agentRefusal(t, error, role) },
            warnings: [],
          }),
  });

  const max =
    edit === null || !base
      ? 0
      : instructionsLimit(
          ownSize,
          edit.text,
          requestBody(edit.seen, base, edit.text, !unpublished),
        );
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A textarea never submits on Enter, so only the enabled button gets here.
    if (edit === null || !base) return;
    save.mutate({
      seen: edit.seen,
      card: base,
      agentsMd: edit.text,
      // An unpublished agent is published only by its own button.
      activate: !unpublished,
    });
  };

  return (
    <Section
      title={t("agent.instructions.title")}
      description={t("agent.instructions.intro")}
      actions={
        manages && base && edit === null ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setResult(null);
              setEdit({
                text: base.agents_md ?? "",
                seen: detail,
                reloaded: false,
              });
            }}
          >
            {t("agent.instructions.edit")}
          </Button>
        ) : null
      }
    >
      <div className={SECTION_BODY}>
        {edit === null ? (
          <>
            {changed ? (
              <TableContainer label={t("agent.instructions.title")} framed>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        {t("agent.instructions.source")}
                      </TableHead>
                      <TableHead scope="col">
                        {t("agent.instructions.from")}
                      </TableHead>
                      <TableHead scope="col">
                        {t("agent.instructions.changed")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell>{t("agent.instructions.console")}</TableCell>
                      <TableCell>{t("agent.instructions.here")}</TableCell>
                      <TableCell>
                        {new Intl.DateTimeFormat(locale, {
                          month: "short",
                          day: "numeric",
                        }).format(new Date(changed.created_at))}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </TableContainer>
            ) : null}
            {current === "" ? (
              <Text variant="sub">{t("agent.instructions.empty")}</Text>
            ) : (
              <CodeBlock>{current}</CodeBlock>
            )}
            {draft && (draft.card.agents_md ?? "") !== current ? (
              <RevisionDiff
                before={current}
                after={draft.card.agents_md ?? ""}
                beforeLabel={t("agent.instructions.current")}
                afterLabel={t("agent.instructions.draft")}
              />
            ) : null}
          </>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <AgentInstructionsField
              label={t("agent.instructions.field")}
              rows={12}
              value={edit.text}
              max={max}
              onChange={(typed) => setEdit({ ...edit, text: typed })}
            />
            <TakesFocus on={conflict}>
              <AgentSettingsConflict
                agentId={detail.agent.id}
                onReloaded={(latest) => {
                  setEdit(
                    (typed) =>
                      typed && { ...typed, seen: latest, reloaded: true },
                  );
                  setConflict(false);
                }}
              />
            </TakesFocus>
            {edit.reloaded && !conflict ? (
              <RevisionDiff
                before={base?.agents_md ?? ""}
                after={edit.text}
                beforeLabel={t("agent.instructions.current")}
                afterLabel={t("agent.instructions.draft")}
              />
            ) : null}
            <Text variant="sub">{t("agent.instructions.reflect")}</Text>
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                disabled={
                  instructionsTooBig(edit.text, max) ||
                  save.isPending ||
                  conflict
                }
                busy={save.isPending && t("agent.card.saving")}
              >
                {t("agent.card.save")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={save.isPending}
                onClick={() => {
                  setResult(null);
                  close();
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        )}
        <TakesFocus on={result}>
          {result ? (
            <div className="flex flex-col gap-2">
              <OutcomeLine outcome={result.outcome} />
              <InstructionWarnings lines={result.warnings} />
            </div>
          ) : null}
        </TakesFocus>
        <MoreLink asChild size="control" className="self-start">
          <Link
            to="/agents/$id"
            params={{ id: detail.agent.id }}
            search={{ tab: "history" }}
          >
            {t("agent.instructions.history")}
          </Link>
        </MoreLink>
      </div>
    </Section>
  );
}
