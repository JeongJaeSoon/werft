import { useQuery } from "@tanstack/react-query";
import type { components } from "@werft-ai/client";
import type { AgentDetail, AgentRelease } from "@werft-ai/contracts";
import { privateChannelsPending } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  ConfirmDialog,
  EmptyState,
  RelativeTime,
  RowAction,
  Section,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@werft-ai/ui";
import { type ReactNode, useState } from "react";
import { memberSummariesQuery } from "../../api/queries.ts";
import { useHasPermission } from "../../auth/guard.tsx";
import {
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
} from "../../auth/limits.ts";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { PrivateChannelsPending } from "../../components/private-channels-pending.tsx";
import { releaseLine } from "../../components/release-id.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { withNodes } from "../../components/with-nodes.tsx";
import { type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  mcpChange,
  receiptTitle,
  useAgentGitHubActivity,
} from "./github-activity.ts";
import { previousRelease, releaseChanges } from "./release-changes.ts";
import { ReleaseChangesSummary } from "./release-changes-view.tsx";
import { type RollbackPreview, rollbackPreview } from "./rollback-preview.ts";

/** The connection the agent runs on now: its active release's, else its newest. */
export function releasedConnection(detail: AgentDetail): string | undefined {
  const active = detail.releases.find(
    (release) => release.id === detail.agent.active_release_id,
  );
  return (active ?? detail.releases.at(-1))?.connection_id;
}

/**
 * The settings the agent has run on. One saved but never the current
 * settings is left out; the active one stays even from an API from before
 * `activated_at`.
 */
const everUsed = (detail: AgentDetail) =>
  detail.releases.filter(
    (release) =>
      release.activated_at != null ||
      release.id === detail.agent.active_release_id,
  );

type Receipt = components["schemas"]["Receipt"];

/**
 * What the release's instruction file costs or lacks: unread, refused, or so
 * long that every run pays for it. A long file only warns; the release and
 * its sessions go ahead.
 */
function InstructionsNote({ release }: { readonly release: AgentRelease }) {
  const { t, locale } = useI18n();
  // `== null`: an API from before the snapshot omits it mid-rollout.
  const snapshot = release.instructions_snapshot;
  if (snapshot == null) return null;
  // Null on a release made before the length was kept: no warning.
  const length = release.instructions_length ?? null;
  const note =
    snapshot.kind === "read_failed"
      ? t("agent.releases.instructionsReadFailed")
      : snapshot.kind === "refused"
        ? t("agent.releases.instructionsRefused", {
            size: REPOSITORY_INSTRUCTIONS_MAX_BYTES / 1024,
          })
        : length !== null && length > REPOSITORY_INSTRUCTIONS_WARN_LENGTH
          ? t("agent.releases.instructionsLong", {
              length: length.toLocaleString(locale),
              warn: REPOSITORY_INSTRUCTIONS_WARN_LENGTH.toLocaleString(locale),
            })
          : null;
  const secret =
    snapshot.kind === "text" && snapshot.secret_lines?.length
      ? t("agent.releases.instructionsSecret", {
          file: snapshot.file,
          lines: snapshot.secret_lines.join(", "),
        })
      : null;
  return (
    <>
      {[note, secret].map(
        (text) =>
          text !== null && (
            <Text key={text} as="span" variant="sub" className="wrap-anywhere">
              {text}
            </Text>
          ),
      )}
    </>
  );
}

function McpChangeLines({ receipt }: { readonly receipt: Receipt }) {
  const { t } = useI18n();
  const change = mcpChange(receipt, t);
  return (
    <>
      <Text as="span" variant="meta" className="wrap-anywhere">
        {change.before === null
          ? t("agentAccess.activity.first")
          : `${t("agentAccess.activity.before")}: ${change.before}`}
      </Text>
      <Text as="span" variant="meta" className="wrap-anywhere">
        {t("agentAccess.activity.after")}: {change.after}
      </Text>
    </>
  );
}

type Entry =
  | {
      readonly kind: "release";
      readonly at: string;
      readonly item: AgentRelease;
    }
  | { readonly kind: "access"; readonly at: string; readonly item: Receipt };

