import type { RepositoryUpdateState } from "@werft-ai/contracts/package-security";
import {
  Badge,
  formatTableDateTime,
  type StatusDotStatus,
  StatusText,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { browserZone } from "./agent-detail/routine-form.tsx";
import { scheduleWords, weekdayName } from "./agent-detail/routines.tsx";
import type {
  PackageBlock,
  RepositoryUpdate,
} from "./package-security-data.ts";

type Locale = ReturnType<typeof useI18n>["locale"];

/** A day to come, or one long past: "12월 31일". */
export const dateOf = (at: string | number, locale: Locale) =>
  formatTableDateTime(new Date(at), locale, { dateAlone: true });

const REGISTRY: Readonly<Record<string, string>> = {
  npm: "npm",
  pypi: "PyPI",
  rubygems: "RubyGems",
  go: "Go",
  crates: "crates.io",
  maven: "Maven",
};
export const registryName = (id: string) =>
  Object.hasOwn(REGISTRY, id) ? REGISTRY[id] : id;

/** The name, and the version after it in grey, wherever a package is named. */
export function PackageName({
  name,
  version,
}: {
  readonly name: string;
  readonly version?: string | undefined;
}) {
  const { t } = useI18n();
  return (
    <>
      {name}
      {version === undefined ? null : (
        <span className="font-normal text-subtle-foreground">
          {" "}
          {version === "*" ? t("packageSecurity.everyVersion") : version}
        </span>
      )}
    </>
  );
}

/** "2.3.0 → 2.3.2", or the fixed version alone where Dependabot names no other. */
export const versionChange = ({
  version,
  fixed,
}: RepositoryUpdate["packages"][number]) =>
  version ? `${version} → ${fixed}` : `→ ${fixed}`;

export function MaliciousBadge() {
  const { t } = useI18n();
  return <Badge variant="red">{t("packageSecurity.malicious")}</Badge>;
}

export function SeverityBadge({
  severity,
}: {
  readonly severity: "critical" | "high";
}) {
  const { t } = useI18n();
  return severity === "critical" ? (
    <Badge variant="red">{t("packageSecurity.critical")}</Badge>
  ) : (
    <Badge variant="amber">{t("packageSecurity.high")}</Badge>
  );
}

/** The gravest of a repository's packages, which the server lists first. */
export function WorstBadge({ row }: { readonly row: RepositoryUpdate }) {
  const worst = row.packages[0];
  return worst === undefined ? null : (
    <SeverityBadge severity={worst.severity} />
  );
}

const STATE = {
  failed: ["packageSecurity.state.failed", "failed"],
  needed: ["packageSecurity.state.needed", "wait"],
  checks_failing: ["packageSecurity.state.checks_failing", "failed"],
  in_progress: ["packageSecurity.state.in_progress", "run"],
  in_review: ["packageSecurity.state.in_review", "wait"],
  unknown: ["packageSecurity.state.unknown", "wait"],
  none: ["packageSecurity.state.none", "idle"],
} as const satisfies Record<
  RepositoryUpdateState,
  readonly [MessageKey, StatusDotStatus]
>;

/** A state, and in grey what goes with it. */
function StateWords({
  dot,
  label,
  more,
}: {
  readonly dot: StatusDotStatus;
  readonly label: string;
  readonly more?: ReactNode;
}) {
  return (
    <>
      <StatusText status={dot}>{label}</StatusText>
      {more ? " " : null}
      {more ? (
        <span className="text-subtle-foreground md:inline-block">{more}</span>
      ) : null}
    </>
  );
}

export function UpdateState({
  row,
  pullRequest = true,
}: {
  readonly row: RepositoryUpdate;
  /** Off where the pull request is a link beside it. */
  readonly pullRequest?: boolean;
}) {
  const { t, locale } = useI18n();
  const [label, dot] = STATE[row.state];
  const more = [
    pullRequest && row.pull_request ? `PR #${row.pull_request.number}` : null,
    row.last_checked_at &&
      t("packageSecurity.lastChecked", {
        date: dateOf(row.last_checked_at, locale),
      }),
    // `unknown` says as much already.
    row.lockfiles_unread &&
      row.state !== "unknown" &&
      t("packageSecurity.lockfilesUnread"),
  ].filter(Boolean);
  return <StateWords dot={dot} label={t(label)} more={more.join(" · ")} />;
}

export function BlockState({ row }: { readonly row: PackageBlock }) {
  const { t, locale } = useI18n();
  return row.allowance ? (
    <StateWords
      dot="wait"
      label={t("packageSecurity.state.allowed")}
      more={t("packageSecurity.until", {
        date: dateOf(row.allowance.expires_at, locale),
      })}
    />
  ) : (
    <StateWords dot="idle" label={t("packageSecurity.state.blocked")} />
  );
}

/** Why a version was refused: what says it is malware, or the day it opens. */
export function blockReason(t: Translate, locale: Locale, row: PackageBlock) {
  const [reason, more] =
    row.reason === "known_malware"
      ? [t("packageSecurity.reason.malware"), row.advisory_id]
      : [
          t("packageSecurity.reason.tooNew"),
          row.available_at &&
            t("packageSecurity.reason.openFrom", {
              date: dateOf(row.available_at, locale),
            }),
        ];
  return more ? `${reason} · ${more}` : reason;
}

/** How far a zone's clocks stand from UTC now: "GMT+09:00". */
const offsetOf = (timeZone: string) =>
  new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "longOffset" })
    .formatToParts()
    .find(({ type }) => type === "timeZoneName")?.value;

/** When a repository is updated on its own, or that it is not. */
export function automaticWords(
  t: Translate,
  locale: Locale,
  automatic: RepositoryUpdate["automatic"],
): string {
  if (!automatic?.on) return t("packageSecurity.off");
  const { schedule, time_zone: zone } = automatic;
  const [day, ...others] = schedule.kind === "weekly" ? schedule.days : [];
  const words =
    schedule.kind === "weekly" && day !== undefined && others.length === 0
      ? t("packageSecurity.weekly", {
          day: weekdayName(locale, day, "long"),
          time: schedule.time,
        })
      : scheduleWords(t, locale, schedule);
  return offsetOf(zone) === offsetOf(browserZone())
    ? words
    : t("agent.routines.schedule.zone", { schedule: words, zone });
}
