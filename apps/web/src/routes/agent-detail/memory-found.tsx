import { Alert, AlertTitle, Button, cn, Text } from "@werft-ai/ui";
import { TriangleAlert } from "lucide-react";
import { useI18n } from "../../i18n/i18n.tsx";
import type { MemoryFile } from "./memory-files-data.ts";
import { lineRuns } from "./memory-text.ts";

// What is shown of the lines of a memory file that look like a secret.

/** Lines with a way to them in the box over a file; the rest are counted. */
const LINES_NAMED = 5;
const ICON = "shrink-0 text-(color:--werft-tone-caution-fg)";

export const withFound = (files: readonly MemoryFile[]) =>
  files.filter((file) => file.secret_lines.length > 0).length;

/** Beside a file's name, or that of a folder that is shut. */
export function FoundMark({ title }: { readonly title: string }) {
  return (
    <span className="inline-flex shrink-0" title={title}>
      <TriangleAlert
        aria-hidden="true"
        className={cn("size-4", ICON)}
        strokeWidth={1.5}
      />
      <span className="sr-only">{title}</span>
    </span>
  );
}

/** At the end of the line or lines, where `goToLine` finds it. */
export function LineMark({ lines }: { readonly lines: readonly number[] }) {
  const { t } = useI18n();
  return (
    <span
      data-lines={lines.join(" ")}
      tabIndex={-1}
      className="float-right ml-3 inline-flex select-none items-center gap-1.5 whitespace-nowrap font-normal font-sans text-(color:--werft-tone-caution-fg) text-caption leading-5 outline-none focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring"
    >
      {t("agent.memory.found.line", { line: lineRuns(lines) })}
      <TriangleAlert
        aria-hidden="true"
        className={cn("size-3.5", ICON)}
        strokeWidth={1.5}
      />
      <span className="sr-only">{t("agent.memory.found.looks")}</span>
    </span>
  );
}

/** Brings the mark of `line` under `among` into sight; false where none is. */
export function goToLine(among: HTMLElement | null, line: number): boolean {
  const mark = among?.querySelector<HTMLElement>(`[data-lines~="${line}"]`);
  if (!mark) return false;
  mark.scrollIntoView({ block: "center" });
  mark.focus({ preventScroll: true });
  return true;
}

export function FoundLines({
  lines,
  whole,
  placed,
  onLine,
}: {
  readonly lines: readonly number[];
  /** A line cannot be deleted on its own: the whole file is. */
  readonly whole: boolean;
  /** Its text may be edited: it is in a folder. */
  readonly placed: boolean;
  readonly onLine: (line: number) => void;
}) {
  const { t } = useI18n();
  return (
    <Alert variant="amber">
      <AlertTitle>
        {t("agent.memory.found.title", { count: lines.length })}
      </AlertTitle>
      <div className="flex flex-wrap items-center gap-x-4">
        {lines.slice(0, LINES_NAMED).map((line) => (
          <Button
            key={line}
            type="button"
            variant="link"
            size="sm"
            className="px-0"
            onClick={() => onLine(line)}
          >
            {t("agent.memory.found.line", { line: String(line) })}
          </Button>
        ))}
        {lines.length > LINES_NAMED ? (
          <Text as="span" variant="sub">
            {t("agent.memory.found.more", {
              count: lines.length - LINES_NAMED,
            })}
          </Text>
        ) : null}
      </div>
      <Text>
        {t(whole ? "agent.memory.found.realWhole" : "agent.memory.found.real")}
      </Text>
      <Text>
        {t(
          placed
            ? "agent.memory.found.example"
            : "agent.memory.found.exampleUnplaced",
        )}
      </Text>
    </Alert>
  );
}
