import type { SavedSettings } from "@werft-ai/contracts";
import { toolLabel } from "@werft-ai/react/blocks";
import {
  Badge,
  Button,
  Code,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  formatSettingLabel,
  Heading,
  KeyValueList,
  RelativeTime,
  Text,
} from "@werft-ai/ui";
import type { ReactNode } from "react";
import {
  AGENT_CARD_LANGUAGE_VALUES,
  languageLabel,
} from "../../components/agent-card-form.tsx";
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { dialogOf, useOpened } from "../../components/window-steps.tsx";
import { withNodes } from "../../components/with-nodes.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  SETTINGS_AREAS,
  type SettingsArea,
  type SettingsChange,
} from "./settings-changes.ts";

const AREA: Record<SettingsArea, MessageKey> = {
  repositories: "agent.settingsHistory.area.repositories",
  model: "agent.settingsHistory.area.model",
  instructions: "agent.settingsHistory.area.instructions",
  tools: "agent.settingsHistory.area.tools",
  settings: "agent.settingsHistory.area.settings",
  secrets: "agent.settingsHistory.area.secrets",
};

const FIELD: Record<string, MessageKey> = {
  repositories: "agent.settingsHistory.field.repositories",
  model: "agent.settingsHistory.field.model",
  judgmentModel: "agent.settingsHistory.field.judgmentModel",
  agentsMd: "agent.settingsHistory.area.instructions",
  tools: "agent.settingsHistory.field.tools",
  toolPolicy: "agent.settingsHistory.field.toolPolicy",
  connection: "agent.settingsHistory.field.connection",
  actionsAllow: "agent.settingsHistory.field.actionsAllow",
  rules: "agent.settingsHistory.field.rules",
  language: "agent.settingsHistory.field.language",
  card: "agent.settingsHistory.field.card",
};

// The paths saved settings hold, by the names the settings have on their screens.
const PATH: Record<string, MessageKey> = {
  permission_mode: "agent.settingsHistory.field.permissionMode",
  "provider.kind": "agent.settingsHistory.field.providerKind",
  "provider.endpoint": "agent.settingsHistory.field.providerEndpoint",
  "runtime.kind": "agent.settingsHistory.field.runtime",
  "runtime.version": "agent.settingsHistory.field.runtime",
  "project_settings.claude_md": "agent.settingsHistory.field.repositoryFile",
  "tool_policy.default.builtin": "agent.settingsHistory.field.builtinPolicy",
  "tool_policy.default.mcp": "agent.settingsHistory.field.mcpPolicy",
  "github.features.workflows": "agentGitHub.feature.workflows",
  "github.features.checks": "agentGitHub.feature.workflows",
  "github.features.actions": "agentGitHub.feature.actions",
  "github.features.review": "agentGitHub.feature.review",
  "github.features.merge": "agentGitHub.feature.merge",
};

const POLICY: Record<string, MessageKey> = {
  allow: "agent.settingsHistory.policy.allow",
  ask: "agent.settingsHistory.policy.ask",
  deny: "agent.settingsHistory.policy.deny",
};
const SWITCH: Record<string, MessageKey> = {
  true: "agentGitHub.on",
  false: "agentGitHub.off",
};
/** The two modes settings are saved with (`permissionModeOf`). */
const MODE: Record<string, MessageKey> = {
  auto: "agentGitHub.on",
  default: "agentGitHub.off",
};

/** A path no screen names is told apart only as some other setting. */
const labelKey = ({ area, field }: SettingsChange): MessageKey =>
  "key" in field
    ? (FIELD[field.key] ?? "agent.settingsHistory.field.card")
    : (PATH[field.path] ??
      (area === "secrets"
        ? "agent.settingsHistory.field.credential"
        : "agent.settingsHistory.field.card"));

/** A value in the words of its setting; one that is a name stays as it is. */
function valueText(
  t: Translate,
  { field }: SettingsChange,
  value: string,
): string {
  if ("key" in field) {
    const language =
      field.key === "language" &&
      AGENT_CARD_LANGUAGE_VALUES.find((one) => one === value);
    return language ? languageLabel(t, language) : value;
  }
  const words =
    field.path === "permission_mode"
      ? MODE[value]
      : field.path.startsWith("tool_policy.")
        ? POLICY[value]
        : SWITCH[value];
  return words === undefined ? value : t(words);
}

/** One tool's policy, `mcp__docs__search: ask` as stored. */
function policyText(t: Translate, item: string): string {
  const at = item.lastIndexOf(": ");
  const words = POLICY[item.slice(at + 2)];
  return words === undefined
    ? item
    : `${toolLabel(item.slice(0, at))}: ${t(words)}`;
}

// What a missing value means differs by field: no pin is the workspace's range.
const ABSENT: Record<string, MessageKey> = {
  repositories: "agent.settingsHistory.absent.workspaceRepositories",
};

// A badge keeps to one line by default; a long repository name must wrap.
const WRAP = "h-auto min-h-5 max-w-full shrink whitespace-normal wrap-anywhere";

const fieldKey = (change: SettingsChange) =>
  "key" in change.field ? change.field.key : "";

