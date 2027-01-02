// What a settings file's lines say in words: a setting's name and value, and
// why an entry is left out.
import type {
  EgressEntryMethod,
  GitHubPackagesAllowEntry,
  RepositoryCeiling,
  SettingsPlan,
  SettingsTodoItem,
  WebSearchDomains,
} from "@werft-ai/contracts";
import { type NumberValue, type SettingId, VALUES } from "@werft-ai/react";
import {
  isMessageKey,
  type MessageKey,
  type Translate,
  useI18n,
} from "../i18n/i18n.tsx";
import { isLimit } from "../menu/setting-places.ts";
import {
  useValueText as useLimitValueText,
  useNumberText,
} from "./limit-row.tsx";
import { allowedText } from "./network-access-rules.tsx";

export type PlanAdd = SettingsPlan["add"][number];
export type PlanKeep = SettingsPlan["keep"][number];
export type PlanLeave = SettingsPlan["leave"][number];
export type PlanLine = PlanAdd | PlanKeep | PlanLeave;

const FEATURES = {
  workflows: "github.feature.workflows",
  actions: "github.feature.actions",
  checks: "github.permissions.name.checks",
  issues: "github.permissions.name.issues",
  review: "github.feature.review",
  merge: "github.feature.merge",
} as const satisfies Record<string, MessageKey>;

const own = <T extends object>(of: T, id: string): id is keyof T & string =>
  Object.hasOwn(of, id);

/** Named by its section on its screen, which a line here has to say itself. */
const LIFETIMES = [
  "web_session_max_days",
  "personal_key_max_days",
  "agent_key_max_days",
];

function settingName(t: Translate, id: string): string {
  const here = `settingsTransfer.name.${id}`;
  if (isMessageKey(here)) return t(here);
  const key = `setting.${id}.name`;
  // One a newer version named: its id is all there is to say.
  if (!isMessageKey(key)) return id;
  return LIFETIMES.includes(id)
    ? t("settingsTransfer.name.lifetime", { kind: t(key) })
    : t(key);
}

/** A setting's value as its own screen says it. */
function useSettingValueText() {
  const { t } = useI18n();
  const limitText = useLimitValueText();
  const numberText = useNumberText();
  return (id: string, value: unknown): string => {
    // Every address, not how many: importing it opens them.
    if (id === "packages_redirect_hosts")
      return (value as string[]).join(", ") || t("limits.none");
    if (isLimit(id)) return limitText(id, value);
    if (!own(VALUES, id)) return "—";
    const rule = VALUES[id];
    if (rule.kind === "switch")
      return t(value === true ? "limits.switch.on" : "limits.switch.off");
    if (rule.kind === "number")
      return value === null
        ? t(
            id === "output_retention_days"
              ? "setting.output_retention_days.never"
              : "credentialLifetimes.noMaximum",
          )
        : numberText(rule as NumberValue, value as number);
    return otherText(t, id, value);
  };
}

function otherText(t: Translate, id: SettingId, value: unknown): string {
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
    default:
      return "—";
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
      : [line.address ?? "—", apiText(line), opens(line)]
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
} as const satisfies Record<string, MessageKey>;

const REASONS = {
  same_repository: "settingsTransfer.why.same_repository",
  missing_ref: "settingsTransfer.why.missing_ref",
  not_allowed: "settingsTransfer.why.not_allowed",
  private_address: "settingsTransfer.why.private_address",
  bad_address: "settingsTransfer.why.bad_address",
  bad_name: "settingsTransfer.why.bad_name",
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
