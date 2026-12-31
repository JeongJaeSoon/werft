import type { ApiError } from "@werft-ai/client";
import type {
  EgressDenialReason,
  EgressDenialSummary,
  EgressDestination,
  EgressEntryMethod,
  EgressLogDenied,
} from "@werft-ai/contracts";
import {
  Checkbox,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Link,
  RadioGroup,
  RadioGroupItem,
  Text,
  Textarea,
} from "@werft-ai/ui";
import { ChevronRight } from "lucide-react";
import { useId } from "react";
import { docsSiteUrl } from "../docs-site.ts";
import { type MessageKey, type Translate, useI18n } from "../i18n/i18n.tsx";

/** In the order the API keeps them. */
export const ENTRY_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const satisfies readonly EgressEntryMethod[];
export const READ_ONLY: readonly EgressEntryMethod[] = [
  "GET",
  "HEAD",
  "OPTIONS",
];

export type MethodChoice = "read_only" | "all" | "custom";

export type RulesDraft = {
  readonly choice: MethodChoice;
  readonly custom: readonly EgressEntryMethod[];
  /** One pattern a line, as typed. */
  readonly patterns: string;
};

/** Where a new allowed address starts, advanced closed or not. */
export const NEW_ENTRY_RULES: RulesDraft = {
  choice: "read_only",
  custom: [],
  patterns: "",
};

/**
 * Where allowing a refused address starts: the methods its askers were
 * refused, picked ahead as a row of their own beside the address's rows,
 * else read-only. The proxy keeps a method as it read it, so it is raised to
 * upper case first; one outside the seven cannot be picked.
 */
export function allowRequestRules(
  agents: readonly {
    readonly denied_methods?: readonly string[] | undefined;
  }[],
): RulesDraft {
  const refused = ENTRY_METHODS.filter((method) =>
    agents.some((agent) =>
      agent.denied_methods?.some((read) => asciiUpper(read) === method),
    ),
  );
  return refused.length === 0
    ? NEW_ENTRY_RULES
    : { choice: "custom", custom: refused, patterns: "" };
}

// toUpperCase would turn some other letters into one of the seven (ſ to S).
const asciiUpper = (text: string) =>
  text.replace(/[a-z]/g, (letter) => letter.toUpperCase());

/**
 * The body's `methods` and `path_patterns`, or null when custom picks no
 * method. All methods names all seven: the api opens read only when
 * `methods` is left out.
 */
export function rulesBody(draft: RulesDraft): {
  methods?: EgressEntryMethod[];
  path_patterns?: string[];
} | null {
  const patterns = patternsOf(draft.patterns);
  const paths = patterns.length === 0 ? {} : { path_patterns: patterns };
  const methods =
    draft.choice === "all"
      ? [...ENTRY_METHODS]
      : draft.choice === "read_only"
        ? [...READ_ONLY]
        : ENTRY_METHODS.filter((method) => draft.custom.includes(method));
  return methods.length === 0 ? null : { methods, ...paths };
}

const patternsOf = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** Whether the proxy will read the address's HTTPS: methods or paths named. */
export const inspects = (draft: RulesDraft) =>
  draft.choice !== "all" || patternsOf(draft.patterns).length > 0;

/**
 * Whether the text is an IP address, IPv6 with or without brackets. The API
 * signs no certificate for an address, so the proxy cannot read its HTTPS.
 */
export function isIpHost(text: string): boolean {
  const host =
    text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  const octets = host.split(".");
  if (octets.length === 4)
    return octets.every((octet) => /^\d{1,3}$/.test(octet) && +octet <= 255);
  return /^[0-9a-f:.]+$/i.test(host) && host.split(":").length > 2;
}

