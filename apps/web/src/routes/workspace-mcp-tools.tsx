import type {
  PutWorkspaceMcpToolsRequest,
  WorkspaceMcpServer,
  WorkspaceMcpToolDefault,
} from "@werft-ai/contracts";
import {
  Badge,
  Button,
  Code,
  EmptyState,
  Field,
  FieldLabel,
  FieldLegend,
  FieldSet,
  NativeSelect,
  NativeSelectOption,
  RadioGroup,
  RadioGroupItem,
  SettingsSection,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useId, useState } from "react";
import { IsolatedSentence } from "../components/mcp-tool-changes.tsx";
import { PHONE_LINE, PHONE_ROW } from "../components/stacked-cells.ts";
import { useI18n } from "../i18n/i18n.tsx";

/** Those of a server's tools an account connected now is listed. */
export const usableTools = <
  Tool extends { readonly unavailable?: true | undefined },
>(
  tools: readonly Tool[],
) => tools.filter((tool) => !tool.unavailable);

/** How many tools can be used now, and how many cannot until it is connected. */
export function toolsCountText(
  t: ReturnType<typeof useI18n>["t"],
  tools: readonly { readonly unavailable?: true | undefined }[],
): string {
  const usable = usableTools(tools).length;
  const rest = tools.length - usable;
  return [
    t("workspaceMcp.tools", { count: String(usable) }),
    ...(rest > 0
      ? [t("workspaceMcp.toolsUnavailable", { count: String(rest) })]
      : []),
  ].join(" · ");
}

/** A sentence that ends in the tools it is about; nothing when there is none. */
function ToolsNamed({
  tools,
  one,
  many,
}: {
  readonly tools: readonly string[];
  readonly one:
    | "workspaceMcp.toolRules.dropped"
    | "workspaceMcp.toolRules.allowGoes";
  readonly many:
    | "workspaceMcp.toolRules.droppedMany"
    | "workspaceMcp.toolRules.allowsGo";
}) {
  const { t } = useI18n();
  if (tools.length === 0) return null;
  return (
    <Text as="p" variant="sub" className="wrap-anywhere">
      <IsolatedSentence
        template={
          tools.length === 1
            ? t(one, { name: "{name}" })
            : t(many, { count: tools.length, names: "{names}" })
        }
        isolated={{ name: tools, names: tools }}
      />
    </Text>
  );
}

type Choice = "follow" | "allow" | "block";

/** What a server does with a tool no owner chose for, as a sentence. */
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

interface Rules {
  readonly toolDefault: WorkspaceMcpToolDefault;
  readonly choices: Readonly<Record<string, Choice>>;
}
/** The rules being edited, and the saved ones the edit began from. */
interface Draft extends Rules {
  readonly read: Rules;
}

const wordsOf = (choices: Rules["choices"]) =>
  Object.fromEntries(
    Object.entries(choices).filter(
      (entry): entry is [string, "allow" | "block"] => entry[1] !== "follow",
    ),
  );

/** An edit begun before `tools` were turned on goes on with them on. */
function turnedOnIn(draft: Draft, tools: readonly string[]): Draft {
  const on = Object.fromEntries(
    tools
      .filter((tool) => draft.read.choices[tool] === "follow")
      .map((tool) => [tool, "allow" as const]),
  );
  const kept = Object.fromEntries(
    Object.entries(draft.choices).filter(([, choice]) => choice !== "follow"),
  );
  return {
    ...draft,
    choices: { ...draft.choices, ...on, ...kept },
    read: { ...draft.read, choices: { ...draft.read.choices, ...on } },
  };
}

/** A tool as the table shows it; of one off that no list has now, less is known. */
type ShownTool = Omit<WorkspaceMcpServer["tools"][number], "read_only"> & {
  readonly read_only?: boolean;
  readonly unlisted?: true;
};

