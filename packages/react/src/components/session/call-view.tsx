import { isRecord, runsCommand } from "@werft-ai/contracts";
import {
  CallBox,
  CommandPart,
  cn,
  KeyValueList,
  OutputPart,
  VisibleText,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { defaultMessages } from "../../messages/index.ts";
import { useOptionalWerft } from "../../provider.tsx";
import { CodeWords } from "./code-words.tsx";

/** What a value says when it stands as text: a string as it is, else its JSON. */
function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Longer than this, or of several lines, a value takes the box and not a row. */
const ROW_MAX = 120;
export const isLong = (text: string): boolean =>
  text.length > ROW_MAX || text.includes("\n");

/** The command a call runs, whatever tool runs it; null for any other call. */
export const commandOf = (input: unknown): string | null =>
  isRecord(input) &&
  typeof input.command === "string" &&
  input.command.trim() !== ""
    ? input.command
    : null;

/** What the agent wrote that its command is for. */
export const descriptionOf = (input: unknown): string | null =>
  isRecord(input) &&
  typeof input.description === "string" &&
  input.description.trim() !== ""
    ? input.description.trim()
    : null;

export interface CallFact {
  readonly id: string;
  readonly label: string;
  readonly value: ReactNode;
}

function Words({
  label,
  text,
  whole,
}: {
  readonly label: string | null;
  readonly text: string;
  readonly whole: boolean;
}) {
  return (
    <div data-slot="call-words" className="min-w-0">
      {label === null ? null : (
        <p className="m-0 mb-1 text-caption text-subtle-foreground" dir="ltr">
          {label}
        </p>
      )}
      <div
        className={cn(
          "whitespace-pre-wrap text-description text-foreground wrap-anywhere",
          !whole && "max-h-60 overflow-y-auto",
        )}
      >
        <VisibleText text={text} />
      </div>
    </div>
  );
}

export interface CallViewProps {
  readonly tool: string;
  readonly input: unknown;
  /** What it answered; undefined while it runs and where nothing is known. */
  readonly result?:
    | { readonly text: string; readonly failed: boolean }
    | undefined;
  /** Its command and words are never folded: somebody is asked to allow them. */
  readonly whole?: boolean;
  /** What the line above says word for word: a value of just that is not said again. */
  readonly said?: readonly string[];
  /** Rows before the input's own. */
  readonly facts?: readonly CallFact[];
  /** Rows between the input's and the tool's name. */
  readonly about?: readonly CallFact[];
  /** Rows after them, such as how long it took. */
  readonly after?: readonly CallFact[];
}

/**
 * One call opened: its command or its words with what came back in one pale
 * box, then every other value it was given in rows. Nothing of the input is
 * left out.
 */
export function CallView({
  tool,
  input,
  result,
  whole = false,
  said = [],
  facts = [],
  about = [],
  after = [],
}: CallViewProps): JSX.Element {
  const messages = useOptionalWerft()?.messages ?? defaultMessages.ko;
  const command = commandOf(input);
  // What a shell command is for, in the agent's words, stands over it; of any
  // other tool it is a value like the rest.
  const lead =
    runsCommand(tool) && command !== null ? descriptionOf(input) : null;
  const values = isRecord(input)
    ? Object.entries(input).flatMap(([name, value]) =>
        (command !== null && name === "command") ||
        (lead !== null && name === "description") ||
        said.includes(valueText(value).trim())
          ? []
          : [{ name, text: valueText(value) }],
      )
    : [{ name: null, text: valueText(input) }];
  const words = values.filter(
    ({ name, text }) => name === null || isLong(text),
  );
  const rows = values.flatMap(({ name, text }) =>
    name === null || isLong(text) ? [] : [{ name, text }],
  );
  const boxed = command !== null || words.length > 0 || result !== undefined;
  return (
    <CodeWords>
      <div data-slot="call-view" className="flex min-w-0 flex-col gap-2">
        {lead !== null && !said.includes(lead) ? (
          <p className="m-0 whitespace-pre-wrap text-control wrap-anywhere">
            <VisibleText text={lead} />
          </p>
        ) : null}
        {boxed ? (
          <CallBox>
            {command === null ? null : (
              <CommandPart text={command} whole={whole} />
            )}
            {words.map(({ name, text }) => (
              <Words key={name} label={name} text={text} whole={whole} />
            ))}
            {result === undefined ? null : (
              <OutputPart text={result.text} failed={result.failed} />
            )}
          </CallBox>
        ) : null}
        <KeyValueList
          variant="grid"
          className="grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-description"
          items={[
            ...facts,
            ...rows.map(({ name, text }) => ({
              id: name,
              label: name,
              value: (
                <span className="wrap-anywhere" dir="auto">
                  <VisibleText text={text} />
                </span>
              ),
            })),
            ...about,
            {
              id: "call-tool",
              label: messages["call.tool"],
              value: (
                <span className="font-mono wrap-anywhere" translate="no">
                  {tool}
                </span>
              ),
            },
            ...after,
          ]}
        />
      </div>
    </CodeWords>
  );
}
