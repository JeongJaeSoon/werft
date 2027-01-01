import {
  type ClipboardEvent,
  type ComponentProps,
  type CSSProperties,
  createContext,
  type JSX,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "../foundations/cn.ts";
import { TOUCH_CLASS } from "../foundations/touch.ts";
import { codeRuns, LANGUAGE_NAMES, languageOf } from "./code-language.ts";
import { commandLines, type Run } from "./command-lines.ts";
import { CopyButton } from "./copy-button.tsx";
import {
  linesTaken,
  type OutputCut,
  type OutputInk,
  type OutputLine,
  type OutputRun,
  readOutput,
} from "./output-lines.ts";
import { VisibleText } from "./visible-text.tsx";

/*
 * Commands, what they print and code, drawn by one part wherever they stand:
 * a request, an opened tool call, the inbox, an answer. What is copied, with
 * the button or by selecting, is the text as it was written.
 */

/** The parts' own words, in the screen's language. */
export interface CodeLabels {
  readonly command: string;
  readonly code: string;
  readonly copyCommand: string;
  readonly copyOutput: string;
  readonly copyCode: string;
  readonly copied: string;
  /** "모두 보기 · 76줄". */
  readonly showAll: (lines: number) => string;
  /** The same over what is folded at its start: "앞의 76줄까지 모두 보기". */
  readonly showAllBefore: (lines: number) => string;
  readonly showLess: string;
  readonly noOutput: string;
  readonly exitCode: (code: number) => string;
  readonly failed: string;
  /** Where the record itself was cut: "여기서 3,000자가 기록에서 빠졌습니다". */
  readonly cut: (characters: number) => string;
  /** The same when it says how long the whole was. */
  readonly cutOf: (characters: number, total: number) => string;
}

const CodeLabelsContext = createContext<CodeLabels | null>(null);
export const CodeLabelsProvider = CodeLabelsContext.Provider;

function useCodeLabels(): CodeLabels {
  const labels = useContext(CodeLabelsContext);
  if (!labels) throw new Error("code parts need a CodeLabelsProvider");
  return labels;
}

/** What takes more lines than this is folded to about fifteen. */
const FOLD_PAST = 18;

const INK: Readonly<Record<OutputInk, string>> = {
  name: "text-code-name",
  option: "text-code-option",
  string: "text-code-string",
  quiet: "text-code-quiet",
  number: "select-none text-code-quiet",
  failure: "text-destructive",
  warning: "text-(--werft-tone-attention-fg)",
  bold: "",
};
const TEXT =
  "m-0 font-mono text-description text-foreground leading-5 [font-variant-ligatures:none] [tab-size:4] whitespace-pre-wrap wrap-anywhere";
/** Room for the copy button over the first line. */
const COPY_ROOM = "pr-7";

function Runs({
  runs,
  strong = false,
}: {
  readonly runs: readonly (Run | OutputRun)[];
  /** A command's name is heavier; a key in JSON is not. */
  readonly strong?: boolean;
}): JSX.Element {
  return (
    <>
      {runs.map((run, index) => {
        const bold = "bold" in run && run.bold;
        // biome-ignore lint/suspicious/noArrayIndexKey: runs of one fixed text.
        const words = <VisibleText key={index} text={run.text} />;
        if (run.ink === undefined && !bold) return words;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: runs of one fixed text.
            key={index}
            className={cn(
              run.ink && INK[run.ink],
              (bold || (strong && run.ink === "name")) && "font-semibold",
            )}
          >
            {words}
          </span>
        );
      })}
    </>
  );
}

/** A selection is copied as it was written, not as it was broken for the screen. */
function copyAsWritten(event: ClipboardEvent<HTMLElement>): void {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!event.currentTarget.contains(range.commonAncestorContainer)) return;
  event.clipboardData.setData(
    "text/plain",
    (range.cloneContents().textContent ?? "").replace(/\n$/, ""),
  );
  event.preventDefault();
}

function CopyText({
  text,
  label,
  className,
}: {
  readonly text: string;
  readonly label: string;
  readonly className?: string;
}): JSX.Element {
  return (
    <CopyButton
      value={text}
      aria-label={label}
      title={label}
      copiedMessage={useCodeLabels().copied}
      variant="ghost"
      size="icon-sm"
      className={cn(
        // Seen while the pointer is over the part, and always where there is none.
        "data-copied:text-(--werft-tone-success-fg) [@media(hover:hover)]:not-focus-visible:not-data-copied:opacity-0 [@media(hover:hover)]:group-hover/code:opacity-100",
        className,
      )}
    />
  );
}