const CHOICES = {
  read_only: "networkAccess.rules.read_only",
  all: "networkAccess.rules.all",
  custom: "networkAccess.rules.custom",
} as const satisfies Record<MethodChoice, MessageKey>;
const HINTS = {
  read_only: "networkAccess.rules.read_onlyHint",
  all: "networkAccess.rules.allHint",
  custom: "networkAccess.rules.customHint",
} as const satisfies Record<MethodChoice, MessageKey>;

/**
 * The advanced part of an allowed address: which methods, and with `paths`
 * the path patterns. Closed, it still holds the choice it shows.
 */
export function RulesFields({
  draft,
  onChange,
  paths,
  invalid,
}: {
  readonly draft: RulesDraft;
  readonly onChange: (draft: RulesDraft) => void;
  readonly paths: boolean;
  /** Custom with no method picked: the save was stopped. */
  readonly invalid: boolean;
}) {
  const { t } = useI18n();
  const legendId = useId();
  const patternsId = useId();
  return (
    <details className="group flex flex-col">
      <summary className="flex min-h-7 w-fit max-lg:min-h-11 cursor-pointer list-none items-center gap-2 rounded-control [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <Text as="span" weight="medium">
          {t("networkAccess.rules.advanced", {
            choice:
              draft.choice === "custom" && draft.custom.length > 0
                ? t("networkAccess.rules.customPicked", {
                    methods: ENTRY_METHODS.filter((method) =>
                      draft.custom.includes(method),
                    ).join(", "),
                  })
                : t(CHOICES[draft.choice]),
          })}
        </Text>
      </summary>
      <div className="flex flex-col gap-3 pt-2">
        <FieldSet>
          <FieldLegend id={legendId} variant="label">
            {t("networkAccess.rules.methods")}
          </FieldLegend>
          <RadioGroup
            aria-labelledby={legendId}
            value={draft.choice}
            onValueChange={(value) =>
              onChange({ ...draft, choice: value as MethodChoice })
            }
          >
            {(Object.keys(CHOICES) as MethodChoice[]).map((choice) => (
              <Choice key={choice} choice={choice} hint={HINTS[choice]} />
            ))}
          </RadioGroup>
          {draft.choice === "custom" ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2 ps-6">
              {ENTRY_METHODS.map((method) => (
                <Field key={method} orientation="horizontal">
                  <Checkbox
                    checked={draft.custom.includes(method)}
                    aria-invalid={invalid || undefined}
                    onCheckedChange={(on) =>
                      onChange({
                        ...draft,
                        custom:
                          on === true
                            ? [...draft.custom, method]
                            : draft.custom.filter((m) => m !== method),
                      })
                    }
                  />
                  <FieldLabel className="font-normal">{method}</FieldLabel>
                </Field>
              ))}
            </div>
          ) : null}
          {invalid ? (
            <FieldError>{t("networkAccess.rules.customEmpty")}</FieldError>
          ) : null}
        </FieldSet>
        {paths ? (
          <Field>
            <FieldLabel htmlFor={patternsId}>
              {t("networkAccess.rules.paths")}
            </FieldLabel>
            <Textarea
              id={patternsId}
              value={draft.patterns}
              onChange={(event) =>
                onChange({ ...draft, patterns: event.currentTarget.value })
              }
              autoComplete="off"
              spellCheck={false}
              placeholder="^/api/"
            />
            <FieldDescription>
              {t("networkAccess.rules.pathsHint")}
            </FieldDescription>
          </Field>
        ) : null}
        {inspects(draft) ? (
          <Text variant="sub">{t("networkAccess.rules.inspected")}</Text>
        ) : null}
      </div>
    </details>
  );
}

/**
 * Narrowing an IP address by method or path saves, but the proxy refuses that
 * address's HTTPS, so it is said before the save; closed advanced or not.
 */
export function IpNarrowedWarning({
  host,
  draft,
}: {
  readonly host: string;
  readonly draft: RulesDraft;
}) {
  const { t } = useI18n();
  return inspects(draft) && isIpHost(host.trim()) ? (
    <FieldError>{t("networkAccess.rules.ipNarrowed")}</FieldError>
  ) : null;
}

