import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentCard,
  AgentDetail,
  AgentVersion,
  SaveAgentResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  Button,
  CodeBlock,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Section,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type FormEvent, type RefObject, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
  REQUEST_BODY_MAX_BYTES,
} from "../../auth/limits.ts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { toApiCard } from "../../components/agent-card-form.tsx";
import { agentRefusal } from "../../components/agent-refusal.ts";
import { type Outcome, OutcomeLine } from "../../components/outcome.tsx";
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { saveFailureText } from "./effective-behavior.tsx";
import { TakesFocus } from "./placement.tsx";
import { releasedConnection } from "./releases.tsx";
import { draftVersion, shownVersion } from "./versions.tsx";

const utf8 = new TextEncoder();

const SAVED: Record<
  Exclude<SaveAgentResponse["release"]["status"], "failed">,
  MessageKey
> = {
  applied: "agent.save.applied",
  saved: "agent.save.savedOnly",
  unchanged: "agent.savedNoChange",
  superseded: "agent.save.superseded",
};

/** The save a card with only its instructions changed sends. */
function requestBody(
  detail: AgentDetail,
  card: AgentCard,
  agentsMd: string,
  activate: boolean,
) {
  const { agents_md: _replaced, ...rest } = card;
  const connection = detail.draft?.connection_id ?? releasedConnection(detail);
  return {
    card: toApiCard({
      ...rest,
      ...(agentsMd === "" ? {} : { agents_md: agentsMd }),
    }),
    ...(connection ? { connection_id: connection } : {}),
    ...(activate ? {} : { activate: false }),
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
  releaseSection,
}: {
  readonly detail: AgentDetail;
  readonly releaseSection: RefObject<HTMLDivElement | null>;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const manages = useManagesAgent();
  const shown = shownVersion(detail);
  const current = shown?.card.agents_md ?? "";
  const changed = current === "" ? undefined : changedIn(detail, shown);
  // A save starts from the version a waiting save holds, as the card
  // editor's does, so it never drops that save's other changes.
  const draft = draftVersion(detail);
  const base = (draft ?? shownVersion(detail))?.card;
  const unpublished = detail.agent.active_release_id === null;
  // Null while not editing.
  const [text, setText] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const number = (value: number) => value.toLocaleString(locale);

  const save = useMutation<
    SaveAgentResponse,
    ApiError,
    {
      readonly card: AgentCard;
      readonly agentsMd: string;
      readonly activate: boolean;
    }
  >({
    mutationFn: ({ card, agentsMd, activate }) =>
      unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: detail.agent.id } },
          body: requestBody(detail, card, agentsMd, activate),
        }),
      ) as Promise<SaveAgentResponse>,
    onMutate: () => setResult(null),
    onSuccess: async (updated) => {
      const {
        release,
        warnings = [],
        agents_md_secret_lines: secretLines,
        ...stored
      } = updated;
      queryClient.setQueryData(
        queryKeysOf(client).agent(detail.agent.id),
        stored,
      );
      setText(null);
      setResult({
        outcome:
          release.status === "failed"
            ? {
                kind: "error",
                text: t("agent.save.failed", {
                  reason: saveFailureText(t, release.reason),
                }),
              }
            : { kind: "notice", text: t(SAVED[release.status]) },
        warnings: [
          ...(warnings.includes("agents_md_long")
            ? [
                t("agent.instructions.long", {
                  warn: number(REPOSITORY_INSTRUCTIONS_WARN_LENGTH),
                }),
              ]
            : []),
          ...(warnings.includes("agents_md_past_conversation_turn")
            ? [t("agent.instructions.pastConversation")]
            : []),
          ...(secretLines
            ? [
                t("agent.instructions.secret", {
                  lines: secretLines.join(", "),
                }),
              ]
            : []),
        ],
      });
      await queryClient.invalidateQueries(agentListsFilter(client));
    },
    onError: (error) =>
      setResult({
        outcome: { kind: "error", text: agentRefusal(t, error, role) },
        warnings: [],
      }),
  });

  const bytes = text === null ? 0 : utf8.encode(text).length;
  // The server takes the instructions' own size only from a workspace admin's
  // console; anyone else's whole body fits REQUEST_BODY_MAX_BYTES, so the
  // instructions get what the rest of it leaves. Measured as a draft save,
  // the longest body, so neither button sends what the server refuses.
  const max =
    role === "admin" || text === null || !base
      ? REPOSITORY_INSTRUCTIONS_MAX_BYTES
      : REQUEST_BODY_MAX_BYTES -
        (utf8.encode(JSON.stringify(requestBody(detail, base, text, false)))
          .length -
          bytes);
  const over = bytes - max;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A textarea never submits on Enter, so only the enabled buttons get here.
    if (text === null || !base) return;
    const asDraft =
      (event.nativeEvent as SubmitEvent).submitter?.dataset.draft === "true";
    // An unpublished agent is published only by its own button.
    save.mutate({
      card: base,
      agentsMd: text,
      activate: !asDraft && !unpublished,
    });
  };

  return (
    <Section
      title={t("agent.instructions.title")}
      description={t("agent.instructions.intro")}
      actions={
        manages && base && text === null ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setResult(null);
              setText(base.agents_md ?? "");
            }}
          >
            {t("agent.instructions.edit")}
          </Button>
        ) : null
      }
    >
      <div className={SECTION_BODY}>
        {text === null ? (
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
                        {t("agent.instructions.changedAt", {
                          date: new Intl.DateTimeFormat(locale, {
                            month: "short",
                            day: "numeric",
                          }).format(new Date(changed.created_at)),
                          version: changed.version_no,
                        })}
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
            <Field>
              <FieldLabel>{t("agent.instructions.field")}</FieldLabel>
              <Textarea
                rows={12}
                className="font-mono"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <FieldDescription>
                {t("agent.instructions.size", {
                  bytes: number(bytes),
                  max: number(max),
                })}
              </FieldDescription>
              {text.length > REPOSITORY_INSTRUCTIONS_WARN_LENGTH ? (
                <FieldDescription>
                  {t("agent.instructions.long", {
                    warn: number(REPOSITORY_INSTRUCTIONS_WARN_LENGTH),
                  })}
                </FieldDescription>
              ) : null}
              <FieldError>
                {over > 0
                  ? t("agent.instructions.tooBig", {
                      max: number(max),
                      over: number(over),
                    })
                  : null}
              </FieldError>
            </Field>
            <Text variant="sub">{t("agent.instructions.reflect")}</Text>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={over > 0 || save.isPending}>
                {save.isPending ? t("agent.card.saving") : t("agent.card.save")}
              </Button>
              {unpublished ? null : (
                <Button
                  type="submit"
                  variant="outline"
                  data-draft="true"
                  disabled={over > 0 || save.isPending}
                >
                  {t("agent.instructions.saveDraft")}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                disabled={save.isPending}
                onClick={() => {
                  setResult(null);
                  setText(null);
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
              {result.warnings.map((warning) => (
                <Alert key={warning} variant="amber">
                  <AlertDescription className="wrap-anywhere">
                    {warning}
                  </AlertDescription>
                </Alert>
              ))}
            </div>
          ) : null}
        </TakesFocus>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="self-start px-0"
          onClick={() => releaseSection.current?.focus()}
        >
          {t("agent.instructions.history")}
        </Button>
      </div>
    </Section>
  );
}
