import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type {
  Agent,
  ManagingTeamChangePreview,
  ManagingTeamKeep,
  SetAgentManagingTeamResponse,
} from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  APP_NAV_BESIDE,
  Button,
  Checkbox,
  Code,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  Field,
  FieldLabel,
  focusBack,
  formatRelativeTime,
  NativeSelect,
  NativeSelectOption,
  RefusalNote,
  Sheet,
  SheetContent,
  Skeleton,
  Text,
  useMediaQuery,
} from "@werft-ai/ui";
import {
  ChevronRight,
  Clock,
  Eye,
  KeyRound,
  Lock,
  type LucideIcon,
  MessageSquare,
  Plug,
  Repeat,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, type RefObject, useId, useState } from "react";
import { queryKeysOf } from "../api/queries.ts";
import { refusalText, useRole } from "../auth/guard.tsx";
import { type Translate, useI18n } from "../i18n/i18n.tsx";
import { addressOf } from "../routes/egress-allow-requests-data.ts";
import { FormError } from "./auth-page.tsx";
import { LoadFailure } from "./load-failure.tsx";
import type { TeamChoice } from "./managing-team.tsx";
import { reasonCode } from "./refusal.ts";
import type { Notify } from "./toast.tsx";

const PREVIEW = "managing-team-change";
/** The `reason_code` of a change decided on other lists than there are now. */
const CHANGED = "preview_changed";

/** The lists a change may keep something of, as the request names them. */
type KeepKind = keyof ManagingTeamKeep;
type Keep = Record<KeepKind, string[]>;
type Chosen = Readonly<Record<KeepKind, ReadonlySet<string>>>;

const NONE: Chosen = {
  secret_ids: new Set(),
  address_ids: new Set(),
  mcp_server_ids: new Set(),
  repository_ids: new Set(),
  manager_user_ids: new Set(),
  additional_team_ids: new Set(),
  api_key_ids: new Set(),
};

interface Item {
  readonly id: string;
  readonly name: string;
  readonly mono?: boolean;
  /** At the row's right end: where it goes, whose it is. */
  readonly note: string;
}
interface Group {
  readonly kind: KeepKind;
  readonly title: string;
  readonly items: readonly Item[];
}

/**
 * Hands the agent to another team: which team, what the change cuts, and what
 * goes over all the same. Nothing changes before the last button.
 */
