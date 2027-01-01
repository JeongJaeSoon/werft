import type { SaveAgentResponse } from "@werft-ai/contracts";
import {
  Alert,
  AlertDescription,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Textarea,
} from "@werft-ai/ui";
import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
  REQUEST_BODY_MAX_BYTES,
} from "../auth/limits.ts";
import { type Translate, useI18n } from "../i18n/i18n.tsx";

const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(text).length;

/**
 * How large an agent's instructions may be in a save whose whole body is
 * `body`. The server takes the instructions' own size only from a workspace
 * owner's console (`ownSize`); anyone else's body fits REQUEST_BODY_MAX_BYTES,
 * so the instructions get what the rest of it leaves.
 */
export function instructionsLimit(
  ownSize: boolean,
  text: string,
  body: unknown,
): number {
  return ownSize
    ? REPOSITORY_INSTRUCTIONS_MAX_BYTES
    : REQUEST_BODY_MAX_BYTES - (bytesOf(JSON.stringify(body)) - bytesOf(text));
}

export const instructionsTooBig = (text: string, max: number) =>
  bytesOf(text) > max;

/** The instructions (`agents_md`) as Markdown, with their size and limit. */
export function AgentInstructionsField({
  label,
  hint,
  rows,
  value,
  max,
  autoFocus,
  onChange,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly rows: number;
  readonly value: string;
  readonly max: number;
  /** For a field that takes the place of the button that opened it. */
  readonly autoFocus?: boolean;
  readonly onChange: (text: string) => void;
}) {
  const { t, locale } = useI18n();
  const number = (count: number) => count.toLocaleString(locale);
  const bytes = bytesOf(value);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Textarea
        rows={rows}
        autoFocus={autoFocus}
        className="font-mono"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldDescription>
        {t("agent.instructions.size", {
          bytes: number(bytes),
          max: number(max),
        })}
      </FieldDescription>
      {value.length > REPOSITORY_INSTRUCTIONS_WARN_LENGTH ? (
        <FieldDescription>
          {t("agent.instructions.long", {
            warn: number(REPOSITORY_INSTRUCTIONS_WARN_LENGTH),
          })}
        </FieldDescription>
      ) : null}
      <FieldError>
        {bytes > max
          ? t("agent.instructions.tooBig", {
              max: number(max),
              over: number(bytes - max),
            })
          : null}
      </FieldError>
    </Field>
  );
}

/** What a save stored but warns about in the instructions it sent. */
export function instructionWarnings(
  t: Translate,
  locale: string,
  saved: Pick<SaveAgentResponse, "warnings" | "agents_md_secret_lines">,
): readonly string[] {
  const warnings = saved.warnings ?? [];
  return [
    ...(warnings.includes("agents_md_long")
      ? [
          t("agent.instructions.long", {
            warn: REPOSITORY_INSTRUCTIONS_WARN_LENGTH.toLocaleString(locale),
          }),
        ]
      : []),
    ...(warnings.includes("agents_md_past_conversation_turn")
      ? [t("agent.instructions.pastConversation")]
      : []),
    ...(saved.agents_md_secret_lines
      ? [
          t("agent.instructions.secret", {
            lines: saved.agents_md_secret_lines.join(", "),
          }),
        ]
      : []),
  ];
}

export function InstructionWarnings({
  lines,
}: {
  readonly lines: readonly string[];
}) {
  return lines.map((line) => (
    <Alert key={line} variant="amber">
      <AlertDescription className="wrap-anywhere">{line}</AlertDescription>
    </Alert>
  ));
}
