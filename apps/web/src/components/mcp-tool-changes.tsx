import type {
  McpToolChanges,
  McpToolOffReason,
  McpToolsUnread,
} from "@werft-ai/contracts";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  RowAction,
  Text,
} from "@werft-ai/ui";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import type { Outcome } from "./outcome.tsx";

/**
 * A sentence with some of its words, the server's own, drawn in `bdi`: a name
 * that reads right to left cannot then reorder what follows it. `template`
 * holds each such word as its `{name}`.
 */
export function IsolatedSentence({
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

/** A tool that is off until someone turns it on, and whether the reader can here. */
export type McpToolOff = {
  readonly name: string;
  readonly reason: McpToolOffReason;
  readonly turnsOn: boolean;
};

const KINDS = [
  ["added", "new", "mcpToolChanges.new.off", "mcpToolChanges.new.on"],
  [
    "now_writes",
    "now_writes",
    "mcpToolChanges.now_writes.off",
    "mcpToolChanges.now_writes.on",
  ],
  [
    "now_reads",
    "now_reads",
    "mcpToolChanges.now_reads.off",
    "mcpToolChanges.now_reads.on",
  ],
] as const;

const UNREAD = [
  ["added", "mcpToolChanges.unread.added"],
  ["now_writes", "mcpToolChanges.unread.now_writes"],
  ["now_reads", "mcpToolChanges.unread.now_reads"],
  ["removed", "mcpToolChanges.unread.removed"],
] as const;

/** "2 new tools", "1 removed tool"; empty when the lists are the same. */
export function mcpToolsUnreadFacts(
  t: Translate,
  unread: McpToolsUnread | undefined,
): string[] {
  if (unread === undefined) return [];
  return UNREAD.filter(([kind]) => unread[kind] > 0).map(([kind, key]) =>
    t(key, { count: String(unread[kind]) }),
  );
}

/** The same on one line; null when there is nothing to say. */
export const mcpToolsUnreadText = (
  t: Translate,
  unread: McpToolsUnread | undefined,
): string | null => mcpToolsUnreadFacts(t, unread).join(" · ") || null;

/** All of it as one number, for a phone's row; null as above. */
export function mcpToolsUnreadSum(
  t: Translate,
  unread: McpToolsUnread | undefined,
) {
  const count = UNREAD.reduce((sum, [kind]) => sum + (unread?.[kind] ?? 0), 0);
  return count === 0
    ? null
    : t("mcpToolChanges.unread.sum", { count: String(count) });
}

const changedCount = (changes: McpToolChanges) =>
  new Set([
    ...changes.added,
    ...changes.now_writes,
    ...changes.now_reads,
    ...changes.removed,
  ]).size;

/**
 * What reading the tools again came to; `first` when there was none before.
 * `held`: there is a list now, this one or the one before.
 */
export function mcpToolsReadOutcome(
  t: Translate,
  name: string,
  changes: McpToolChanges | undefined,
  first: string,
  held = true,
): Outcome {
  if (changes === undefined) return { kind: "notice", text: first };
  if (changes.unfinished)
    return {
      kind: "error",
      text: t(
        held ? "mcpToolChanges.unfinished" : "mcpToolChanges.unfinishedNone",
        { name },
      ),
    };
  const count = changedCount(changes);
  return {
    kind: "notice",
    text:
      count === 0
        ? t("mcpToolChanges.readSame", { name })
        : t("mcpToolChanges.read", { name, count: String(count) }),
  };
}

/**
 * What changed among a server's tools: that it did, before they are read
 * again, then which ones, and those still off for as long as they are.
 */
export function McpToolChangesNotice({
  unread,
  changes,
  off = [],
  busy,
  onRead,
  onTurnOn,
  note,
}: {
  readonly unread: McpToolsUnread | undefined;
  /** From the last reading on this page. */
  readonly changes: McpToolChanges | undefined;
  /** Left out where the page's own list of tools says which are blocked. */
  readonly off?: readonly McpToolOff[];
  readonly busy: boolean;
  /** Left out for someone who cannot read the tools again. */
  readonly onRead?: (() => void) | undefined;
  readonly onTurnOn?: (tools: readonly string[]) => void;
  /** Who else turns on what the reader cannot. */
  readonly note?: ReactNode;
}) {
  const { t } = useI18n();
  const [asked, setAsked] = useState<readonly string[]>([]);
  const unreadText = mcpToolsUnreadText(t, unread);
  const offNow = new Map(off.map((tool) => [tool.name, tool]));
  const turnedOn = asked.filter((name) => !offNow.has(name));
  const removed = changes?.removed ?? [];
  const lines = KINDS.flatMap(([kind, reason, offKey, onKey]) => {
    const held = (turnsOn: boolean) =>
      off
        .filter((tool) => tool.reason === reason && tool.turnsOn === turnsOn)
        .map(({ name }) => name)
        // Gone from this list, though another account's still has it.
        .filter((name) => !removed.includes(name));
    const rest = (changes?.[kind] ?? []).filter((name) => !offNow.has(name));
    return [
      { key: offKey, names: held(true), turnsOn: true },
      { key: offKey, names: held(false), turnsOn: false },
      { key: onKey, names: rest, turnsOn: false },
    ];
  }).filter(({ names }) => names.length > 0);
  const changed = changes === undefined ? 0 : changedCount(changes);
  const shows = lines.length > 0 || removed.length > 0;
  return (
    <>
      {unreadText === null ? null : (
        <Alert variant="blue">
          <AlertTitle>{t("mcpToolChanges.unread")}</AlertTitle>
          <AlertDescription>
            {unreadText}
            {onRead ? ` · ${t("mcpToolChanges.unreadBody")}` : null}
          </AlertDescription>
          {onRead ? (
            <AlertActions>
              <RowAction disabled={busy} onClick={onRead}>
                {t("workspaceMcp.refresh")}
              </RowAction>
            </AlertActions>
          ) : null}
        </Alert>
      )}
      {!shows && turnedOn.length === 0 ? null : (
        <Alert variant="blue">
          {shows ? (
            <AlertTitle>
              {changed > 0
                ? t("mcpToolChanges.title", { count: String(changed) })
                : t("mcpToolChanges.titleOff", { count: String(off.length) })}
            </AlertTitle>
          ) : null}
          <AlertDescription>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {lines.map(({ key, names, turnsOn }) => (
                <ChangedLine
                  key={`${key} ${turnsOn}`}
                  template={t(key, {
                    count: String(names.length),
                    names: "{names}",
                  })}
                  names={names}
                  busy={busy}
                  onTurnOn={
                    onTurnOn && turnsOn
                      ? () => {
                          setAsked(names);
                          onTurnOn(names);
                        }
                      : undefined
                  }
                />
              ))}
              {removed.length > 0 ? (
                <ChangedLine
                  template={t("mcpToolChanges.removed", {
                    count: String(removed.length),
                    names: "{names}",
                  })}
                  names={removed}
                />
              ) : null}
            </ul>
            {note && off.some((tool) => !tool.turnsOn) ? (
              <Text as="p" variant="meta" className="mt-1">
                {note}
              </Text>
            ) : null}
            {turnedOn.length > 0 ? <TurnedOn names={turnedOn} /> : null}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}

function ChangedLine({
  template,
  names,
  busy = false,
  onTurnOn,
}: {
  readonly template: string;
  readonly names: readonly string[];
  readonly busy?: boolean;
  readonly onTurnOn?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 wrap-anywhere">
        <IsolatedSentence template={template} isolated={{ names }} />
      </span>
      {onTurnOn ? (
        <RowAction
          disabled={busy}
          aria-label={t("mcpToolChanges.turnOnFor", {
            names: names.join(", "),
          })}
          onClick={onTurnOn}
        >
          {t("mcpToolChanges.turnOn")}
        </RowAction>
      ) : null}
    </li>
  );
}

/** Takes the keyboard over from the button that went with what it did. */
function TurnedOn({ names }: { readonly names: readonly string[] }) {
  const { t } = useI18n();
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => line.current?.focus(), []);
  return (
    <p
      ref={line}
      tabIndex={-1}
      className="m-0 mt-1 rounded-control wrap-anywhere focus-visible:outline-2 focus-visible:outline-focus-ring"
    >
      <IsolatedSentence
        template={t("mcpToolChanges.turnedOn", { names: "{names}" })}
        isolated={{ names }}
      />
    </p>
  );
}