/** The changed areas on one line, the dialog's trigger in the table. */
export function SettingsChangesSummary({
  settings,
  previous,
  changes,
  by,
}: {
  readonly settings: SavedSettings;
  /** Undefined for the agent's first settings. */
  readonly previous: SavedSettings | undefined;
  readonly changes: readonly SettingsChange[];
  readonly by: string;
}) {
  const { t, locale } = useI18n();
  const dialog = dialogOf(useOpened("changes"), settings.id);
  if (previous === undefined)
    return (
      <Text as="span" variant="meta">
        {t("agent.settingsHistory.changesFirst")}
      </Text>
    );
  if (changes.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("agent.settingsHistory.changesNone")}
      </Text>
    );
  const areas = SETTINGS_AREAS.filter((area) =>
    changes.some((change) => change.area === area),
  )
    .map((area) => t(AREA[area]))
    .join(" · ");
  // `??`: an API from before the label omits it mid-rollout.
  const pair = [previous.label ?? "", settings.label ?? ""];
  const before = formatSettingLabel(previous.label, locale, pair);
  const after = formatSettingLabel(settings.label, locale, pair);
  return (
    <Dialog {...dialog}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto min-w-0 justify-start whitespace-normal px-0 text-left text-caption"
        >
          {areas}
        </Button>
      </DialogTrigger>
      <DialogContent
        phone="page"
        backLabel={t("agent.settingsHistory.changesClose")}
        className="max-h-[85vh] overflow-y-auto outline-none sm:max-w-[var(--werft-layout-reading-width)]"
        // The first thing to focus is the time, whose note would open with it.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t("agent.settingsHistory.changesTitle", { settings: after })}
          </DialogTitle>
          <DialogDescription>
            {withNodes(
              (vars) => t("agent.settingsHistory.changesAgainst", vars),
              {
                previous: <Code>{before}</Code>,
                by,
                at: (
                  <RelativeTime value={settings.created_at} locale={locale} />
                ),
              },
            )}
          </DialogDescription>
        </DialogHeader>
        <SettingsChangeList
          changes={changes}
          beforeLabel={before}
          afterLabel={after}
        />
        <DialogFooter closeOnly>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("agent.settingsHistory.changesClose")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Each changed field with its value before and after, by area. */
export function SettingsChangeList({
  changes,
  beforeLabel,
  afterLabel,
}: {
  readonly changes: readonly SettingsChange[];
  readonly beforeLabel: string;
  readonly afterLabel: string;
}) {
  const { t } = useI18n();
  const absent = (change: SettingsChange) =>
    t(ABSENT[fieldKey(change)] ?? "agent.settingsHistory.absent.none");
  const shownValue = (change: SettingsChange): ReactNode => {
    switch (change.kind) {
      case "list": {
        const shown = (item: string) =>
          fieldKey(change) === "toolPolicy" ? policyText(t, item) : item;
        return (
          <div className="flex min-w-0 flex-wrap gap-1">
            {change.added.map((item) => (
              <Badge key={`+${item}`} variant="green" className={WRAP}>
                {t("agent.settingsHistory.added", { item: shown(item) })}
              </Badge>
            ))}
            {change.removed.map((item) => (
              <Badge key={`-${item}`} variant="red" className={WRAP}>
                {t("agent.settingsHistory.removed", { item: shown(item) })}
              </Badge>
            ))}
          </div>
        );
      }
      case "value": {
        const shown = (value: string | null) =>
          value === null ? absent(change) : valueText(t, change, value);
        return (
          <div className="flex min-w-0 flex-wrap items-center gap-x-1">
            {withNodes((vars) => t("agent.settingsHistory.valueChange", vars), {
              before: (
                <Code className="wrap-anywhere">{shown(change.before)}</Code>
              ),
              after: (
                <Code className="wrap-anywhere">{shown(change.after)}</Code>
              ),
            })}
          </div>
        );
      }
      case "text":
        return (
          <RevisionDiff
            before={change.before}
            after={change.after}
            beforeLabel={beforeLabel}
            afterLabel={afterLabel}
          />
        );
      case "changed":
        return (
          <Badge variant="amber">{t("agent.settingsHistory.changed")}</Badge>
        );
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {SETTINGS_AREAS.map((area) => {
        // Two changes with one name and no value to show are one line.
        const told = new Set<MessageKey>();
        const mine = changes.filter((change) => {
          if (change.area !== area) return false;
          if (change.kind !== "changed") return true;
          const label = labelKey(change);
          return !told.has(label) && told.add(label);
        });
        if (mine.length === 0) return null;
        return (
          <section
            key={area}
            aria-label={t(AREA[area])}
            className="flex min-w-0 flex-col gap-2"
          >
            {/* An item of the area's own name heads it already. */}
            {mine.some((one) => t(labelKey(one)) === t(AREA[area])) ? null : (
              <Heading level={3} size="section">
                {t(AREA[area])}
              </Heading>
            )}
            {area === "secrets" ? (
              <Text as="div" variant="meta">
                {t("agent.settingsHistory.secretsHidden")}
              </Text>
            ) : null}
            <KeyValueList
              variant="grid"
              stack="sm"
              items={mine.map((change, index) => ({
                id: `${area}-${index}`,
                label: t(labelKey(change)),
                value: shownValue(change),
              }))}
            />
          </section>
        );
      })}
    </div>
  );
}