/** What the server's tools may do, and an owner's word for each. */
export function WorkspaceMcpTools({
  server,
  busy,
  each = false,
  turnedOn,
  actions,
  outcome,
  onSave,
}: {
  readonly server: WorkspaceMcpServer;
  readonly busy: boolean;
  /** The tools turned on from what changed, since the last save here. */
  readonly turnedOn: readonly string[];
  /** Leaves out what an undecided tool does, chosen elsewhere on the page. */
  readonly each?: boolean;
  /** Beside the section's title: what re-reads the tools. */
  readonly actions: ReactNode;
  /** Under the save button: the page's top may be out of sight from there. */
  readonly outcome: ReactNode;
  /**
   * `reset` runs once the server took it, or refused it over what someone
   * else saved: the form then shows what is saved now.
   */
  readonly onSave: (
    body: PutWorkspaceMcpToolsRequest,
    reset: () => void,
  ) => void;
}) {
  const { t } = useI18n();
  const legendId = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const tools: readonly ShownTool[] = [
    ...server.tools,
    ...(server.unlisted_tools_off ?? []).map(({ name, reason }) => ({
      name,
      description: null,
      choice: null,
      allowed: false,
      off: reason,
      unlisted: true as const,
    })),
  ];
  const now: Rules = {
    toolDefault: server.tool_default,
    choices: Object.fromEntries(
      tools.map((tool) => [tool.name, tool.choice ?? "follow"]),
    ),
  };
  const shown: Draft =
    draft === null ? { ...now, read: now } : turnedOnIn(draft, turnedOn);
  const name = server.name;
  const listed = new Set(tools.map((tool) => tool.name));
  // Saved allows that go with the save, whatever is chosen here.
  const goes = server.tool_allows_dropped ?? [];
  // A tool read away since the draft began: the server refuses a word for it.
  const dropped = Object.entries(shown.choices)
    .filter(
      ([tool, choice]) =>
        choice !== "follow" && !listed.has(tool) && !goes.includes(tool),
    )
    .map(([tool]) => tool);
  const unlistable = server.tools_unlistable ?? null;
  const save = () => {
    onSave(
      {
        tool_default: each ? now.toolDefault : shown.toolDefault,
        tool_choices: Object.fromEntries(
          Object.entries(wordsOf(shown.choices)).filter(([tool]) =>
            listed.has(tool),
          ),
        ),
        expected_tool_default: each ? now.toolDefault : shown.read.toolDefault,
        expected_tool_choices: wordsOf(shown.read.choices),
      },
      () => setDraft(null),
    );
  };

  return (
    <SettingsSection
      title={t(each ? "drive.range.each" : "workspaceMcp.toolRules.title")}
      titleAs="h3"
      description={t("workspaceMcp.toolRules.trust")}
      actions={actions}
    >
      <div className="flex flex-col gap-4">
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
        {each ? null : (
          <>
            <Text as="p" variant="sub">
              {t(TOOL_DEFAULT_LINE[server.tool_default])}
            </Text>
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
          </>
        )}
        {tools.length === 0 ? (
          <EmptyState framed title={t("workspaceMcp.toolRules.empty")} />
        ) : (
          <TableContainer
            label={t("workspaceMcp.toolRules.list", { name })}
            framed
          >
            <Table
              aria-label={t("workspaceMcp.toolRules.list", { name })}
              stackOnPhone
            >
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" ratio={3}>
                    {t("workspaceMcp.column.tools")}
                  </TableHead>
                  <TableHead scope="col" ratio={1}>
                    {t("workspaceMcp.toolRules.column.hint")}
                  </TableHead>
                  <TableHead scope="col" ratio={1}>
                    {t("workspaceMcp.toolRules.column.now")}
                  </TableHead>
                  <TableHead scope="col" ratio={1}>
                    {t("workspaceMcp.toolRules.column.choice")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tools.map((tool) => {
                  const choice = shown.choices[tool.name] ?? "follow";
                  return (
                    <TableRow key={tool.name} className={PHONE_ROW}>
                      <TableCell
                        className={`${PHONE_LINE} whitespace-normal py-2`}
                      >
                        <div className="flex min-w-0 flex-col items-start gap-[var(--werft-row-line-gap)]">
                          <Code className="wrap-anywhere">{tool.name}</Code>
                          {tool.description ? (
                            <Text
                              as="span"
                              variant="meta"
                              className="wrap-anywhere"
                            >
                              {tool.description}
                            </Text>
                          ) : null}
                          {tool.agent_account_only || tool.unlisted ? (
                            <Badge variant="gray">
                              {t(
                                tool.unlisted
                                  ? "workspaceMcp.toolRules.unlisted"
                                  : "workspaceMcp.toolRules.agentAccountOnly",
                              )}
                            </Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t("workspaceMcp.toolRules.column.hint")}
                      >
                        {tool.unlisted
                          ? "—"
                          : t(
                              tool.read_only
                                ? "workspaceMcp.toolRules.hint.read"
                                : "workspaceMcp.toolRules.hint.write",
                            )}
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t("workspaceMcp.toolRules.column.now")}
                      >
                        <StatusText
                          status={
                            tool.allowed && !tool.unavailable ? "done" : "idle"
                          }
                        >
                          {t(
                            tool.unavailable
                              ? "workspaceMcp.toolRules.unavailable"
                              : tool.off
                                ? "mcpToolChanges.off"
                                : tool.allowed
                                  ? "workspaceMcp.toolRules.allowed"
                                  : "workspaceMcp.toolRules.blocked",
                          )}
                        </StatusText>
                      </TableCell>
                      <TableCell
                        keepOnPhone
                        className={PHONE_LINE}
                        data-label={t("workspaceMcp.toolRules.column.choice")}
                      >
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
                                [tool.name]: event.currentTarget
                                  .value as Choice,
                              },
                            })
                          }
                        >
                          {CHOICES.map((value) => (
                            <NativeSelectOption key={value} value={value}>
                              {t(
                                // It does not follow the default until a word
                                // is given for it.
                                value === "follow" && tool.off
                                  ? "mcpToolChanges.off"
                                  : CHOICE_LABEL[value],
                              )}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        <ToolsNamed
          tools={dropped}
          one="workspaceMcp.toolRules.dropped"
          many="workspaceMcp.toolRules.droppedMany"
        />
        <ToolsNamed
          tools={goes}
          one="workspaceMcp.toolRules.allowGoes"
          many="workspaceMcp.toolRules.allowsGo"
        />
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
        {outcome}
      </div>
    </SettingsSection>
  );
}