export function Choice({
  choice,
  hint,
}: {
  readonly choice: MethodChoice;
  readonly hint: MessageKey;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <Field orientation="horizontal">
      <RadioGroupItem id={id} value={choice} />
      <FieldContent>
        <FieldLabel htmlFor={id}>{t(CHOICES[choice])}</FieldLabel>
        <FieldDescription>{t(hint)}</FieldDescription>
      </FieldContent>
    </Field>
  );
}

type ListedRow = Pick<
  EgressDestination,
  "agent_id" | "host" | "port" | "kind" | "methods" | "path_patterns"
>;

/**
 * Whether a block shuts everything an allow row opens: the same port, its
 * host or a wildcard above it, and every agent the row is for.
 */
export function blockedOver(
  row: Pick<ListedRow, "agent_id" | "host" | "port">,
  rows: readonly ListedRow[],
): boolean {
  return rows.some(
    (other) =>
      other.kind === "block" &&
      other.port === row.port &&
      (other.host === row.host ||
        (other.host.startsWith("*.") &&
          row.host.endsWith(other.host.slice(1)))) &&
      (other.agent_id === null || other.agent_id === row.agent_id),
  );
}

export const narrowedRow = (
  row: Pick<ListedRow, "methods" | "path_patterns">,
) => (row.methods ?? null) !== null || (row.path_patterns ?? []).length > 0;

/**
 * Whether a narrowed row narrows nothing: a request passes when one row
 * allows it, so a row of the same host:port open to every method and path,
 * for every agent the narrowed row is for, lets all through. `oneAgent`: the
 * rows are those of one agent, so each of them is for it.
 */
export function narrowsNothing(
  row: ListedRow,
  rows: readonly ListedRow[],
  oneAgent: boolean,
): boolean {
  return (
    narrowedRow(row) &&
    rows.some(
      (other) =>
        other.kind !== "block" &&
        !narrowedRow(other) &&
        other.host === row.host &&
        other.port === row.port &&
        (oneAgent ||
          other.agent_id === null ||
          other.agent_id === row.agent_id),
    )
  );
}

const isReadOnly = (methods: readonly EgressEntryMethod[]) =>
  methods.length === READ_ONLY.length &&
  READ_ONLY.every((method) => methods.includes(method));

/** The requests a row lets through, short enough for a table's cell. */
export function allowedText(
  t: Translate,
  row: Partial<Pick<EgressDestination, "kind" | "methods" | "path_patterns">>,
): string {
  if (row.kind === "block") return t("networkAccess.table.none");
  const methods = row.methods ?? null;
  const named =
    methods === null
      ? t("networkAccess.table.all")
      : isReadOnly(methods)
        ? t("networkAccess.table.readOnly")
        : methods.join(", ");
  return [named, ...(row.path_patterns ?? [])].join(" · ");
}

/**
 * What an allowed row is narrowed to, and that Werft reads it; nothing for a
 * row open to every method and path, or one from an api without the fields.
 */
export function RulesLine({
  row,
  unnarrowed,
}: {
  readonly row: Pick<EgressDestination, "methods" | "path_patterns">;
  /** Another row lets every request through: see `narrowsNothing`. */
  readonly unnarrowed: boolean;
}) {
  const { t } = useI18n();
  const methods = row.methods ?? null;
  const patterns = row.path_patterns ?? [];
  if (methods === null && patterns.length === 0) return null;
  const named =
    methods === null
      ? t("networkAccess.rules.line.all")
      : isReadOnly(methods)
        ? t("networkAccess.rules.line.read_only")
        : t("networkAccess.rules.line.methods", {
            methods: methods.join(", "),
          });
  return (
    <>
      <Text as="span" variant="meta" className="wrap-anywhere">
        {patterns.length === 0
          ? named
          : `${named} · ${t("networkAccess.rules.line.paths", { patterns: patterns.join(", ") })}`}
      </Text>
      <Text as="span" variant="meta">
        {t("networkAccess.rules.inspected")}
      </Text>
      {unnarrowed ? (
        <Text as="span" variant="sub" className="text-foreground">
          {t("networkAccess.rules.line.unnarrowed")}
        </Text>
      ) : null}
    </>
  );
}