export function ChangeManagingTeam({
  agent,
  choices,
  open,
  opener,
  onClose,
  notify,
}: {
  readonly agent: Agent;
  readonly choices: readonly TeamChoice[];
  readonly open: boolean;
  /** The button that opened it, which gets the keyboard back on close. */
  readonly opener: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const phone = !useMediaQuery(APP_NAV_BESIDE, true);
  const [busy, setBusy] = useState(false);
  const onOpenChange = (next: boolean) => {
    if (!next && !busy) onClose();
  };
  // Mounted with each opening, so nothing chosen before is left in it.
  const body = (
    <ChangeForm
      agent={agent}
      choices={choices}
      onBusy={setBusy}
      onClose={onClose}
      notify={notify}
    />
  );
  if (phone)
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          title={t("teamChange.title")}
          closeLabel={t("common.close")}
          closeButton={false}
        >
          {body}
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => focusBack(opener.current)(event)}
        className="max-h-[calc(100dvh-var(--werft-space-10))] gap-3 overflow-y-auto p-6 sm:max-w-150"
      >
        <div className="flex h-3 items-center justify-between">
          <DialogTitle>{t("teamChange.title")}</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-mr-2"
              aria-label={t("common.close")}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function ChangeForm({
  agent,
  choices,
  onBusy,
  onClose,
  notify,
}: {
  readonly agent: Agent;
  readonly choices: readonly TeamChoice[];
  readonly onBusy: (busy: boolean) => void;
  readonly onClose: () => void;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  const selectId = useId();
  const [teamId, setTeamId] = useState("");
  const [chosen, setChosen] = useState(NONE);
  const team = choices.find((one) => one.id === teamId);
  const refusal = (error: ApiError) => {
    const reason = reasonCode(error);
    if (reason === "team_not_allowed") return t("managingTeam.notAllowed");
    return reason === CHANGED
      ? t("agentBudget.conflict")
      : refusalText(t, error, "agent.managers.manage", role);
  };

  const preview = useQuery<ManagingTeamChangePreview, ApiError>({
    queryKey: [...queryKeysOf(client).agent(agent.id), PREVIEW, teamId],
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/managing-team/change", {
          params: { path: { id: agent.id }, query: { team_id: teamId } },
        }),
      ),
    enabled: teamId !== "",
    retry: false,
    // What it lists moves with every session and setting.
    staleTime: 0,
    gcTime: 0,
  });

  const change = useMutation<
    SetAgentManagingTeamResponse,
    ApiError,
    { readonly team: TeamChoice; readonly shown: ManagingTeamChangePreview }
  >({
    mutationFn: ({ team: to, shown }) =>
      unwrap(
        client.PUT("/v1/agents/{id}/managing-team", {
          params: { path: { id: agent.id } },
          body: {
            team_id: to.id,
            keep: keepOf(shown, chosen),
            // A server that answers none refuses the field.
            ...(shown.revision === undefined
              ? {}
              : { expected_revision: shown.revision }),
          },
        }),
      ),
    onMutate: () => onBusy(true),
    onError: async (error) => {
      if (reasonCode(error) === CHANGED) await preview.refetch();
    },
    onSettled: () => onBusy(false),
    onSuccess: async (_answer, { team: to }) => {
      onClose();
      notify(t("managingTeam.saved", { to: to.name }));
      // It touches the agent's connections, routines, keys, owners, requests
      // and who sees them: every read on the screen but this form's own, which
      // is still closing and has nothing left to ask.
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => !queryKey.includes(PREVIEW),
      });
    },
  });

  const toggle = (kind: KeepKind, id: string, on: boolean) =>
    setChosen((before) => {
      const next = new Set(before[kind]);
      if (on) next.add(id);
      else next.delete(id);
      return { ...before, [kind]: next };
    });

  return (
    <form
      className="flex min-w-0 flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!team || !preview.data || change.isPending) return;
        change.mutate({ team, shown: preview.data });
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Text as="span" variant="sub" className="wrap-anywhere">
          {agent.managing_team_name}
        </Text>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.5}
        />
        <label className="sr-only" htmlFor={selectId}>
          {t("managingTeam.pick")}
        </label>
        <NativeSelect
          id={selectId}
          className="min-w-40"
          value={teamId}
          disabled={change.isPending}
          onChange={(event) => {
            change.reset();
            setTeamId(event.target.value);
          }}
        >
          <NativeSelectOption value="" disabled>
            {t("teamChange.pick")}
          </NativeSelectOption>
          {choices.map((one) => (
            <NativeSelectOption key={one.id} value={one.id}>
              {one.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {teamId === "" ? null : preview.error ? (
        reasonCode(preview.error) === undefined ? (
          <LoadFailure
            error={preview.error}
            onRetry={() => void preview.refetch()}
          />
        ) : (
          <FormError>{refusal(preview.error)}</FormError>
        )
      ) : preview.data ? (
        <Consequences
          preview={preview.data}
          chosen={chosen}
          disabled={change.isPending}
          onToggle={toggle}
        />
      ) : (
        <Skeleton lines={4} label={t("teamChange.loading")} />
      )}
      {change.error && !preview.error ? (
        <RefusalNote>{refusal(change.error)}</RefusalNote>
      ) : null}
      <div data-window-foot className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={change.isPending}
          onClick={onClose}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          disabled={!preview.data || !!preview.error || change.isPending}
          busy={change.isPending && t("managingTeam.saving")}
        >
          {team ? t("teamChange.submit") : t("teamChange.submitEmpty")}
        </Button>
      </div>
    </form>
  );
}

/** What was ticked and is still in the list that was shown. */
function keepOf(preview: ManagingTeamChangePreview, chosen: Chosen): Keep {
  const { connections: own } = preview;
  const kept = (kind: KeepKind, ids: readonly string[]) =>
    ids.filter((id) => chosen[kind].has(id));
  const ids = (rows: readonly { readonly id: string }[]) =>
    rows.map((row) => row.id);
  return {
    secret_ids: kept("secret_ids", ids(own.secrets)),
    address_ids: kept("address_ids", ids(own.addresses)),
    mcp_server_ids: kept(
      "mcp_server_ids",
      own.mcp_servers.map((row) => row.server_id),
    ),
    repository_ids: kept("repository_ids", ids(own.repositories)),
    manager_user_ids: kept(
      "manager_user_ids",
      preview.managers.map((row) => row.user_id),
    ),
    additional_team_ids: kept(
      "additional_team_ids",
      preview.additional_teams.map((row) => row.team_id),
    ),
    api_key_ids: kept("api_key_ids", ids(preview.api_keys)),
  };
}

function ownGroups(
  t: Translate,
  own: ManagingTeamChangePreview["connections"],
): readonly Group[] {
  return [
    {
      kind: "secret_ids",
      title: t("teamChange.group.secrets"),
      items: own.secrets.map((row) => ({
        id: row.id,
        name: row.name,
        note: hostsText(row.hosts),
      })),
    },
    {
      kind: "address_ids",
      title: t("teamChange.group.addresses"),
      items: own.addresses.map((row) => ({
        id: row.id,
        name: addressOf(row.host, row.port),
        mono: true,
        note: row.network === "private" ? t("teamChange.privateAddress") : "",
      })),
    },
    {
      kind: "mcp_server_ids",
      title: t("teamChange.group.mcp"),
      items: own.mcp_servers.map((row) => ({
        id: row.server_id,
        name: row.name,
        mono: true,
        note: t("teamChange.mcpAccount"),
      })),
    },
    {
      kind: "repository_ids",
      title: t("teamChange.group.repositories"),
      items: own.repositories.map((row) => ({
        id: row.id,
        name: row.name,
        mono: true,
        note: t("teamChange.repositoryUse"),
      })),
    },
  ];
}

export const hostsText = (
  hosts: readonly { readonly host: string; readonly port: number }[],
) => hosts.map((one) => addressOf(one.host, one.port)).join(", ");

function Consequences({
  preview,
  chosen,
  disabled,
  onToggle,
}: {
  readonly preview: ManagingTeamChangePreview;
  readonly chosen: Chosen;
  readonly disabled: boolean;
  readonly onToggle: (kind: KeepKind, id: string, on: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { from, to, connections: own, api_keys: keys } = preview;
  // "연결 3개를", "사람 2명을": a count's last word decides its particle.
  const asObject = (items: string) =>
    locale === "ko" ? `${items}${items.endsWith("명") ? "을" : "를"}` : items;
  const keep = keepOf(preview, chosen);
  const cut = (kind: KeepKind, all: readonly unknown[]) =>
    all.length - (keep[kind]?.length ?? 0);
  const comma = locale === "ja" ? "、" : ", ";
  const listed = (parts: readonly (readonly [number, string])[]) =>
    parts.flatMap(([count, text]) => (count > 0 ? [text] : [])).join(comma);

  const connections =
    cut("secret_ids", own.secrets) +
    cut("address_ids", own.addresses) +
    cut("mcp_server_ids", own.mcp_servers);
  const repositories = cut("repository_ids", own.repositories);
  const ownCount =
    own.secrets.length +
    own.addresses.length +
    own.mcp_servers.length +
    own.repositories.length;
  const cuts = listed([
    [connections, t("teamChange.item.connections", { count: connections })],
    [repositories, t("teamChange.item.repositories", { count: repositories })],
  ]);

  const users = cut("manager_user_ids", preview.managers);
  const teams = cut("additional_team_ids", preview.additional_teams);
  const revoked = cut("api_key_ids", keys);
  const removes = listed([
    [users, t("teamChange.item.users", { count: users })],
    [teams, t("teamChange.item.teams", { count: teams })],
    [revoked, t("teamChange.item.keys", { count: revoked })],
  ]);
  const people: readonly Group[] = [
    {
      kind: "manager_user_ids",
      title: t("teamChange.group.users"),
      items: preview.managers.map((row) => ({
        id: row.user_id,
        name: row.name || t("teamChange.unnamedPerson"),
        note: row.team_names.join(comma),
      })),
    },
    {
      kind: "additional_team_ids",
      title: t("teamChange.group.teams"),
      items: preview.additional_teams.map((row) => ({
        id: row.team_id,
        name: row.name,
        note: t("teamChange.members", { count: row.member_count }),
      })),
    },
    {
      kind: "api_key_ids",
      title: t("teamChange.group.keys"),
      items: keys.map((row) => ({
        id: row.id,
        name: row.name ?? t("teamChange.unnamedKey"),
        note: [
          row.created_by_name,
          row.last_used_at === null
            ? t("teamChange.keyUnused")
            : t("teamChange.keyUsed", {
                at: formatRelativeTime(row.last_used_at, locale),
              }),
        ]
          .filter(Boolean)
          .join(comma),
      })),
    },
  ];
  const stops =
    ownCount > 0 || preview.routines_on > 0 || preview.waiting_requests > 0;

  return (
    <>
      <Part title={t("teamChange.stops")}>
        {stops ? null : (
          <Line icon={Plug} title={t("teamChange.stopsNothing")} />
        )}
        {ownCount > 0 ? (
          <Line
            icon={Plug}
            title={
              cuts === ""
                ? t("teamChange.cutNothing")
                : t("teamChange.cut", { items: asObject(cuts) })
            }
            hint={t("teamChange.cutHint")}
            choose={t("teamChange.chooseCut")}
          >
            <Choices
              groups={ownGroups(t, own)}
              chosen={chosen}
              disabled={disabled}
              onToggle={onToggle}
              note={t("teamChange.keepNote", { to: to.name })}
            />
          </Line>
        ) : null}
        {preview.routines_on > 0 ? (
          <Line
            icon={Repeat}
            title={t("teamChange.routines", { count: preview.routines_on })}
            hint={t("teamChange.routinesHint", { to: to.name })}
          />
        ) : null}
        {preview.waiting_requests > 0 ? (
          <Line
            icon={Clock}
            title={t("teamChange.requests", {
              count: preview.waiting_requests,
            })}
            hint={t("teamChange.requestsHint")}
          />
        ) : null}
      </Part>
      <Part title={t("teamChange.people")}>
        <Line
          icon={Users}
          title={t("teamChange.manages", {
            to: to.name,
            count: to.member_count,
          })}
        />
        {people.some((group) => group.items.length > 0) ? (
          <Line
            icon={KeyRound}
            title={
              removes === ""
                ? t("teamChange.removesNothing")
                : t(
                    users + teams > 0
                      ? "teamChange.removesNamed"
                      : "teamChange.removes",
                    { items: asObject(removes) },
                  )
            }
            hint={revoked > 0 ? t("teamChange.keysHint") : undefined}
            choose={t("teamChange.chooseKept")}
          >
            <Choices
              groups={people}
              chosen={chosen}
              disabled={disabled}
              onToggle={onToggle}
            />
          </Line>
        ) : null}
        <Line
          icon={MessageSquare}
          title={t(
            preview.from_team_may_use
              ? "teamChange.fromMayUse"
              : "teamChange.fromMayNot",
            { from: from.name },
          )}
        />
      </Part>
      <Part title={t("teamChange.sees", { to: to.name })}>
        <Line
          icon={Eye}
          title={
            preview.memory_file_count > 0
              ? t("teamChange.seesMemory", {
                  count: preview.memory_file_count,
                })
              : t("teamChange.seesSettings")
          }
        />
        <Line
          icon={Lock}
          title={t("teamChange.sessionsShut", { from: from.name })}
          hint={t("teamChange.sessionsShutHint")}
        />
        {/* Where the answer leaves `team_talks` out, this says no more than
            that the two teams' conversations are apart. */}
        <Line
          icon={MessageSquare}
          title={
            preview.team_talks?.to
              ? t("teamChange.talkReopens", { to: to.name })
              : t("teamChange.talkEmpty")
          }
          hint={
            preview.team_talks?.from === false
              ? undefined
              : t("teamChange.talkHint", {
                  from: from.name,
                  to: to.name,
                  back: locale === "ko" ? towards(from.name) : from.name,
                })
          }
        />
      </Part>
      <details className="group flex flex-col">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm text-caption text-muted-foreground focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-3 transition-transform group-open:rotate-90 motion-reduce:transition-none"
            strokeWidth={1.5}
          />
          {t("teamChange.same")}
        </summary>
        <ul className="m-0 flex list-none flex-col gap-1 p-0 pt-2 pl-5">
          {(
            [
              "teamChange.sameSessions",
              "teamChange.sameShared",
              "teamChange.sameUse",
            ] as const
          ).map((key) => (
            <li key={key}>
              <Text variant="sub">{t(key)}</Text>
            </li>
          ))}
        </ul>
      </details>
      {cut("secret_ids", own.secrets) + revoked > 0 ? (
        <Text variant="sub">{t("teamChange.final")}</Text>
      ) : null}
    </>
  );
}

/** "결제 팀으로", "재무로", "서울로": the last sound decides, and ㄹ is as none. */
function towards(name: string) {
  const last = name.charCodeAt(name.length - 1) - 0xac00;
  const closing = last >= 0 && last < 11_172 ? last % 28 : 0;
  return `${name}${closing === 0 || closing === 8 ? "로" : "으로"}`;
}

function Part({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <h3 id={id} className="m-0 font-medium text-control leading-5">
        {title}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">{children}</ul>
    </section>
  );
}

/** One thing that happens; with `children`, what of it may be kept back. */
function Line({
  icon: Icon,
  title,
  hint,
  choose,
  children,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly hint?: string | undefined;
  readonly choose?: string;
  readonly children?: ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <li className="grid min-w-0 grid-cols-[--spacing(4.5)_minmax(0,1fr)_auto] items-start gap-x-3">
      <Icon
        aria-hidden="true"
        className="mt-0.5 size-4 justify-self-center text-muted-foreground"
        strokeWidth={1.5}
      />
      <div className="min-w-0">
        <Text weight="medium" className="wrap-anywhere">
          {title}
        </Text>
        {hint ? <Text variant="sub">{hint}</Text> : null}
      </div>
      {choose ? (
        <Button
          type="button"
          variant="link"
          className="h-5 px-0 font-normal"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((before) => !before)}
        >
          {open ? t("teamChange.fold") : choose}
        </Button>
      ) : null}
      {choose ? (
        <div
          id={panelId}
          hidden={!open}
          className="col-span-2 col-start-2 mt-2 rounded-card border bg-card p-4"
        >
          {children}
        </div>
      ) : null}
    </li>
  );
}

function Choices({
  groups,
  chosen,
  disabled,
  onToggle,
  note,
}: {
  readonly groups: readonly Group[];
  readonly chosen: Chosen;
  readonly disabled: boolean;
  readonly onToggle: (kind: KeepKind, id: string, on: boolean) => void;
  readonly note?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {groups
        .filter((group) => group.items.length > 0)
        .map((group) => (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in the flex column
          <div
            key={group.kind}
            role="group"
            aria-labelledby={`${id}-${group.kind}`}
            className="flex min-w-0 flex-col"
          >
            <Text as="span" variant="meta" id={`${id}-${group.kind}`}>
              {group.title}
            </Text>
            {group.items.map((item) => (
              <Field
                key={item.id}
                orientation="horizontal"
                className="min-h-8 items-center gap-3 max-lg:min-h-11"
              >
                <Checkbox
                  checked={chosen[group.kind].has(item.id)}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onToggle(group.kind, item.id, checked === true)
                  }
                />
                <FieldLabel className="w-auto min-w-0 flex-1 justify-between gap-3 border-0 font-normal has-data-[state=checked]:bg-transparent">
                  {item.mono ? (
                    <Code size="inherit" className="min-w-0 wrap-anywhere">
                      {item.name}
                    </Code>
                  ) : (
                    <span className="min-w-0 wrap-anywhere">{item.name}</span>
                  )}
                  {item.note ? (
                    <Text
                      as="span"
                      variant="meta"
                      className="min-w-0 text-right wrap-anywhere"
                    >
                      {item.note}
                    </Text>
                  ) : null}
                </FieldLabel>
              </Field>
            ))}
          </div>
        ))}
      {note ? <Text variant="meta">{note}</Text> : null}
    </div>
  );
}
