import type { AuditEvent, ListAuditActorsResponse } from "@werft-ai/contracts";
import { RECEIPT_OPERATION_LABELS } from "@werft-ai/react/components";
import {
  Code,
  cn,
  DetailLayout,
  DetailPanel,
  DetailPanelRoot,
  formatTableDateTime,
  KeyValueList,
  PhoneMenuTile,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableFacts,
  TableHead,
  TableHeader,
  TableRow,
  TableTime,
  Text,
} from "@werft-ai/ui";
import { Bot, ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { MemberPhoto } from "../components/agent-avatar.tsx";
import { PanelTitle } from "../components/panel-title.tsx";
import { useOpened } from "../components/window-steps.tsx";
import {
  isMessageKey,
  knownCodeLabel,
  type Locale,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { CATEGORY } from "./audit-view.tsx";

type Names = ReadonlyMap<string, string>;
type People = ReadonlyMap<string, ListAuditActorsResponse["items"][number]>;

const OUTCOME_DOT: Record<string, StatusDotStatus> = {
  allow: "done",
  succeeded: "done",
  deny: "failed",
  failed: "failed",
  require_approval: "wait",
  accepted: "wait",
  redact: "idle",
};

const OUTCOME_LABEL: Readonly<Record<string, MessageKey>> = {
  allow: "auditLog.outcome.allow",
  succeeded: "auditLog.outcome.succeeded",
  deny: "auditLog.outcome.deny",
  failed: "auditLog.outcome.failed",
  require_approval: "auditLog.outcome.require_approval",
  accepted: "auditLog.outcome.accepted",
  redact: "auditLog.outcome.redact",
};

/** The kinds whose targets have names, so one without says it is not shown. */
const NAMED_KINDS: ReadonlySet<string> = new Set([
  "workspace",
  "user",
  "session",
  "agent",
  "routine",
  "team",
  "mcp_server",
  "extension_bundle",
]);

/** What became of a revoked MCP token; one not here was left unrevoked. */
const TOKEN_ENDED: Readonly<Record<string, [StatusDotStatus, MessageKey]>> = {
  revoked: ["done", "auditLog.token.revoked"],
  same_account: ["idle", "auditLog.token.notTold"],
};

/** An outcome with its dot; one this build has no words for reads as sent. */
function OutcomeText({ row }: { readonly row: AuditEvent }) {
  const { t } = useI18n();
  const { outcome, token_revocation: token } = row;
  if (token) {
    const [status, label] = Object.hasOwn(TOKEN_ENDED, token.outcome)
      ? (TOKEN_ENDED[token.outcome] as [StatusDotStatus, MessageKey])
      : (["failed", "auditLog.token.failed"] as const);
    return <StatusText status={status}>{t(label)}</StatusText>;
  }
  const known = Object.hasOwn(OUTCOME_LABEL, outcome);
  return (
    <StatusText
      status={known ? (OUTCOME_DOT[outcome] as StatusDotStatus) : "idle"}
    >
      {known ? t(OUTCOME_LABEL[outcome] as MessageKey) : outcome}
    </StatusText>
  );
}

const short = (id: string) => id.slice(0, 8);
const keyOf = (row: AuditEvent) => `${row.kind}:${row.id}`;

function actorLabel(
  t: Translate,
  row: AuditEvent,
  people: People,
  agents: Names,
): string {
  const { actor } = row;
  const agent = actor.agent_id
    ? (agents.get(actor.agent_id) ??
      t("auditLog.actor.agent", { id: short(actor.agent_id) }))
    : actor.agent_hidden
      ? t("auditLog.actor.agentHidden")
      : null;
  // A routine's work reads as the routine's whoever the row's actor is: the
  // row names a routine only for the turn the routine's run asked for.
  if (row.routine) {
    const { id, name } = row.routine;
    // Without its id it is a routine of an agent this reader is not told of.
    const routine =
      name ??
      (id === null
        ? t("auditLog.target.routine")
        : t("auditLog.actor.routine", { id: short(id) }));
    return agent === null ? routine : `${routine}, ${agent}`;
  }
  if (actor.user_id)
    return people.get(actor.user_id)?.display_name ?? actor.user_id;
  if (actor.principal_kind === "api_key" && actor.principal_id) {
    return t("auditLog.actor.apiKey", { id: short(actor.principal_id) });
  }
  if (agent !== null) return agent;
  if (row.automatic) return "Werft";
  return t(row.operator ? "auditLog.actor.operator" : "auditLog.actor.unknown");
}

/** Who did it, a person with their photo. */
function Actor({
  row,
  people,
  agents,
}: {
  readonly row: AuditEvent;
  readonly people: People;
  readonly agents: Names;
}) {
  const { t } = useI18n();
  const person = row.routine ? undefined : people.get(row.actor.user_id ?? "");
  return (
    <span className="flex min-w-0 items-center gap-2">
      {person ? (
        <MemberPhoto name={person.display_name} photo={person.photo_url} />
      ) : null}
      <span className="min-w-0 truncate">
        {actorLabel(t, row, people, agents)}
      </span>
    </span>
  );
}

/** At the front of a phone's row: a photo, or a mark for what is no person. */
function ActorFace({
  row,
  people,
}: {
  readonly row: AuditEvent;
  readonly people: People;
}) {
  const person = row.routine ? undefined : people.get(row.actor.user_id ?? "");
  return person ? (
    <MemberPhoto name={person.display_name} photo={person.photo_url} />
  ) : (
    <PhoneMenuTile icon={<Bot aria-hidden="true" />} />
  );
}

const CONNECTION_ACTION = {
  agent: {
    on: "auditLog.action.connectAgent",
    off: "auditLog.action.disconnectAgent",
  },
  user: {
    on: "auditLog.action.connectOwn",
    off: "auditLog.action.disconnectOwn",
  },
} as const;

/** What was asked, in words; an action this build has none for reads as sent. */
function actionLabel(t: Translate, locale: Locale, row: AuditEvent): string {
  const { action } = row;
  // The same two operations also add and remove an allowed address.
  if (row.egress_block) {
    return t(
      action === "remove_egress_destination"
        ? "auditLog.action.removeBlock"
        : "auditLog.action.addBlock",
    );
  }
  // The same two operations connect the workspace's server, which they name.
  const layer = row.connection_layer;
  if (layer === "agent" || layer === "user") {
    return t(
      CONNECTION_ACTION[layer][
        action === "connect_workspace_mcp_server" ? "on" : "off"
      ],
    );
  }
  if (row.kind === "receipt") {
    const labels: Readonly<Record<string, string>> =
      RECEIPT_OPERATION_LABELS[locale];
    return Object.hasOwn(labels, action) ? (labels[action] as string) : action;
  }
  // The same action also reads a chat.
  if (action === "session.audit_read" && row.target.kind === "conversation")
    return t("auditLog.action.conversationRead");
  const key = `permission.${action}`;
  return isMessageKey(key) ? t(key) : action;
}

/** Whose word Werft acted on by itself. */
const causeName = (t: Translate, cause: NonNullable<AuditEvent["cause"]>) =>
  cause.kind === "slack"
    ? "Slack"
    : (cause.name ?? t("auditLog.cause.signInService"));

/** What a receipt says became of the account there. */
const CAUSES: Readonly<Record<string, MessageKey>> = {
  block_member: "auditLog.cause.off",
  disable_member: "auditLog.cause.off",
  note_slack_deactivation: "auditLog.cause.off",
  enable_member: "auditLog.cause.on",
  unblock_member: "auditLog.cause.on",
};

function causeLabel(t: Translate, { action, cause }: AuditEvent) {
  if (!cause) return null;
  const from = causeName(t, cause);
  return Object.hasOwn(CAUSES, action)
    ? t(CAUSES[action] as MessageKey, { from })
    : from;
}

/** What a line of the list says under the action. */
const notesOf = (t: Translate, row: AuditEvent): string[] => [
  ...(row.mcp ? [row.mcp.server] : []),
  ...(row.cause ? [causeName(t, row.cause)] : []),
  ...(row.recheck_of ? [t("auditLog.recheck")] : []),
];

/**
 * The target's name. One without says the same whether it was deleted, was
 * never there or is not this reader's to see.
 */
function targetLabel(t: Translate, row: AuditEvent): string {
  const { kind, id, name } = row.target;
  // Without its id the key is not this reader's to see, named or not.
  if (row.key_revocation && id !== null)
    return row.key_revocation.name ?? t("apiKeys.unnamed");
  if (row.renamed) return `${row.renamed.before} → ${row.renamed.after}`;
  if (name) return name;
  // A skill has no row of its own: its id is its name.
  if (kind === "skill" && id) return id;
  const label = knownCodeLabel(t, "auditLog.target", kind);
  return id && NAMED_KINDS.has(kind)
    ? t("auditLog.targetUnnamed", { kind: label })
    : label;
}

/** Whether a row belongs to the same request as the row above it. */
export function continuesRequest(
  rows: readonly AuditEvent[],
  index: number,
): boolean {
  const id = rows[index]?.request_id;
  return index > 0 && id != null && rows[index - 1]?.request_id === id;
}

/** An allowed look at something, which changed nothing. */
const isLook = (row: AuditEvent) =>
  row.kind === "decision" &&
  row.outcome === "allow" &&
  /[._](read|list|view)$/.test(row.action);

interface Run {
  readonly rows: readonly AuditEvent[];
  /** Every row says the same but its time. */
  readonly same: boolean;
}

/**
 * The actor by kind and ids: a name may be another's too. Null where the row
 * does not tell one actor from the next.
 */
function actorKey({ actor, routine, automatic }: AuditEvent): string | null {
  const told = routine
    ? routine.id !== null
    : automatic || actor.principal_id || actor.user_id || actor.agent_id;
  return told ? JSON.stringify([actor, routine?.id, automatic]) : null;
}

/** All a row holds but when it was and its own ids; null without a target. */
function sayingOf(row: AuditEvent): string | null {
  const { id: _, at: _at, request_id: _request, counted: _n, ...said } = row;
  return row.target.id === null ? null : JSON.stringify(said);
}

/** A refusal, a failure, and a row with a reason someone gave. */
const standsAlone = (row: AuditEvent) =>
  row.outcome === "deny" ||
  row.outcome === "failed" ||
  Boolean(row.justification_category || row.justification);

/** Rows next to each other that say the same, or are one actor's looks. */
function runsOf(rows: readonly AuditEvent[]): Run[] {
  const runs: { rows: AuditEvent[]; same: boolean }[] = [];
  for (const row of rows) {
    const run = runs.at(-1);
    const first = run?.rows[0];
    const actor = actorKey(row);
    if (
      run &&
      first &&
      actor !== null &&
      actor === actorKey(first) &&
      !standsAlone(first) &&
      !standsAlone(row)
    ) {
      const saying = sayingOf(row);
      const same = saying !== null && saying === sayingOf(first);
      if ((same && run.same) || (run.rows.every(isLook) && isLook(row))) {
        run.rows.push(row);
        run.same &&= same;
        continue;
      }
    }
    runs.push({ rows: [row], same: true });
  }
  return runs;
}

/** From the first to the last of the rows, newest first as they are listed. */
function spanOf(
  rows: readonly AuditEvent[],
  timeOf: (at: string) => string,
): string {
  const last = rows
    .map((row) => row.counted?.last_at ?? row.at)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
  const from = timeOf((rows.at(-1) as AuditEvent).at);
  const to = timeOf(last);
  if (from === to) return to;
  // The clock ends every locale's time; a day both share is said once.
  const clock = to.lastIndexOf(" ");
  return from.startsWith(to.slice(0, clock + 1))
    ? `${from}–${to.slice(clock + 1)}`
    : `${from} – ${to}`;
}

/** The rows, and in their place everything the picked one holds. */
export function AuditTable({
  rows,
  people,
  agents,
  foot,
}: {
  readonly rows: readonly AuditEvent[];
  readonly people: People;
  readonly agents: Names;
  /** Ends the list, not the panel beside it. */
  readonly foot?: ReactNode;
}) {
  const { t } = useI18n();
  const opened = useOpened("event", "open");
  // Closing, the panel still holds a row.
  const found = rows.findIndex((row) => keyOf(row) === opened.id);
  const at = Math.max(0, found);
  const row = rows[at];
  if (row === undefined) return null;
  return (
    <DetailPanelRoot
      page
      open={opened.open && found >= 0}
      onOpenChange={opened.setOpen}
    >
      <DetailLayout>
        <div className="flex min-w-0 flex-col gap-4">
          <Rows
            rows={rows}
            people={people}
            agents={agents}
            onPick={(next) => opened.show(keyOf(next))}
          />
          {foot}
        </div>
        <DetailPanel
          label={t("auditLog.detail")}
          closeLabel={t("common.close")}
        >
          <Detail
            row={row}
            actor={<Actor row={row} people={people} agents={agents} />}
            sameRequest={continuesRequest(rows, at)}
          />
        </DetailPanel>
      </DetailLayout>
    </DetailPanelRoot>
  );
}

function Rows({
  rows,
  people,
  agents,
  onPick,
}: {
  readonly rows: readonly AuditEvent[];
  readonly people: People;
  readonly agents: Names;
  readonly onPick: (row: AuditEvent) => void;
}) {
  const { t, locale } = useI18n();
  const now = Date.now();
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set());
  const runs = runsOf(rows);
  const timeOf = (at: string) => formatTableDateTime(at, locale, { now });
  const line = (
    row: AuditEvent,
    said: {
      at: string;
      action: string;
      target: string | null;
      /** Whether the run this line stands for is open; none for one row. */
      open?: boolean;
      /** A row of an open run. */
      inside?: boolean;
      onPress: () => void;
    },
  ) => {
    const { at, action, target, open, inside = false, onPress } = said;
    const actor = <Actor row={row} people={people} agents={agents} />;
    const notes = notesOf(t, row);
    const run = open !== undefined;
    const Icon = open ? ChevronDown : ChevronRight;
    return (
      <TableRow
        key={run ? `run:${keyOf(row)}` : keyOf(row)}
        className="cursor-pointer"
        onClick={(event) => {
          onPress();
          // The sheet hands the keyboard back to what held it.
          event.currentTarget.querySelector("button")?.focus();
        }}
      >
        <TableCell
          lead={<ActorFace row={row} people={people} />}
          leadOnPhone
          className={cn(inside && "as-rows:pl-4")}
          summary={
            <TableFacts
              oneLine={false}
              facts={[
                <time key="at" dateTime={row.at}>
                  {at}
                </time>,
                actorLabel(t, row, people, agents),
                ...notes,
                ...(target === null ? [] : [target]),
              ]}
            />
          }
        >
          <button
            type="button"
            aria-expanded={open}
            aria-label={[at, action, ...notes].join(", ")}
            className={cn(
              "inline-flex max-w-full cursor-pointer items-center gap-1 text-left",
              inside && "pl-4 as-rows:pl-0",
            )}
          >
            <time
              dateTime={row.at}
              // The table keeps a folded line's times whole: two days stand on
              // two lines.
              data-gives={run ? "" : undefined}
              className={cn("as-rows:hidden", run ? "min-w-max" : "truncate")}
            >
              {run
                ? at.split(/(?<=– )/).map((part) => (
                    <span key={part} className="block">
                      {part}
                    </span>
                  ))
                : at}
            </time>
            <span
              data-slot="phone-title"
              className="hidden whitespace-normal font-medium [overflow-wrap:anywhere] as-rows:inline"
            >
              {action}
            </span>
            {run ? (
              <Icon
                aria-hidden="true"
                className="size-4 flex-none text-subtle-foreground"
              />
            ) : null}
          </button>
        </TableCell>
        <TableCell>{actor}</TableCell>
        <TableCell
          className={notes.length > 0 ? "py-2 whitespace-normal" : undefined}
        >
          {action}
          {notes.map((note) => (
            <Text key={note} as="span" variant="meta" className="block">
              {note}
            </Text>
          ))}
        </TableCell>
        <TableCell>{target ?? "—"}</TableCell>
        <TableCell keepOnPhone>
          <OutcomeText row={row} />
        </TableCell>
      </TableRow>
    );
  };
  const one = (row: AuditEvent, inside: boolean) =>
    line(row, {
      at: timeOf(row.at),
      action: actionLabel(t, locale, row),
      target: targetLabel(t, row),
      inside,
      onPress: () => onPick(row),
    });
  return (
    <TableContainer label={t("menu.auditLog")}>
      <Table aria-label={t("menu.auditLog")} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.4}>
              {t("auditLog.column.at")}
            </TableHead>
            <TableHead scope="col" ratio={1.2}>
              {t("auditLog.column.actor")}
            </TableHead>
            <TableHead scope="col" ratio={2.2}>
              {t("auditLog.column.action")}
            </TableHead>
            <TableHead scope="col" ratio={2}>
              {t("auditLog.column.target")}
            </TableHead>
            <TableHead scope="col" ratio={1}>
              {t("auditLog.column.outcome")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map(({ rows: held, same }) => {
            const first = held[0] as AuditEvent;
            if (held.length === 1) return one(first, false);
            const key = keyOf(first);
            const open = openRuns.has(key);
            // A counted row stands for that many reads.
            const count = new Intl.NumberFormat(locale).format(
              held.reduce((sum, row) => sum + (row.counted?.count ?? 1), 0),
            );
            return (
              <Fragment key={key}>
                {line(first, {
                  at: spanOf(held, timeOf),
                  action: same
                    ? `${actionLabel(t, locale, first)} · ${t("auditLog.times", { count })}`
                    : t("auditLog.looks", { count }),
                  target: same ? targetLabel(t, first) : null,
                  open,
                  onPress: () =>
                    setOpenRuns((current) => {
                      const next = new Set(current);
                      if (!next.delete(key)) next.add(key);
                      return next;
                    }),
                })}
                {open ? held.map((row) => one(row, true)) : null}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/** Words a person wrote, whole and as typed. */
function Written({ children }: { readonly children: string }) {
  return (
    <Text as="span" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {children}
    </Text>
  );
}

function Detail({
  row,
  actor,
  sameRequest,
}: {
  readonly row: AuditEvent;
  readonly actor: ReactNode;
  readonly sameRequest: boolean;
}) {
  const { t, locale } = useI18n();
  const code = (value: string) => (
    <Code className="[overflow-wrap:anywhere]">{value}</Code>
  );
  const item = (label: MessageKey, value: ReactNode) =>
    value ? [{ id: label, label: t(label), value }] : [];
  const category = row.justification_category;
  const refused = row.package;
  const token = row.token_revocation;
  // Of a push that person did not make, and no refusal.
  const saidByPerson = row.reason_code === "said_by_person";
  const failedWith =
    row.kind === "receipt" &&
    !saidByPerson &&
    row.reason_code !== "more_refusals"
      ? row.reason_code
      : null;
  return (
    <div className="grid gap-4">
      <PanelTitle under="menu.auditLog">
        {actionLabel(t, locale, row)}
      </PanelTitle>
      <KeyValueList
        variant="grid"
        className="border-t pt-4"
        items={[
          ...item(
            "auditLog.column.at",
            <TableTime value={row.at} locale={locale} />,
          ),
          ...item("auditLog.column.actor", actor),
          ...item("auditLog.cause", causeLabel(t, row)),
          ...item(
            "auditLog.column.target",
            <>
              {targetLabel(t, row)}
              {row.turn_id === undefined ? null : (
                <Text as="span" variant="meta" className="block">
                  {t("auditLog.turn", { turn: String(row.turn_id) })}
                </Text>
              )}
            </>,
          ),
          ...item(
            "auditLog.recheck",
            row.recheck_of && t("auditLog.recheckWhy"),
          ),
          ...item(
            "auditLog.counted",
            row.counted &&
              t("auditLog.countedValue", {
                count: row.counted.count,
                last: formatTableDateTime(row.counted.last_at, locale),
              }),
          ),
        ]}
      />
      <KeyValueList
        variant="grid"
        className="border-t pt-4"
        items={[
          ...item(
            "auditLog.column.outcome",
            <>
              <OutcomeText row={row} />
              {saidByPerson ? (
                <Text as="span" variant="meta">
                  {t("session.github.reason.saidByPerson")}
                </Text>
              ) : null}
            </>,
          ),
          // An allow's reason is always "ok"; only a refusal's says why.
          ...item(
            "auditLog.why",
            row.reason_code &&
              row.outcome !== "allow" &&
              !saidByPerson &&
              !failedWith ? (
              <>
                {knownCodeLabel(t, "auditLog.refusal", row.reason_code)}
                {code(row.reason_code)}
              </>
            ) : null,
          ),
          ...item("auditLog.errorCode", failedWith && code(failedWith)),
          ...item(
            "auditLog.why",
            refused &&
              knownCodeLabel(t, "auditLog.packageRefusal", refused.reason),
          ),
          ...item(
            "auditLog.package",
            refused &&
              code(
                refused.version === "*"
                  ? refused.name
                  : `${refused.name}@${refused.version}`,
              ),
          ),
          ...item(
            "auditLog.token.why",
            token && knownCodeLabel(t, "auditLog.tokenEnd", token.outcome),
          ),
          ...item("auditLog.server", row.mcp?.server ?? token?.server),
          ...item("auditLog.tool", row.mcp?.tool && code(row.mcp.tool)),
          ...item(
            "auditLog.surface",
            row.surface && knownCodeLabel(t, "auditLog.surfaceOf", row.surface),
          ),
          ...item(
            "auditLog.reason.label",
            category &&
              (Object.hasOwn(CATEGORY, category)
                ? t(CATEGORY[category as keyof typeof CATEGORY])
                : category),
          ),
          ...item(
            "auditLog.reason.reference",
            row.justification_reference && (
              <Written>{row.justification_reference}</Written>
            ),
          ),
          ...item(
            "auditLog.reason.text",
            row.justification && <Written>{row.justification}</Written>,
          ),
          ...item(
            "auditLog.reason.revocation",
            row.key_revocation?.reason && (
              <Written>{row.key_revocation.reason}</Written>
            ),
          ),
          ...item("auditLog.recordedAs", code(row.action)),
          ...item(
            "auditLog.targetId",
            code([row.target.kind, row.target.id].filter(Boolean).join(" ")),
          ),
          ...item(
            "auditLog.requestId",
            row.request_id && (
              <>
                {code(row.request_id)}
                {sameRequest ? (
                  <Text as="span" variant="meta">
                    {t("auditLog.sameRequest")}
                  </Text>
                ) : null}
              </>
            ),
          ),
        ]}
      />
    </div>
  );
}
