import type { AgentRelease } from "@werft-ai/contracts";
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
import { withNodes } from "../../components/with-nodes.tsx";
import { type MessageKey, type Translate, useI18n } from "../../i18n/i18n.tsx";
import {
  RELEASE_AREAS,
  type ReleaseArea,
  type ReleaseChange,
} from "./release-changes.ts";

const AREA: Record<ReleaseArea, MessageKey> = {
  repositories: "agent.releases.area.repositories",
  model: "agent.releases.area.model",
  instructions: "agent.releases.area.instructions",
  tools: "agent.releases.area.tools",
  settings: "agent.releases.area.settings",
  secrets: "agent.releases.area.secrets",
};

const FIELD: Record<string, MessageKey> = {
  repositories: "agent.releases.field.repositories",
  model: "agent.releases.field.model",
  judgmentModel: "agent.releases.field.judgmentModel",
  agentsMd: "agent.releases.area.instructions",
  tools: "agent.releases.field.tools",
  toolPolicy: "agent.releases.field.toolPolicy",
  connection: "agent.releases.field.connection",
  actionsAllow: "agent.releases.field.actionsAllow",
  rules: "agent.releases.field.rules",
  language: "agent.releases.field.language",
  card: "agent.releases.field.card",
};

// The paths a release holds, by the names the settings have on their screens.
const PATH: Record<string, MessageKey> = {
  permission_mode: "agent.releases.field.permissionMode",
  "provider.kind": "agent.releases.field.providerKind",
  "provider.endpoint": "agent.releases.field.providerEndpoint",
  "runtime.kind": "agent.releases.field.runtime",
  "runtime.version": "agent.releases.field.runtime",
  "project_settings.claude_md": "agent.releases.field.repositoryFile",
  "tool_policy.default.builtin": "agent.releases.field.builtinPolicy",
  "tool_policy.default.mcp": "agent.releases.field.mcpPolicy",
  "github.features.workflows": "agentGitHub.feature.workflows",
  "github.features.checks": "agentGitHub.feature.workflows",
  "github.features.actions": "agentGitHub.feature.actions",
  "github.features.review": "agentGitHub.feature.review",
  "github.features.merge": "agentGitHub.feature.merge",
};

const POLICY: Record<string, MessageKey> = {
  allow: "agent.releases.policy.allow",
  ask: "agent.releases.policy.ask",
  deny: "agent.releases.policy.deny",
};
const SWITCH: Record<string, MessageKey> = {
  true: "agentGitHub.on",
  false: "agentGitHub.off",
};
/** The two modes a release is made with (`permissionModeOf`). */
const MODE: Record<string, MessageKey> = {
  auto: "agentGitHub.on",
  default: "agentGitHub.off",
};

/** A path no screen names is told apart only as some other setting. */
const labelKey = ({ area, field }: ReleaseChange): MessageKey =>
  "key" in field
    ? (FIELD[field.key] ?? "agent.releases.field.card")
    : (PATH[field.path] ??
      (area === "secrets"
        ? "agent.releases.field.credential"
        : "agent.releases.field.card"));

/** A value in the words of its setting; one that is a name stays as it is. */
function valueText(
  t: Translate,
  { field }: ReleaseChange,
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
  const tool = item.slice(0, at).replace(/^mcp__(.+?)__/, "$1 · ");
  return words === undefined ? item : `${tool}: ${t(words)}`;
}

// What a missing value means differs by field: no pin is the workspace's range.
const ABSENT: Record<string, MessageKey> = {
  repositories: "agent.releases.absent.workspaceRepositories",
};

// A badge keeps to one line by default; a long repository name must wrap.
const WRAP = "h-auto min-h-5 max-w-full shrink whitespace-normal wrap-anywhere";

const fieldKey = (change: ReleaseChange) =>
  "key" in change.field ? change.field.key : "";

/** The changed areas on one line, the dialog's trigger in the table. */
export function ReleaseChangesSummary({
  release,
  previous,
  changes,
  by,
}: {
  readonly release: AgentRelease;
  /** Undefined for the agent's first release. */
  readonly previous: AgentRelease | undefined;
  readonly changes: readonly ReleaseChange[];
  readonly by: string;
}) {
  const { t, locale } = useI18n();
  if (previous === undefined)
    return (
      <Text as="span" variant="meta">
        {t("agent.releases.changesFirst")}
      </Text>
    );
  if (changes.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("agent.releases.changesNone")}
      </Text>
    );
  const areas = RELEASE_AREAS.filter((area) =>
    changes.some((change) => change.area === area),
  )
    .map((area) => t(AREA[area]))
    .join(" · ");
  // `??`: an API from before the label omits it mid-rollout.
  const pair = [previous.label ?? "", release.label ?? ""];
  const before = formatSettingLabel(previous.label, locale, pair);
  const after = formatSettingLabel(release.label, locale, pair);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto min-w-0 justify-start whitespace-normal px-0 text-left text-caption"
        >
          {t("agent.releases.changesSummary", { areas })}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[40rem]">
        <DialogHeader>
          <DialogTitle>
            {t("agent.releases.changesTitle", { release: after })}
          </DialogTitle>
          <DialogDescription>
            {withNodes((vars) => t("agent.releases.changesAgainst", vars), {
              previous: <Code>{before}</Code>,
              by,
              at: <RelativeTime value={release.created_at} locale={locale} />,
            })}
          </DialogDescription>
        </DialogHeader>
        <ReleaseChangeList
          changes={changes}
          beforeLabel={before}
          afterLabel={after}
        />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("agent.releases.changesClose")}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Each changed field with its value before and after, by area. */
export function ReleaseChangeList({
  changes,
  beforeLabel,
  afterLabel,
}: {
  readonly changes: readonly ReleaseChange[];
  readonly beforeLabel: string;
  readonly afterLabel: string;
}) {
  const { t } = useI18n();
  const absent = (change: ReleaseChange) =>
    t(ABSENT[fieldKey(change)] ?? "agent.releases.absent.none");
  const shownValue = (change: ReleaseChange): ReactNode => {
    switch (change.kind) {
      case "list": {
        const shown = (item: string) =>
          fieldKey(change) === "toolPolicy" ? policyText(t, item) : item;
        return (
          <div className="flex min-w-0 flex-wrap gap-1">
            {change.added.map((item) => (
              <Badge key={`+${item}`} variant="green" className={WRAP}>
                {t("agent.releases.added", { item: shown(item) })}
              </Badge>
            ))}
            {change.removed.map((item) => (
              <Badge key={`-${item}`} variant="red" className={WRAP}>
                {t("agent.releases.removed", { item: shown(item) })}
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
            {withNodes((vars) => t("agent.releases.valueChange", vars), {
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
        return <Badge variant="amber">{t("agent.releases.changed")}</Badge>;
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {RELEASE_AREAS.map((area) => {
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
            <Heading level={3} size="section">
              {t(AREA[area])}
            </Heading>
            {area === "secrets" ? (
              <Text as="div" variant="meta">
                {t("agent.releases.secretsHidden")}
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
