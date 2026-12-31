import type { AuditEvent, ListAuditActorsResponse } from "@werft-ai/contracts";
import { RECEIPT_OPERATION_LABELS } from "@werft-ai/react/components";
import {
  Code,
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
  useDetailPanelColumn,
} from "@werft-ai/ui";
import { Bot } from "lucide-react";
import type { ReactNode } from "react";
import { MemberPhoto } from "../components/agent-avatar.tsx";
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

/** An outcome with its dot; one this build has no words for reads as sent. */
function OutcomeText({ outcome }: { readonly outcome: string }) {
  const { t } = useI18n();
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
  return agent ?? t("auditLog.actor.unknown");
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
    <span className="flex min-w-0 items-center gap-1.5">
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
  if (row.kind === "receipt") {
    const labels: Readonly<Record<string, string>> =
      RECEIPT_OPERATION_LABELS[locale];
    return Object.hasOwn(labels, action) ? (labels[action] as string) : action;
  }
  const key = `permission.${action}`;
  return isMessageKey(key) ? t(key) : action;
}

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

/** The rows, and beside them everything the picked one holds. */
export function AuditTable({
  rows,
  people,
  agents,
}: {
  readonly rows: readonly AuditEvent[];
  readonly people: People;
  readonly agents: Names;
}) {
  const { t } = useI18n();
  const opened = useOpened("event");
  // Unpicked, or on another page than the pick, the panel shows the first row.
  const found = rows.findIndex((row) => keyOf(row) === opened.id);
  const at = Math.max(0, found);
  const row = rows[at];
  if (row === undefined) return null;
  return (
    <DetailPanelRoot
      open={opened.open && found >= 0}
      onOpenChange={opened.setOpen}
    >
      <DetailLayout>
        <Rows
          rows={rows}
          people={people}
          agents={agents}
          picked={row}
          onPick={(next) => opened.show(keyOf(next))}
        />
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
  picked,
  onPick,
}: {
  readonly rows: readonly AuditEvent[];
  readonly people: People;
  readonly agents: Names;
  readonly picked: AuditEvent;
  readonly onPick: (row: AuditEvent) => void;
}) {
  const { t, locale } = useI18n();
  // The pick is marked only where the column shows what it holds.
  const column = useDetailPanelColumn();
  const now = Date.now();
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
          {rows.map((row) => {
            const actor = <Actor row={row} people={people} agents={agents} />;
            const action = actionLabel(t, locale, row);
            const target = targetLabel(t, row);
            const at = formatTableDateTime(row.at, locale, { now });
            return (
              <TableRow
                key={keyOf(row)}
                aria-current={column && row === picked ? "true" : undefined}
                selected={row === picked}
                className="cursor-pointer"
                onClick={(event) => {
                  onPick(row);
                  // The sheet hands the keyboard back to what held it.
                  event.currentTarget.querySelector("button")?.focus();
                }}
              >
                <TableCell
                  lead={<ActorFace row={row} people={people} />}
                  leadOnPhone
                  summary={
                    <TableFacts
                      facts={[actorLabel(t, row, people, agents), target, at]}
                    />
                  }
                >
                  <button
                    type="button"
                    aria-label={`${at}, ${action}`}
                    className="max-w-full cursor-pointer truncate text-left"
                  >
                    {/* What was done names a row; its time does not. */}
                    <time dateTime={row.at} className="as-rows:hidden">
                      {at}
                    </time>
                    <span className="hidden font-medium as-rows:inline">
                      {action}
                    </span>
                  </button>
                </TableCell>
                <TableCell>{actor}</TableCell>
                <TableCell>{action}</TableCell>
                <TableCell>{target}</TableCell>
                <TableCell keepOnPhone>
                  <OutcomeText outcome={row.outcome} />
                </TableCell>
              </TableRow>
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
  // Of a push that person did not make, and no refusal.
  const saidByPerson = row.reason_code === "said_by_person";
  return (
    <div className="grid gap-4">
      <h2 className="m-0 font-medium text-body [overflow-wrap:anywhere]">
        {actionLabel(t, locale, row)}
      </h2>
      <KeyValueList
        variant="grid"
        className="border-t pt-4"
        items={[
          ...item(
            "auditLog.column.at",
            <TableTime value={row.at} locale={locale} />,
          ),
          ...item("auditLog.column.actor", actor),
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
              <OutcomeText outcome={row.outcome} />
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
            row.reason_code && row.outcome !== "allow" && !saidByPerson ? (
              <>
                {knownCodeLabel(t, "auditLog.refusal", row.reason_code)}
                {code(row.reason_code)}
              </>
            ) : null,
          ),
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
          ...item("auditLog.server", row.mcp?.server),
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