const REASONS = {
  not_listed: "networkAccess.denied.reason.not_listed",
  blocked: "networkAccess.denied.reason.blocked",
  method: "networkAccess.denied.reason.method",
  path: "networkAccess.denied.reason.path",
  traversal: "networkAccess.denied.reason.traversal",
  rule_error: "networkAccess.denied.reason.rule_error",
  websocket: "networkAccess.denied.reason.websocket",
  tls_handshake_failed: "networkAccess.denied.reason.tls_handshake_failed",
  web_search_off: "networkAccess.denied.reason.web_search_off",
  not_connected: "networkAccess.denied.reason.not_connected",
  foreign_key: "networkAccess.denied.reason.foreign_key",
  keyless: "networkAccess.denied.reason.keyless",
  key_rules: "networkAccess.denied.reason.key_rules",
  look_around: "networkAccess.denied.reason.look_around",
  two_connections: "networkAccess.denied.reason.two_connections",
  place: "networkAccess.denied.reason.place",
  no_key: "networkAccess.denied.reason.no_key",
  key_unusable: "networkAccess.denied.reason.key_unusable",
  github_read_only: "networkAccess.denied.reason.github_read_only",
  github_api_only: "networkAccess.denied.reason.github_api_only",
  github_unavailable: "networkAccess.denied.reason.github_unavailable",
  access_lost: "networkAccess.denied.reason.access_lost",
  budget_spent: "networkAccess.denied.reason.budget_spent",
} as const satisfies Record<EgressDenialReason, MessageKey>;

/**
 * What to do about a refusal that allowing the address does not end; null for
 * one it does. A secret's own limits are told by where the secret is kept.
 */
const FIXES = {
  not_listed: null,
  blocked: null,
  method: null,
  path: null,
  rule_error: null,
  not_connected: null,
  keyless: null,
  key_rules: "networkAccess.denied.fix.key_rules.unknown",
  traversal: "networkAccess.denied.fix.traversal",
  websocket: "networkAccess.denied.fix.websocket",
  tls_handshake_failed: "networkAccess.denied.fix.tls_handshake_failed",
  web_search_off: "networkAccess.denied.fix.web_search_off",
  foreign_key: "networkAccess.denied.fix.foreign_key",
  look_around: "networkAccess.denied.fix.look_around",
  two_connections: "networkAccess.denied.fix.two_connections",
  place: "networkAccess.denied.fix.place",
  no_key: "networkAccess.denied.fix.no_key",
  key_unusable: "networkAccess.denied.fix.no_key",
  github_read_only: "networkAccess.denied.fix.github_read_only",
  github_api_only: "networkAccess.denied.fix.github_api_only",
  github_unavailable: "networkAccess.denied.fix.github_unavailable",
  access_lost: "networkAccess.denied.fix.access_lost",
  budget_spent: "networkAccess.denied.fix.budget_spent",
} as const satisfies Record<EgressDenialReason, MessageKey | null>;

/** By the latest refusal; an older API tells it only where all were alike. */
export function denialFix({
  last_reason,
  reasons = [],
}: {
  readonly last_reason?: EgressDenialReason | null | undefined;
  readonly reasons?: readonly EgressDenialReason[] | undefined;
}): MessageKey | null {
  const why = last_reason ?? (reasons.length === 1 ? reasons[0] : undefined);
  return why !== undefined && Object.hasOwn(FIXES, why) ? FIXES[why] : null;
}

const KEY_RULES_FIX = {
  workspace: "networkAccess.denied.fix.key_rules.workspace",
  agent: "networkAccess.denied.fix.key_rules.agent",
} as const;

