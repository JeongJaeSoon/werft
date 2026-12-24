import type {
  PutWorkspaceMcpToolsRequest,
  WorkspaceMcpServer,
  WorkspaceMcpToolDefault,
} from "@werft-ai/contracts";
import {
  Badge,
  Button,
  Code,
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
  NativeSelect,
  NativeSelectOption,
  RadioGroup,
  RadioGroupItem,
  RowLines,
  RowList,
  RowListItem,
  Text,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { Fragment, useId, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * A sentence with some of its words, the server's own, drawn in `bdi`: a name
 * that reads right to left cannot then reorder what follows it. `template`
 * holds each such word as its `{name}`.
 */
function IsolatedSentence({
  template,
  isolated,
}: {
  template: string;
  isolated: Readonly<Record<string, readonly string[]>>;
}) {
  return template.split(/(\{\w+\})/).map((part) => {
    const words = part.startsWith("{")
      ? isolated[part.slice(1, -1)]
      : undefined;
    if (words === undefined) return part;
    return (
      <Fragment key={part}>
        {words.map((word, at) => (
          <Fragment key={word}>
            {at > 0 ? ", " : null}
            <bdi>{word}</bdi>
          </Fragment>
        ))}
      </Fragment>
    );
  });
}

type Choice = "follow" | "allow" | "block";

/** What a server does with a tool no admin chose for, as a sentence. */
export const TOOL_DEFAULT_LINE = {
  read_only: "workspaceMcp.toolRules.default.read_only",
  allow_all: "workspaceMcp.toolRules.default.allow_all",
} as const satisfies Record<WorkspaceMcpToolDefault, string>;

const TOOL_DEFAULT_OPTION = {
  read_only: "workspaceMcp.toolRules.option.read_only",
  allow_all: "workspaceMcp.toolRules.option.allow_all",
} as const satisfies Record<WorkspaceMcpToolDefault, string>;

const CHOICE_LABEL = {
  follow: "workspaceMcp.toolRules.choice.follow",
  allow: "workspaceMcp.toolRules.choice.allow",
  block: "workspaceMcp.toolRules.choice.block",
} as const satisfies Record<Choice, string>;

const CHOICES: readonly Choice[] = ["follow", "allow", "block"];
const DEFAULTS: readonly WorkspaceMcpToolDefault[] = ["read_only", "allow_all"];

interface Draft {
  readonly toolDefault: WorkspaceMcpToolDefault;
  readonly choices: Readonly<Record<string, Choice>>;
}

/** What the server's tools may do, and an admin's word for each. */
export function WorkspaceMcpTools({
  server,
  manages,
  busy,
  onSave,
}: {
  readonly server: WorkspaceMcpServer;
  readonly manages: boolean;
  readonly busy: boolean;
  /** `saved` runs once the server took it, so the form shows its answer. */
  readonly onSave: (
    body: PutWorkspaceMcpToolsRequest,
    saved: () => void,
  ) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const legendId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const shown: Draft = draft ?? {
    toolDefault: server.tool_default,
    choices: Object.fromEntries(
      server.tools.map((tool) => [tool.name, tool.choice ?? "follow"]),
    ),
  };
  const name = server.name;
  const listed = new Set(server.tools.map((tool) => tool.name));
  // A tool read away since the draft began: the server refuses a word for it.
  const dropped = Object.entries(shown.choices)
    .filter(([tool, choice]) => choice !== "follow" && !listed.has(tool))
    .map(([tool]) => tool);
  const unlistable = server.tools_unlistable ?? null;
  const save = () => {
    const tool_choices: Record<string, "allow" | "block"> = {};
    for (const [tool, choice] of Object.entries(shown.choices))
      if (choice !== "follow" && listed.has(tool)) tool_choices[tool] = choice;
    onSave({ tool_default: shown.toolDefault, tool_choices }, () =>
      setDraft(null),
    );
  };

  return (
    <details className="group flex flex-col" aria-labelledby={titleId}>
      <summary className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-2 rounded-control [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <Text as="span" weight="medium" id={titleId}>
          {t("workspaceMcp.toolRules.title")}
        </Text>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        {unlistable === null ? null : (
          <Text as="p" variant="sub" className="wrap-anywhere">
            <IsolatedSentence
              template={t(
                unlistable.hint === "annotations"
                  ? "workspaceMcp.toolRules.unlistableAnnotations"
                  : "workspaceMcp.toolRules.unlistable",
                { hint: unlistable.hint, tool: "{tool}", value: "{value}" },
              )}
              isolated={{ tool: [unlistable.tool], value: [unlistable.value] }}
            />
          </Text>
        )}
        <Text as="p" variant="sub">
          {t(TOOL_DEFAULT_LINE[server.tool_default])}
        </Text>
        {manages ? (
          <FieldSet>
            <FieldLegend id={legendId} variant="label">
              {t("workspaceMcp.toolRules.defaultLegend")}
            </FieldLegend>
            <RadioGroup
              aria-labelledby={legendId}
              value={shown.toolDefault}
              disabled={busy}
              onValueChange={(value) =>
                setDraft({
                  ...shown,
                  toolDefault: value as WorkspaceMcpToolDefault,
                })
              }
              className="gap-2"
            >
              {DEFAULTS.map((value) => (
                <Field key={value} orientation="horizontal">
                  <RadioGroupItem value={value} />
                  <FieldLabel className="font-normal">
                    {t(TOOL_DEFAULT_OPTION[value])}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
          </FieldSet>
        ) : null}
        <Text as="p" variant="meta">
          {t("workspaceMcp.toolRules.trust")}
        </Text>
        {server.tools.length === 0 ? (
          <Text as="p" variant="sub">
            {t("workspaceMcp.toolRules.empty")}
          </Text>
        ) : (
          <RowList
            variant="joined"
            aria-label={t("workspaceMcp.toolRules.list", { name })}
          >
            {server.tools.map((tool) => {
              const choice = shown.choices[tool.name] ?? "follow";
              return (
                <RowListItem key={tool.name}>
                  <RowLines>
                    <div className="flex flex-wrap items-center gap-2">
                      <Code className="wrap-anywhere">{tool.name}</Code>
                      <Badge variant={tool.read_only ? "blue" : "amber"}>
                        {t(
                          tool.read_only
                            ? "workspaceMcp.toolRules.hint.read"
                            : "workspaceMcp.toolRules.hint.write",
                        )}
                      </Badge>
                      <Badge variant={tool.allowed ? "green" : "gray"}>
                        {t(
                          tool.allowed
                            ? "workspaceMcp.toolRules.allowed"
                            : "workspaceMcp.toolRules.blocked",
                        )}
                      </Badge>
                      {tool.agent_account_only ? (
                        <Badge variant="gray">
                          {t("workspaceMcp.toolRules.agentAccountOnly")}
                        </Badge>
                      ) : null}
                    </div>
                    {tool.description ? (
                      <Text as="span" variant="meta" className="wrap-anywhere">
                        {tool.description}
                      </Text>
                    ) : null}
                  </RowLines>
                  {manages ? (
                    <NativeSelect
                      size="sm"
                      aria-label={t("workspaceMcp.toolRules.choiceFor", {
                        name: tool.name,
                      })}
                      value={choice}
                      disabled={busy}
                      onChange={(event) =>
                        setDraft({
                          ...shown,
                          choices: {
                            ...shown.choices,
                            [tool.name]: event.currentTarget.value as Choice,
                          },
                        })
                      }
                    >
                      {CHOICES.map((value) => (
                        <NativeSelectOption key={value} value={value}>
                          {t(CHOICE_LABEL[value])}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  ) : (
                    <Text as="span" variant="meta">
                      {t("workspaceMcp.toolRules.choiceIs", {
                        choice: t(CHOICE_LABEL[choice]),
                      })}
                    </Text>
                  )}
                </RowListItem>
              );
            })}
          </RowList>
        )}
        {dropped.length === 0 ? null : (
          <Text as="p" variant="sub" className="wrap-anywhere">
            <IsolatedSentence
              template={
                dropped.length === 1
                  ? t("workspaceMcp.toolRules.dropped", { name: "{name}" })
                  : t("workspaceMcp.toolRules.droppedMany", {
                      count: dropped.length,
                      names: "{names}",
                    })
              }
              isolated={{ name: dropped, names: dropped }}
            />
          </Text>
        )}
        {manages ? (
          <Button
            variant="outline"
            className="w-fit"
            disabled={busy}
            aria-label={t("workspaceMcp.toolRules.saveFor", { name })}
            once={true}
            onClick={save}
          >
            {t("workspaceMcp.toolRules.save")}
          </Button>
        ) : null}
      </div>
    </details>
  );
}
