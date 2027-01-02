import { useQuery } from "@tanstack/react-query";
import type {
  AuthorizationAction,
  EffectivePermissions,
  PermissionSource,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  APP_NAV_BESIDE,
  Badge,
  Button,
  EmptyState,
  FilterBar,
  ItemCount,
  NativeSelect,
  SearchInput,
  SettingsSection,
  Skeleton,
  type StatusDotStatus,
  StatusText,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import { ChevronDown, ChevronRight, ShieldCheck } from "lucide-react";
import { Fragment, type ReactNode, useState } from "react";
import { memberPermissionsQuery } from "../../api/queries.ts";
import { LoadFailure } from "../../components/load-failure.tsx";
import { RoleBadge } from "../../components/role-badge.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import { MATRIX_ROLES, matrixCell } from "./matrix-cells.ts";
import { actionName, type Matrix, targetFacts } from "./names.tsx";

const AREA_NAMES = {
  workspace: "permissions.area.workspace",
  people: "permissions.area.people",
  agent: "permissions.area.agent",
  channel: "permissions.area.channel",
  session: "permissions.area.session",
  conversation: "permissions.area.conversation",
  egress: "permissions.area.egress",
} as const satisfies Record<string, MessageKey>;
type Area = keyof typeof AREA_NAMES;
const AREAS = Object.keys(AREA_NAMES) as Area[];

const AREA_OF: Record<AuthorizationAction, Area> = {
  "workspace.read": "workspace",
  "workspace.manage": "workspace",
  "workspace.emergency_stop": "workspace",
  "audit_retention.manage": "workspace",
  "audit_log.read": "workspace",
  "api_connection.manage": "workspace",
  "usage.installation_read": "workspace",
  "installation.settings.manage": "workspace",
  "login_method.manage": "workspace",
  "primary_owner.transfer": "workspace",
  "achievement_rule.manage": "workspace",
  "member.manage": "people",
  "team.manage": "people",
  "team.members.manage": "people",
  "team.channel.manage": "people",
  "api_key.manage": "people",
  "api_key.manage_own": "people",
  "account.link": "people",
  "agent.create": "agent",
  "agent.read": "agent",
  "agent.settings_read": "agent",
  "agent.manage": "agent",
  "agent.emergency_stop": "agent",
  "agent.emergency_resume": "agent",
  "agent.managers.manage": "agent",
  "agent.without_manager.assign": "agent",
  "agent.usage.manage": "agent",
  "agent.budget_read": "agent",
  "agent.budget.manage": "agent",
  "routine.manage": "agent",
  "routine.pause": "agent",
  "routine.resume": "agent",
  "usage.agent_read": "agent",
  "usage.people_read": "agent",
  "achievement.review": "agent",
  "binding.manage": "channel",
  "binding.approve": "channel",
  "binding.reenable": "channel",
  "session.read": "session",
  "session.submit": "session",
  "session.approve": "session",
  "session.control": "session",
  "session.recover": "session",
  "session.share": "session",
  "session.rename": "session",
  "session.audit_read": "session",
  "session.workspace_list": "session",
  "session.close_pull_requests": "session",
  "session.execution_revoke": "session",
  "session_cleanup.manage": "session",
  "audit_target.list": "session",
  "audit_slack_text.manage": "session",
  "launch_record.read": "session",
  "conversation.view": "conversation",
  "conversation.post": "conversation",
  "conversation.hide": "conversation",
  "conversation.delete": "conversation",
  "task.spawn": "conversation",
  "judgment.read": "conversation",
  "conversation_turn.read": "conversation",
  "egress_denial.read": "egress",
  "egress_access.read": "egress",
  "egress_destination.read": "egress",
  "egress_request.create": "egress",
};

interface ActionRow {
  readonly action: AuthorizationAction;
  readonly scope?: string | null;
  /** What the second filter compares. */
  readonly filter: string;
  /** What a phone's one line says of the hidden cells. */
  readonly summary: string;
  /** The cells after the action, in the headings' order. */
  readonly cells: readonly ReactNode[];
}

/** A code that goes to its next line between its words, not inside one. */
const breakable = (code: string) =>
  code.split(/(?<=[._])/).map((part, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a code's parts keep their order
    <Fragment key={at}>
      {at > 0 ? <wbr /> : null}
      {part}
    </Fragment>
  ));

/** Every action by area, found by name or narrowed; the areas fold. */
function ActionTable({
  label,
  heads,
  kept,
  filterLabel,
  filters,
  rows,
}: {
  readonly label: string;
  /** The headings after the action's own. */
  readonly heads: readonly string[];
  /** The cell that stays beside the action on a phone. */
  readonly kept: number;
  readonly filterLabel: string;
  /** The first one is unfiltered. */
  readonly filters: readonly (readonly [string, string])[];
  readonly rows: readonly ActionRow[];
}) {
  const { t } = useI18n();
  const wide = useMediaQuery(APP_NAV_BESIDE, true);
  const [query, setQuery] = useState("");
  const [area, setArea] = useState("");
  const [filter, setFilter] = useState("");
  const [folds, setFolds] = useState<Partial<Record<Area, boolean>>>({});
  const words = query.trim().toLowerCase();
  // A search or a filter opens the areas it finds something in.
  const narrowed = words !== "" || area !== "" || filter !== "";
  const shown = rows.filter(
    (row) =>
      (!filter || row.filter === filter) &&
      [actionName(t, row.action), row.action, row.scope]
        .join(" ")
        .toLowerCase()
        .includes(words),
  );
  const groups = AREAS.filter((id) => !area || id === area)
    .map((id) => ({
      id,
      rows: shown.filter((row) => (AREA_OF[row.action] ?? "workspace") === id),
    }))
    .filter((group) => group.rows.length > 0);
  return (
    <>
      <FilterBar>
        <SearchInput
          type="search"
          aria-label={t("permissions.search")}
          placeholder={t("permissions.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <NativeSelect
          aria-label={t("permissions.area")}
          value={area}
          onChange={(event) => setArea(event.target.value)}
        >
          <option value="">{t("permissions.area.all")}</option>
          {AREAS.map((id) => (
            <option key={id} value={id}>
              {t(AREA_NAMES[id])}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={filterLabel}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        >
          {filters.map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </NativeSelect>
      </FilterBar>
      {groups.length === 0 ? (
        <EmptyState
          framed
          title={t("permissions.noMatch")}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery("");
                setArea("");
                setFilter("");
              }}
            >
              {t("permissions.clear")}
            </Button>
          }
        />
      ) : (
        <TableContainer label={label} framed>
          <Table aria-label={label} stackOnPhone>
            <TableHeader>
              <TableRow>
                <TableHead scope="col" ratio={1}>
                  {t("permissions.action")}
                </TableHead>
                {heads.map((head, index) => (
                  <TableHead
                    key={head}
                    scope="col"
                    ratio={index === kept ? 0 : 1}
                  >
                    {head}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            {groups.map((group) => {
              const open = narrowed || (folds[group.id] ?? wide);
              const Icon = open ? ChevronDown : ChevronRight;
              return (
                <TableBody key={group.id}>
                  <TableRow>
                    <TableCell colSpan={heads.length + 1}>
                      <button
                        type="button"
                        aria-expanded={open}
                        disabled={narrowed}
                        className="inline-flex cursor-pointer items-center gap-2 font-medium disabled:cursor-default max-lg:min-h-11 max-lg:w-full"
                        onClick={() =>
                          setFolds({ ...folds, [group.id]: !open })
                        }
                      >
                        <Icon
                          aria-hidden="true"
                          className="size-4 flex-none text-subtle-foreground"
                        />
                        {t(AREA_NAMES[group.id])}
                        <ItemCount
                          count={group.rows.length}
                          countLabel={undefined}
                        />
                      </button>
                    </TableCell>
                  </TableRow>
                  {/* Folded, a row still counts for how wide the columns are:
                      the rows above keep their lines, and the button its place. */}
                  {group.rows.map((row) => (
                    <TableRow
                      key={row.action}
                      aria-hidden={!open || undefined}
                      className={open ? undefined : "collapse as-rows:hidden"}
                    >
                      <TableCell summary={row.summary}>
                        {/* Its words wrap, so the column is as wide as this says. */}
                        <span className="flex flex-wrap items-baseline gap-x-2 whitespace-normal py-1 wrap-anywhere lg:min-w-48">
                          <span className="font-medium">
                            {actionName(t, row.action)}
                          </span>
                          {/* The name an exported file uses. */}
                          <span className="font-mono text-caption text-subtle-foreground">
                            {breakable(
                              [row.action, row.scope]
                                .filter(Boolean)
                                .join(" · "),
                            )}
                          </span>
                        </span>
                      </TableCell>
                      {row.cells.map((cell, index) => (
                        <TableCell
                          key={heads[index]}
                          keepOnPhone={index === kept}
                        >
                          {cell}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              );
            })}
          </Table>
        </TableContainer>
      )}
    </>
  );
}

const Quiet = ({ children }: { readonly children: ReactNode }) => (
  <span className="text-subtle-foreground">{children}</span>
);

const isQuiet = (key: MessageKey) => key === "permissions.noAccess";

export function PermissionMatrix({ matrix }: { readonly matrix: Matrix }) {
  const { t } = useI18n();
  const heads = [
    ...MATRIX_ROLES.map(([, name]) => t(name)),
    t("permissions.holdersShort"),
  ];
  return (
    <SettingsSection
      title={t("permissions.base")}
      description={t("permissions.hint")}
    >
      <ActionTable
        label={t("permissions.base")}
        heads={heads}
        kept={MATRIX_ROLES.length}
        filterLabel={t("permissions.byRole")}
        filters={[
          ["", t("permissions.actions.all")],
          ["assignable", t("permissions.actions.assignable")],
          ["locked", t("permissions.actions.locked")],
        ]}
        rows={matrix.map((row) => {
          const roles = MATRIX_ROLES.map(([role, name]) => ({
            role,
            name: t(name),
            cell: matrixCell(row, role),
          }));
          return {
            action: row.action,
            scope: row.scope,
            filter: row.assignable ? "assignable" : "locked",
            summary: roles
              .map(({ name, cell }) => `${name} ${t(cell)}`)
              .join(" · "),
            cells: [
              ...roles.map(({ role, cell }) =>
                isQuiet(cell) ? <Quiet key={role}>{t(cell)}</Quiet> : t(cell),
              ),
              row.assignable ? (
                <Badge key="assignable">{t("permissions.assignable")}</Badge>
              ) : (
                <span
                  key="locked"
                  className="text-subtle-foreground as-rows:hidden"
                >
                  {t("permissions.locked")}
                </span>
              ),
            ],
          };
        })}
      />
    </SettingsSection>
  );
}

type Result = EffectivePermissions["permissions"][number]["result"];
const RESULT: Record<
  Result,
  { readonly dot: StatusDotStatus; readonly name: MessageKey }
> = {
  allow: { dot: "done", name: "permissions.allow" },
  deny: { dot: "failed", name: "permissions.deny" },
  conditional: { dot: "wait", name: "permissions.conditional" },
  unset: { dot: "idle", name: "permissions.noAccess" },
};
const RESULTS = Object.keys(RESULT) as Result[];

/** Where one rule came from: the person or their team, and a role. */
function trail(
  t: Translate,
  data: WorkspacePermissions,
  source: PermissionSource,
) {
  return [
    source.target.kind === "user"
      ? t("permissions.direct")
      : targetFacts(t, data, source.target).name,
    data.policy.roles.find(({ id }) => id === source.role_id)?.name,
  ]
    .filter(Boolean)
    .join(" › ");
}

/** What the saved policy lets one person do, and why. */
export function MemberAccess({
  data,
  personId,
  unsaved,
}: {
  readonly data: WorkspacePermissions;
  /** Whom to show first. */
  readonly personId: string;
  /** The screen holds changes that what is shown here leaves out. */
  readonly unsaved: boolean;
}) {
  const { client } = useWerft();
  const { t } = useI18n();
  const [selected, select] = useState(personId);
  const person = data.users.find(({ id }) => id === selected) ?? data.users[0];
  const read = useQuery({
    ...memberPermissionsQuery(client, data.revision, person?.id ?? ""),
    enabled: person !== undefined,
  });
  return (
    <SettingsSection
      title={t("permissions.savedAccess")}
      description={t("permissions.savedAccessHint")}
    >
      {unsaved ? <Text>{t("permissions.savedAccessOnly")}</Text> : null}
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label={t("role.member")}
          value={person?.id}
          onChange={(event) => select(event.target.value)}
        >
          {data.users.map(({ id, name, email }) => (
            <option key={id} value={id}>
              {email ? `${name} · ${email}` : name}
            </option>
          ))}
        </NativeSelect>
        {person?.primary_owner ? (
          <Badge variant="gray">{t("role.primaryOwner")}</Badge>
        ) : person ? (
          <RoleBadge role={person.role} />
        ) : null}
      </div>
      {read.isPending ? (
        <Skeleton label={t("status.loading.title")} />
      ) : read.error ? (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      ) : read.data.revision !== data.revision ? (
        <Alert variant="amber" role="alert">
          <AlertDescription>{t("permissions.stale")}</AlertDescription>
          <AlertActions>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void read.refetch()}
            >
              {t("common.retry")}
            </Button>
          </AlertActions>
        </Alert>
      ) : (
        <Effective
          data={data}
          result={read.data}
          primaryOwner={person?.primary_owner === true}
        />
      )}
    </SettingsSection>
  );
}

function Effective({
  data,
  result,
  primaryOwner,
}: {
  readonly data: WorkspacePermissions;
  readonly result: EffectivePermissions;
  readonly primaryOwner: boolean;
}) {
  const { t } = useI18n();
  // Starting a session from a conversation follows the send permission, whose
  // own row already says it.
  const kept = result.permissions
    .filter((row) => row.not_applied && row.action !== "task.spawn")
    .map(
      (row) =>
        `${actionName(t, row.action)} (${row.not_applied
          ?.map((source) => trail(t, data, source))
          .join(", ")})`,
    );
  return (
    <>
      {primaryOwner ? (
        <Alert variant="blue" icon={<ShieldCheck strokeWidth={1.5} />}>
          <AlertTitle>{t("permissions.owner.title")}</AlertTitle>
          <AlertDescription>{t("permissions.owner.body")}</AlertDescription>
          {kept.length ? (
            <AlertDescription>
              {t("permissions.owner.kept", { list: kept.join(", ") })}
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}
      <ActionTable
        label={t("permissions.savedAccess")}
        heads={[t("permissions.result"), t("permissions.why")]}
        kept={0}
        filterLabel={t("permissions.result")}
        filters={[
          ["", t("permissions.result.all")],
          ...RESULTS.map((id) => [id, t(RESULT[id].name)] as const),
        ]}
        rows={result.permissions.map((row) => {
          const said = (source: PermissionSource) =>
            `${trail(t, data, source)} › ${t(
              source.effect === "deny"
                ? "permissions.deny"
                : "permissions.allow",
            )}`;
          // Denials first, since one that applies decides.
          const why = [
            ...(row.not_applied ?? []).map(
              (source) => `${said(source)} (${t("permissions.notApplied")})`,
            ),
            ...row.sources.filter(({ effect }) => effect === "deny").map(said),
            ...row.sources.filter(({ effect }) => effect !== "deny").map(said),
            `${t("permissions.source")} › ${t(`role.${result.role}`)}`,
          ].join(" · ");
          return {
            action: row.action,
            filter: row.result,
            summary: why,
            cells: [
              <StatusText key="result" status={RESULT[row.result].dot}>
                {t(RESULT[row.result].name)}
              </StatusText>,
              <Quiet key="why">{why}</Quiet>,
            ],
          };
        })}
      />
    </>
  );
}
