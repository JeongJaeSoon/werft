// What a settings file's lines say in words: a setting's name and value, and
// why an entry is left out.
import type {
  EgressEntryMethod,
  GitHubPackagesAllowEntry,
  MaskingRuleFile,
  RepositoryCeiling,
  SettingsPlan,
  SettingsTodoItem,
  WebSearchDomains,
} from "@werft-ai/contracts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";
import { useValueText as useLimitValueText } from "./execution-limits.tsx";
import { LIMITS, type LimitName } from "./execution-limits-data.ts";
import { allowedText } from "./network-access-rules.tsx";

export type PlanAdd = SettingsPlan["add"][number];
export type PlanKeep = SettingsPlan["keep"][number];
export type PlanLeave = SettingsPlan["leave"][number];
export type PlanLine = PlanAdd | PlanKeep | PlanLeave;

/** A setting that is on or off. */
const SWITCHES = {
  web_search: "workspace.webSearch",
  public_web_read: "publicWebRead.title",
  new_agent_packages: "newAgentPackages.label",
  web_fetch_preflight: "workspace.webFetchLabel",
  personal_mcp_review_all: "workspace.personalReviewLabel",
  channel_search: "workspace.channelSearchLabel",
  shared_channel_calls: "settingsTransfer.name.shared_channel_calls",
  shared_channel_tools: "settingsTransfer.name.shared_channel_tools",
  shared_channel_files: "settingsTransfer.name.shared_channel_files",
  audit_slack_text_hidden: "settingsTransfer.name.audit_slack_text_hidden",
} as const satisfies Record<string, MessageKey>;

const NUMBERS = {
  channel_history_days: ["day", "workspace.channelReadingDays"],
  channel_history_posts: ["count", "workspace.channelReadingPosts"],
  audit_retention_days: ["day", "settingsTransfer.name.audit_retention_days"],
  pending_request_park_after_sec: [
    "sec",
    "settingsTransfer.name.pending_request_park_after_sec",
  ],
  parked_request_ttl_sec: [
    "sec",
    "settingsTransfer.name.parked_request_ttl_sec",
  ],
  slack_events_global_per_minute: [
    "count",
    "settingsTransfer.name.slack_events_global_per_minute",
  ],
  slack_events_agent_per_minute: [
    "count",
    "settingsTransfer.name.slack_events_agent_per_minute",
  ],
  slack_events_bot_per_minute: [
    "count",
    "settingsTransfer.name.slack_events_bot_per_minute",
  ],
  task_proposal_open_sec: [
    "sec",
    "settingsTransfer.name.task_proposal_open_sec",
  ],
  task_proposals_closed_per_pass: [
    "count",
    "settingsTransfer.name.task_proposals_closed_per_pass",
  ],
} as const satisfies Record<
  string,
  readonly ["day" | "sec" | "count", MessageKey]
>;

/** How long a sign-in or a key lasts; null for no maximum. */
const LIFETIMES = {
  web_session_max_days: "credentialLifetimes.kind.web_session_max_days",
  personal_key_max_days: "credentialLifetimes.kind.personal_key_max_days",
  agent_key_max_days: "credentialLifetimes.kind.agent_key_max_days",
  operator_key_max_days: "settingsTransfer.name.operator_key_max_days",
  org_admin_key_max_days: "credentialLifetimes.kind.org_admin_key_max_days",
} as const satisfies Record<string, MessageKey>;

const OTHERS = {
  web_search_domains: "workspace.webSearchDomains",
  achievement_judge: "achievementRules.judge.title",
  memory_ceiling: "memoryAccess.ceiling.title",
  github_ceiling: "github.ceiling.title",
  github_repository_ceiling: "settingsTransfer.name.github_repository_ceiling",
  github_packages_allowlist: "settingsTransfer.name.github_packages_allowlist",
} as const satisfies Record<string, MessageKey>;

const LIMIT_BY_ID: ReadonlyMap<string, LimitName> = new Map(
  Object.entries(LIMITS).map(([name, { key }]) => [key, name as LimitName]),
);

const FEATURES = {
  workflows: "github.feature.workflows",
  actions: "github.feature.actions",
  checks: "github.permissions.name.checks",
  issues: "github.permissions.name.issues",
  review: "github.feature.review",
  merge: "github.feature.merge",
} as const satisfies Record<string, MessageKey>;

