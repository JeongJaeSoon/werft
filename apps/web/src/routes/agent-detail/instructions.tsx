import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  AgentCard,
  AgentDetail,
  SaveAgentResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Button,
  CodeBlock,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Section,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { type FormEvent, type RefObject, useState } from "react";
import { agentListsFilter, queryKeysOf } from "../../api/queries.ts";
import { useRole } from "../../auth/guard.tsx";
import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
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
  const current = shownVersion(detail)?.card.agents_md ?? "";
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
    mutationFn: ({ card, agentsMd, activate }) => {
      const { agents_md: _replaced, ...rest } = card;
      const connection =
        detail.draft?.connection_id ?? releasedConnection(detail);
      return unwrap(
        client.PATCH("/v1/agents/{id}", {
          params: { path: { id: detail.agent.id } },
          body: {
            card: toApiCard({
              ...rest,
              ...(agentsMd === "" ? {} : { agents_md: agentsMd }),
            }),
            ...(connection ? { connection_id: connection } : {}),
            ...(activate ? {} : { activate: false }),
          },
        }),
      ) as Promise<SaveAgentResponse>;
    },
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
  const over = bytes - REPOSITORY_INSTRUCTIONS_MAX_BYTES;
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
                  max: number(REPOSITORY_INSTRUCTIONS_MAX_BYTES),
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
                      max: number(REPOSITORY_INSTRUCTIONS_MAX_BYTES),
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
            <div className="flex flex-col gap-1">
              <OutcomeLine outcome={result.outcome} />
              {result.warnings.map((warning) => (
                <Text key={warning} variant="sub" className="wrap-anywhere">
                  {warning}
                </Text>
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