/**
 * What to do about a refused address that allowing does not open, as it
 * stands now; null for one that allowing opens.
 */
export function refusedTodo(
  line: Pick<
    EgressLogDenied,
    | "agent_id"
    | "blocked"
    | "last_reason"
    | "notice"
    | "reasons"
    | "secret_levels"
  >,
): MessageKey | null {
  if (line.notice === "credential_route") return "accessLog.notice.credential";
  if (line.notice !== null)
    return line.agent_id === null
      ? "accessLog.notice.packagesNoAgent"
      : "accessLog.notice.packages";
  if (line.blocked) return "networkAccess.block.noRequest";
  const fix = denialFix(line);
  if (fix !== "networkAccess.denied.fix.key_rules.unknown") return fix;
  // Of a secret's own limits, by where the ones that hold it off are kept.
  const [level, ...others] = line.secret_levels;
  if (level === undefined) return null;
  return others.length > 0 ? fix : KEY_RULES_FIX[level];
}

/** A reason from a newer server shows as sent. */
const reasonText = (t: Translate, reason: string) =>
  Object.hasOwn(REASONS, reason)
    ? t(REASONS[reason as keyof typeof REASONS])
    : reason;

/** A recorded host written as an IPv4 or IPv6 address. */
const IP_HOST = /^\d{1,3}(\.\d{1,3}){3}$|:/;

/** Why an address was refused, in words. */
export const denialReasons = (t: Translate, reasons: readonly string[]) =>
  reasons.map((reason) => reasonText(t, reason)).join(", ");

/** What to do about a refused line; a hint this console does not know is left out. */
export function DenialHints({
  line,
}: {
  readonly line: Pick<EgressDenialSummary, "host" | "reasons" | "hints">;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      {line.reasons?.includes("not_listed") && IP_HOST.test(line.host) ? (
        <Text as="span" variant="meta">
          {t("publicWebRead.ipNote")}
        </Text>
      ) : null}
      {line.hints?.includes("git_fetch") ? (
        <Text as="span" variant="sub" className="text-foreground">
          {t("networkAccess.denied.gitFetch")}{" "}
          <Link
            underline="always"
            href={`${docsSiteUrl(locale)}agents/network-access/#git-fetch-only`}
            target="_blank"
            newTabLabel={t("networkAccess.docsNewTab")}
          >
            {t("networkAccess.denied.gitFetchDoc")}
          </Link>
        </Text>
      ) : null}
    </>
  );
}

const PATTERN_PROBLEMS = {
  syntax: "networkAccess.error.pattern.syntax",
  too_long: "networkAccess.error.pattern.too_long",
  repeat_too_large: "networkAccess.error.pattern.repeat_too_large",
  too_complex: "networkAccess.error.pattern.too_complex",
} as const satisfies Record<string, MessageKey>;

/**
 * The words for a refused pattern, naming which one and at which character
 * from what was sent; null for any other refusal.
 */
export function patternRefusal(
  t: Translate,
  error: Pick<ApiError, "details">,
  sent: readonly string[],
): string | null {
  const details = (error.details ?? {}) as Record<string, unknown>;
  if (details.reason_code === "path_patterns_too_long")
    return t("networkAccess.error.path_patterns_too_long", {
      bytes:
        typeof details.bytes === "number"
          ? details.bytes.toLocaleString("en")
          : "?",
    });
  if (details.reason_code !== "path_pattern_invalid") return null;
  const { index, problem, at } = details;
  if (
    typeof index !== "number" ||
    typeof at !== "number" ||
    typeof problem !== "string" ||
    !Object.hasOwn(PATTERN_PROBLEMS, problem)
  )
    return null;
  return t(PATTERN_PROBLEMS[problem as keyof typeof PATTERN_PROBLEMS], {
    index: index + 1,
    at: at + 1,
    pattern: sent[index] ?? "",
  });
}