function CommandText({
  text,
  className,
  style,
}: {
  readonly text: string;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
}): JSX.Element {
  const lines = useMemo(() => commandLines(text), [text]);
  return (
    <code
      data-slot="command-text"
      translate="no"
      className={cn(TEXT, "block", className)}
      style={style}
      onCopy={copyAsWritten}
    >
      {lines.map((line, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: lines of one fixed text.
          key={index}
          className={cn(
            // What wraps hangs under the line it belongs to.
            "block pl-[calc(1rem*(1+var(--werft-code-depth,0)))] -indent-4",
            line.next && "mt-2",
          )}
          style={
            line.depth > 0
              ? ({ "--werft-code-depth": line.depth } as CSSProperties)
              : undefined
          }
        >
          <Runs runs={line.runs} strong />
        </span>
      ))}
    </code>
  );
}

const PART = "group/code relative min-w-0";
const FOLD_CLASS = "max-h-75 overflow-hidden";

function Unfold({
  open,
  onToggle,
  children,
  className,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: string;
  readonly className?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      data-slot="code-unfold"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        TOUCH_CLASS,
        "block rounded-control font-medium text-description text-link underline-offset-3 hover:underline",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Whether a long part is open; folded again from far below, its start comes back into sight. */
function useFold() {
  const part = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen(!open);
    const node = part.current;
    if (open && node && node.getBoundingClientRect().top < 0)
      node.scrollIntoView({ block: "start" });
  };
  return { part, open, toggle };
}

const lineCount = (text: string) => text.replace(/\n+$/, "").split("\n").length;

export type CommandPartProps = {
  readonly text: string;
  /** Never folded: what somebody is asked to allow is there in full. */
  readonly whole?: boolean | undefined;
  readonly className?: string | undefined;
};

/** A command, in colour and in lines, with a button that copies it. */
export function CommandPart({
  text,
  whole = false,
  className,
}: CommandPartProps): JSX.Element {
  const labels = useCodeLabels();
  const { part, open, toggle } = useFold();
  const long = !whole && linesTaken(text) > FOLD_PAST;
  return (
    <div ref={part} data-slot="command-part" className={cn(PART, className)}>
      <span className="sr-only">{labels.command}</span>
      <CommandText
        text={text}
        className={cn(
          COPY_ROOM,
          long &&
            !open &&
            `${FOLD_CLASS} [mask-image:linear-gradient(#000_calc(100%-2.75rem),transparent)]`,
        )}
      />
      {long ? (
        <Unfold open={open} onToggle={toggle} className="mt-2">
          {open ? labels.showLess : labels.showAll(lineCount(text))}
        </Unfold>
      ) : null}
      <CopyText
        text={text}
        label={labels.copyCommand}
        className="absolute -top-1 -right-1"
      />
    </div>
  );
}

const DIFF: Readonly<
  Record<NonNullable<Extract<OutputLine, { kind: "text" }>["diff"]>, string>
> = {
  file: "font-semibold not-first:mt-3",
  meta: "text-code-quiet",
  place: "text-code-option",
  added: "-mx-3 bg-code-added px-3",
  removed: "-mx-3 bg-code-removed px-3",
};

function CutLine({ line }: { readonly line: OutputCut }): JSX.Element {
  const labels = useCodeLabels();
  return (
    <span className="my-2 block select-none whitespace-normal border-code-line border-y border-dashed py-1 text-center font-sans text-caption text-muted-foreground">
      {line.total === null
        ? labels.cut(line.characters)
        : labels.cutOf(line.characters, line.total)}
    </span>
  );
}

function OutputText({
  lines,
  columns,
  className,
}: {
  readonly lines: readonly OutputLine[];
  readonly columns: boolean;
  readonly className?: string | undefined;
}): JSX.Element {
  return (
    <pre
      data-slot="output-text"
      translate="no"
      className={cn(
        TEXT,
        columns
          ? "overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-pre"
          : COPY_ROOM,
        className,
      )}
      // It slides sideways, so the keyboard must be able to stand on it.
      tabIndex={columns ? 0 : undefined}
      onCopy={copyAsWritten}
    >
      {lines.map((line, index) =>
        line.kind === "cut" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines of one fixed text.
          <CutLine key={index} line={line} />
        ) : (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: lines of one fixed text.
            key={index}
            data-diff={line.diff}
            className={cn("block min-h-5", line.diff && DIFF[line.diff])}
          >
            <Runs runs={line.runs} />
            {"\n"}
          </span>
        ),
      )}
    </pre>
  );
}

export type OutputPartProps = {
  readonly text: string;
  readonly failed?: boolean | undefined;
  readonly className?: string | undefined;
};

/**
 * What a call answered. A long one is folded at its start: how it went is
 * said at its end.
 */