export function Releases({
  detail,
  result,
  activating,
  onActivate,
  shown,
}: {
  readonly detail: AgentDetail;
  readonly result: ReactNode;
  readonly activating: string | undefined;
  readonly onActivate: (release: AgentRelease) => void;
  /** Whether the tab is open; every tab stays mounted. */
  readonly shown: boolean;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const manages = useManagesAgent();
  const [confirming, setConfirming] = useState<AgentRelease | null>(null);
  const used = everUsed(detail);
  // Only roles that list members get names; anyone else reads "a member".
  // Read when the tab opens, not with every visit to the agent, and only
  // for the people who made a listed release.
  const listsMembers = useHasPermission("member.manage");
  const authors = [
    ...new Set(
      used.flatMap((item) => (item.created_by ? [item.created_by] : [])),
    ),
  ];
  const members = useQuery({
    ...memberSummariesQuery(client, authors),
    enabled: listsMembers && shown && authors.length > 0,
  });
  const names = new Map(
    (members.data?.items ?? []).map((m) => [m.user_id, m.display_name]),
  );
  const activity = useAgentGitHubActivity(detail.agent.id, shown);
  const entries: Entry[] = [
    ...used.map(
      (item): Entry => ({ kind: "release", at: item.created_at, item }),
    ),
    ...(activity.data?.items ?? [])
      .filter(
        (receipt) =>
          (receipt.operation === "set_agent_github" ||
            receipt.operation === "set_agent_mcp") &&
          receipt.status !== "failed",
      )
      .map((item): Entry => ({ kind: "access", at: item.created_at, item })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const cards = new Map(detail.versions.map((v) => [v.id, v.card]));
  const at = (iso: string) => <RelativeTime value={iso} locale={locale} />;

  return (
    <Section
      title={t("agent.releases.title")}
      description={t("agent.releases.auto")}
    >
      <div className={SECTION_BODY}>
        {result}
        <PrivateChannelsPending
          pending={privateChannelsPending(activity.data)}
        />
        {/* `?? []`: an API from before the field omits it mid-rollout. */}
        {(detail.unreadable_releases ?? []).map((item) => (
          <Text
            key={item.id}
            as="p"
            variant="sub"
            className="wrap-anywhere"
            data-unreadable-release={item.id}
          >
            {releaseLine(
              (vars) =>
                t(
                  item.id === detail.agent.active_release_id
                    ? "agent.releases.unreadableActive"
                    : "agent.releases.unreadable",
                  vars,
                ),
              item.id,
            )}
          </Text>
        ))}
        {entries.length === 0 ? (
          <EmptyState
            title={t("agent.releases.empty")}
            description={t("agent.releases.emptyBody")}
          />
        ) : (
          <TableContainer label={t("agent.releases.title")} framed>
            <Table aria-label={t("agent.releases.title")}>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col" ratio={3}>
                    {t("agent.releases.colSavedAt")}
                  </TableHead>
                  <TableHead scope="col" ratio={0} className="max-md:hidden">
                    {t("agent.releases.colStatus")}
                  </TableHead>
                  <TableHead scope="col" ratio={1} className="max-md:hidden">
                    {t("agent.releases.colActivated")}
                  </TableHead>
                  <TableHead scope="col" ratio={1} className="max-md:hidden">
                    {t("agent.releases.colBy")}
                  </TableHead>
                  <TableHead scope="col" ratio={0} variant="actions">
                    {t("agent.releases.colActions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => {
                  if (entry.kind === "access") {
                    return (
                      <TableRow key={entry.item.id} data-kind="access">
                        <TableCell className="whitespace-normal py-2">
                          <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
                            <Text as="span" weight="medium">
                              {t("agent.releases.access")}
                            </Text>
                            <Text
                              as="span"
                              variant="sub"
                              className="wrap-anywhere"
                            >
                              {receiptTitle(entry.item, t)} ·{" "}
                              {t(
                                entry.item.operation === "set_agent_mcp"
                                  ? "agent.releases.accessNoReleaseMcp"
                                  : "agent.releases.accessNoRelease",
                              )}
                            </Text>
                            {entry.item.operation === "set_agent_mcp" ? (
                              <McpChangeLines receipt={entry.item} />
                            ) : null}
                            <span className="block text-caption tabular-nums md:hidden">
                              {at(entry.item.created_at)}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="max-md:hidden">{null}</TableCell>
                        <TableCell className="tabular-nums max-md:hidden">
                          {at(entry.item.created_at)}
                        </TableCell>
                        <TableCell className="max-md:hidden">{null}</TableCell>
                        <TableCell variant="actions">{null}</TableCell>
                      </TableRow>
                    );
                  }
                  const item = entry.item;
                  const active = item.id === detail.agent.active_release_id;
                  // `??`: an API from before the label omits it mid-rollout.
                  const name = item.label ?? item.created_at;
                  // A narrow cell breaks between the date and the time, not inside.
                  const [day, time] = name.split("_");
                  const label = t("agent.releaseLabel", {
                    release: name,
                    connection: item.connection_id,
                  });
                  // `== null`: an API from before these fields omits them mid-rollout.
                  const activated =
                    item.activated_at == null ? (
                      <Text as="span" variant="sub">
                        {t("agent.releases.noteNone")}
                      </Text>
                    ) : item.deactivated_at == null ? (
                      at(item.activated_at)
                    ) : (
                      withNodes(
                        (vars) => t("agent.releases.activePeriod", vars),
                        {
                          from: at(item.activated_at),
                          to: at(item.deactivated_at),
                        },
                      )
                    );
                  // The narrow list is caption sized; Text sub would make its line taller.
                  const listedActivated =
                    item.activated_at == null ? (
                      <span className="text-muted-foreground">
                        {t("agent.releases.noteNone")}
                      </span>
                    ) : (
                      activated
                    );
                  const by =
                    (item.created_by
                      ? names.get(item.created_by)
                      : undefined) ?? t("agent.releases.byMember");
                  // Against the settings listed before it, not a hidden save.
                  const previous = previousRelease(used, item);
                  const changes = (
                    <ReleaseChangesSummary
                      release={item}
                      previous={previous}
                      changes={
                        previous
                          ? releaseChanges(previous, item, (id) =>
                              cards.get(id),
                            )
                          : []
                      }
                      by={item.created_by ? by : t("agent.releases.byUnknown")}
                    />
                  );
                  const status = (
                    <Badge variant={active ? "green" : "gray"}>
                      {active
                        ? t("agent.releases.active")
                        : t("agent.releases.previous")}
                    </Badge>
                  );
                  return (
                    <TableRow key={item.id} data-active={active}>
                      <TableCell className="whitespace-normal py-2">
                        <div className="flex min-w-0 flex-col gap-[var(--werft-row-line-gap)]">
                          <Text
                            as="span"
                            weight="medium"
                            className="tabular-nums wrap-anywhere"
                          >
                            {time === undefined ? (
                              name
                            ) : (
                              <>
                                {day}_<wbr />
                                {time}
                              </>
                            )}
                          </Text>
                          {changes}
                          <InstructionsNote release={item} />
                          {/* A phone drops the status, period and maker columns. */}
                          <span className="flex md:hidden">{status}</span>
                          <dl className="m-0 flex flex-col gap-[var(--werft-row-line-gap)] text-caption md:hidden">
                            {(
                              [
                                [
                                  "agent.releases.colActivated",
                                  listedActivated,
                                ],
                                ["agent.releases.colBy", by],
                              ] as const
                            ).map(([key, value]) => (
                              <div
                                key={key}
                                className="flex min-w-0 flex-wrap gap-x-2"
                              >
                                <dt className="text-muted-foreground">
                                  {t(key)}
                                </dt>
                                <dd className="m-0 min-w-0 tabular-nums">
                                  {value}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      </TableCell>
                      <TableCell className="max-md:hidden">{status}</TableCell>
                      <TableCell className="whitespace-normal tabular-nums max-md:hidden">
                        {activated}
                      </TableCell>
                      <TableCell className="whitespace-normal wrap-anywhere max-md:hidden">
                        {by}
                      </TableCell>
                      <TableCell variant="actions">
                        {active || !manages ? null : (
                          <RowAction
                            disabled={activating !== undefined}
                            aria-label={t("agent.releases.rollbackFor", {
                              release: label,
                            })}
                            onClick={() => setConfirming(item)}
                          >
                            {activating === item.id
                              ? t("agent.releases.rollingBack")
                              : t("agent.releases.rollback")}
                          </RowAction>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </div>
      <RollbackConfirm
        release={confirming}
        onClose={() => setConfirming(null)}
        onActivate={onActivate}
      />
    </Section>
  );
}

/** The question a rollback asks first. Null `release` keeps it closed. */
function RollbackConfirm({
  release,
  onClose,
  onActivate,
}: {
  readonly release: AgentRelease | null;
  readonly onClose: () => void;
  readonly onActivate: (release: AgentRelease) => void;
}) {
  const { t } = useI18n();
  return (
    <ConfirmDialog
      open={release !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("agent.rollback.title", { release: release?.label ?? "" })}
      consequence={
        <RollbackConsequence
          t={t}
          preview={release ? rollbackPreview(release) : null}
        />
      }
      confirmLabel={t("agent.releases.rollback")}
      cancelLabel={t("common.cancel")}
      onConfirm={() => {
        if (release) onActivate(release);
        onClose();
      }}
    />
  );
}

function RollbackConsequence({
  t,
  preview,
}: {
  readonly t: Translate;
  readonly preview: RollbackPreview | null;
}) {
  return (
    <span className="flex flex-col gap-2">
      <span>{t("agent.rollback.content")}</span>
      {preview ? (
        <span data-slot="rollback-connection">
          {t("agent.rollback.connection", { connection: preview.connection })}
        </span>
      ) : null}
      <span>{t("agent.rollback.settingsKept")}</span>
      <span>{t("agent.rollback.mayRefuse")}</span>
    </span>
  );
}