/** Every setting this screen has words for. A test keeps it to what moves. */
export const NAMED_SETTINGS: readonly string[] = [
  ...Object.keys({ ...SWITCHES, ...NUMBERS, ...LIFETIMES, ...OTHERS }),
  ...LIMIT_BY_ID.keys(),
];

const own = <T extends object>(of: T, id: string): id is keyof T & string =>
  Object.hasOwn(of, id);

function settingName(t: Translate, id: string): string {
  if (own(SWITCHES, id)) return t(SWITCHES[id]);
  if (own(NUMBERS, id)) return t(NUMBERS[id][1]);
  if (own(LIFETIMES, id))
    return t("settingsTransfer.name.lifetime", { kind: t(LIFETIMES[id]) });
  if (own(OTHERS, id)) return t(OTHERS[id]);
  const limit = LIMIT_BY_ID.get(id);
  // One a newer version named: its id is all there is to say.
  return limit === undefined ? id : t(`limits.${limit}.title`);
}

const secondsIn = (value: number) =>
  (
    [
      ["day", 86_400],
      ["hour", 3600],
      ["min", 60],
    ] as const
  ).find(([, size]) => value % size === 0) ?? (["sec", 1] as const);

/** A setting's value as its own screen says it. */
function useSettingValueText() {
  const { t, locale } = useI18n();
  const limitText = useLimitValueText();
  const number = new Intl.NumberFormat(locale);
  return (id: string, value: unknown): string => {
    if (own(SWITCHES, id))
      return t(value === true ? "limits.switch.on" : "limits.switch.off");
    if (own(NUMBERS, id)) {
      const unit = NUMBERS[id][0];
      const count = value as number;
      if (unit === "count")
        return t("settingsTransfer.value.count", {
          value: number.format(count),
        });
      const [name, size] =
        unit === "sec" ? secondsIn(count) : (["day", 1] as const);
      return t(`limits.unit.${name}`, { value: number.format(count / size) });
    }
    if (own(LIFETIMES, id))
      return value === null
        ? t("credentialLifetimes.noMaximum")
        : t("credentialLifetimes.days", {
            days: number.format(value as number),
          });
    // Every address, not how many: importing it opens them.
    if (id === "packages_redirect_hosts")
      return (value as string[]).join(", ") || t("limits.none");
    if (own(OTHERS, id)) return otherText(t, id, value);
    const limit = LIMIT_BY_ID.get(id);
    return limit === undefined ? "—" : limitText(limit, value);
  };
}

function otherText(
  t: Translate,
  id: keyof typeof OTHERS,
  value: unknown,
): string {
  switch (id) {
    case "web_search_domains": {
      const list = value as WebSearchDomains | null;
      return list === null
        ? t("limits.none")
        : `${t(`networkAccess.block.kind.${list.kind}`)}: ${list.domains.join(", ")}`;
    }
    case "achievement_judge":
      return (
        (value as { connection_id: string | null }).connection_id ??
        t("limits.none")
      );
    case "memory_ceiling":
      return t(
        `memoryAccess.value.${value as "off" | "read_only" | "read_write"}`,
      );
    case "github_ceiling": {
      const on = value as Record<string, boolean>;
      return (
        Object.entries(FEATURES)
          .flatMap(([feature, name]) => (on[feature] ? [t(name)] : []))
          .join(", ") || t("limits.none")
      );
    }
    case "github_repository_ceiling": {
      const ceiling = value as RepositoryCeiling | null;
      return (
        [
          ...(ceiling?.github_app_repositories === "installed"
            ? [t("settingsTransfer.value.installed")]
            : []),
          ...(ceiling?.repository_ids ?? []),
        ].join(", ") || t("limits.none")
      );
    }
    case "github_packages_allowlist":
      return (
        (value as GitHubPackagesAllowEntry[])
          .map(
            ({ registry, owner, name, repository_id }) =>
              `${registry} ${owner}/${name}${repository_id === null ? "" : ` (${repository_id})`}`,
          )
          .join(", ") || t("limits.none")
      );
  }
}

type Rules = {
  /** An address's; an API connection only allows. */
  readonly kind?: "allow" | "block";
  readonly methods: [EgressEntryMethod, ...EgressEntryMethod[]];
  readonly path_patterns: string[];
};

/** Every method named reads as all of them. */
const ALL_METHODS = 7;