export function OutputPart({
  text,
  failed = false,
  className,
}: OutputPartProps): JSX.Element {
  const labels = useCodeLabels();
  const { part, open, toggle } = useFold();
  const { exitCode, lines, columns, shown } = useMemo(
    () => readOutput(text),
    [text],
  );
  const bad = failed || (exitCode ?? 0) !== 0;
  const long = linesTaken(shown) > FOLD_PAST;
  // Folded, the place it was cut is out of sight.
  const cut = lines.find((line) => line.kind === "cut");
  return (
    <div ref={part} data-slot="output-part" className={cn(PART, className)}>
      {bad ? (
        <p
          className={cn(
            "m-0 font-semibold text-description text-destructive",
            lines.length > 0 && "mb-2",
          )}
        >
          {exitCode === null ? labels.failed : labels.exitCode(exitCode)}
        </p>
      ) : null}
      {lines.length === 0 ? (
        bad ? null : (
          <p className="m-0 text-description text-subtle-foreground">
            {labels.noOutput}
          </p>
        )
      ) : (
        <>
          {long ? (
            <Unfold open={open} onToggle={toggle} className="mb-2">
              {open ? labels.showLess : labels.showAllBefore(lineCount(shown))}
            </Unfold>
          ) : null}
          {long && !open && cut ? <CutLine line={cut} /> : null}
          <OutputText
            lines={lines}
            columns={columns}
            className={
              long && !open
                ? `${FOLD_CLASS} flex flex-col justify-end [&>*]:flex-none [mask-image:linear-gradient(transparent,#000_2.75rem)]`
                : undefined
            }
          />
          <CopyText
            text={text}
            label={labels.copyOutput}
            className="absolute -top-1 -right-1"
          />
        </>
      )}
    </div>
  );
}

const BOX = "min-w-0 overflow-hidden rounded-[0.625rem] bg-code-box";

/** One pale box around a command and what it printed, a line between them. */
export function CallBox({
  className,
  ...props
}: ComponentProps<"div">): JSX.Element {
  return (
    <div
      data-slot="call-box"
      className={cn(
        BOX,
        "[&>*+*]:border-code-line [&>*+*]:border-t [&>*]:px-3 [&>*]:py-3",
        "[&>*>[data-slot=copy-button]]:top-2 [&>*>[data-slot=copy-button]]:right-1.5",
        className,
      )}
      {...props}
    />
  );
}

export type CodeBoxProps = {
  readonly text: string;
  /** The language written on the block, as written. */
  readonly language?: string | null | undefined;
  readonly className?: string | undefined;
};

// A drawing or a table in columns falls apart where its lines are folded.
const KEEPS_LINES = /[\u2500-\u259f]|\S {3}|\t/;

/** A block of code in an answer: its language, its colours, a button to copy it. */
export function CodeBox({
  text,
  language: written,
  className,
}: CodeBoxProps): JSX.Element {
  const labels = useCodeLabels();
  const language = useMemo(() => languageOf(text, written), [text, written]);
  const output = useMemo(
    () => (language === "diff" ? readOutput(text) : null),
    [text, language],
  );
  const runs = useMemo(
    () =>
      language === null || language === "bash" || language === "diff"
        ? [{ text }]
        : codeRuns(text, language),
    [text, language],
  );
  const prose = language === null && !KEEPS_LINES.test(text);
  const name: ReactNode =
    language === null
      ? written?.trim() || labels.code
      : LANGUAGE_NAMES[language];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset groups form controls.
    <div
      role="group"
      data-slot="code-box"
      data-language={language ?? undefined}
      aria-label={typeof name === "string" ? name : labels.code}
      className={cn(BOX, "group/code", className)}
    >
      <div className="flex min-h-8 items-center justify-between border-code-line border-b pr-1 pl-3 text-caption text-muted-foreground max-lg:min-h-11">
        <span className="min-w-0 truncate">{name}</span>
        <CopyText text={text} label={labels.copyCode} />
      </div>
      {language === "bash" ? (
        <CommandText text={text} className="px-3 pt-2.5 pb-3" />
      ) : output && output.lines.length > 0 ? (
        <OutputText
          lines={output.lines}
          columns={false}
          className="px-3 pt-2.5 pb-3"
        />
      ) : (
        <pre
          translate="no"
          className={cn(
            TEXT,
            "px-3 pt-2.5 pb-3",
            !prose && "overflow-x-auto whitespace-pre [overflow-wrap:normal]",
          )}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region.
          tabIndex={prose ? undefined : 0}
        >
          <code className="font-mono">
            <Runs runs={runs} />
          </code>
        </pre>
      )}
    </div>
  );
}