/** Where a repository's App signs in, when its own address does not say it. */
export function useApiAddressText() {
  const { t } = useI18n();
  return ({ api_address: api }: Pick<SettingsTodoItem, "api_address">) =>
    api === undefined
      ? null
      : t("settingsTransfer.value.api", {
          address:
            api.network === "private"
              ? `${api.address} (${t("settingsTransfer.note.private_address")})`
              : api.address,
        });
}

/** A line's name, and what the file says of it, in the reader's words. */
export function useLineText() {
  const { t } = useI18n();
  const valueText = useSettingValueText();
  const apiText = useApiAddressText();
  const name = (line: PlanLine): string => {
    if (line.kind === "setting") return settingName(t, line.id);
    if (line.kind === "egress")
      return t(
        `settingsTransfer.egress.${(line.value as Rules).kind ?? "allow"}`,
      );
    return line.id;
  };
  /** What it lets through beside where it points, or null. */
  const opens = (line: PlanLine): string | null => {
    if (line.kind === "mcp_server") {
      const { allowed_tools: tools } = line.value as {
        readonly allowed_tools: readonly string[];
      };
      return tools.length === 0
        ? null
        : t("settingsTransfer.value.tools", { tools: tools.join(", ") });
    }
    if (line.kind === "masking_rule") {
      const { regex, blocks_push } = line.value as MaskingRuleFile;
      return blocks_push
        ? t("settingsTransfer.value.masking_push", { regex })
        : regex;
    }
    if (line.kind !== "egress" && line.kind !== "api_connection") return null;
    const { kind, methods, path_patterns } = line.value as Rules;
    return kind === "block"
      ? null
      : allowedText(t, {
          methods: methods.length === ALL_METHODS ? null : methods,
          path_patterns,
        });
  };
  const value = (line: PlanLine): string =>
    line.kind === "setting"
      ? valueText(line.id, line.value)
      : [
          line.address ?? (line.kind === "masking_rule" ? null : "—"),
          apiText(line),
          opens(line),
        ]
          .filter((part) => part !== null)
          .join(" · ");
  /** What is here now; null when the reader may not see it. */
  const now = (line: PlanLine): string | null =>
    line.now === undefined ? null : valueText(line.id, line.now);
  return { name, value, now };
}

const FIELDS = {
  address: "settingsTransfer.field.address",
  auth: "settingsTransfer.field.auth",
  value: "settingsTransfer.field.value",
  branch: "settingsTransfer.field.branch",
  methods: "settingsTransfer.field.methods",
  paths: "settingsTransfer.field.paths",
  regex: "settingsTransfer.field.regex",
  blocks_push: "settingsTransfer.field.blocks_push",
} as const satisfies Record<string, MessageKey>;

const REASONS = {
  same_repository: "settingsTransfer.why.same_repository",
  missing_ref: "settingsTransfer.why.missing_ref",
  not_allowed: "settingsTransfer.why.not_allowed",
  private_address: "settingsTransfer.why.private_address",
  bad_address: "settingsTransfer.why.bad_address",
  bad_name: "settingsTransfer.why.bad_name",
  bad_rule: "settingsTransfer.why.bad_rule",
  object_store_disabled: "settingsTransfer.why.object_store_disabled",
  unknown_time_zone: "settingsTransfer.why.unknown_time_zone",
  unknown: "settingsTransfer.why.unknown",
} as const satisfies Record<
  Exclude<PlanLeave["reason"], "different">,
  MessageKey
>;

/** One of these says the whole reason by itself. */
const WHOLE = {
  key: "settingsTransfer.why.kept_key",
  env_name: "settingsTransfer.why.env_name",
  kind: "settingsTransfer.why.opposite",
} as const satisfies Record<string, MessageKey>;

export function whyText(t: Translate, line: PlanLeave): string {
  if (line.reason === "not_allowed" && line.primary_owner)
    return t("settingsTransfer.why.primary_owner");
  if (line.reason !== "different") return t(REASONS[line.reason]);
  const whole = line.fields.find((field) => own(WHOLE, field));
  if (whole !== undefined) return t(WHOLE[whole as keyof typeof WHOLE]);
  return t("settingsTransfer.why.different", {
    fields: line.fields
      .map((field) => (own(FIELDS, field) ? t(FIELDS[field]) : field))
      .join(", "),
  });
}
