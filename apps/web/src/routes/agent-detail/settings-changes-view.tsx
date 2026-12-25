import type { SavedSettings } from "@werft-ai/contracts";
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
import { RevisionDiff } from "../../components/revision-diff.tsx";
import { withNodes } from "../../components/with-nodes.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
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
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto min-w-0 justify-start whitespace-normal px-0 text-left text-caption"
        >
          {t("agent.settingsHistory.changesSummary", { areas })}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[var(--werft-layout-reading-width)]">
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
        <DialogFooter>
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
      case "list":
        return (
          <div className="flex min-w-0 flex-wrap gap-1">
            {change.added.map((item) => (
              <Badge key={`+${item}`} variant="green" className={WRAP}>
                {t("agent.settingsHistory.added", { item })}
              </Badge>
            ))}
            {change.removed.map((item) => (
              <Badge key={`-${item}`} variant="red" className={WRAP}>
                {t("agent.settingsHistory.removed", { item })}
              </Badge>
            ))}
          </div>
        );
      case "value": {
        const shown = (value: string | null) =>
          value === null ? absent(change) : value;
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
        const mine = changes.filter((change) => change.area === area);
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
                {t("agent.settingsHistory.secretsHidden")}
              </Text>
            ) : null}
            <KeyValueList
              variant="grid"
              stack="sm"
              items={mine.map((change, index) => ({
                id: `${area}-${index}`,
                label:
                  "path" in change.field ? (
                    <Code className="wrap-anywhere">{change.field.path}</Code>
                  ) : (
                    t(
                      FIELD[change.field.key] ??
                        "agent.settingsHistory.field.card",
                    )
                  ),
                value: shownValue(change),
              }))}
            />
          </section>
        );
      })}
    </div>
  );
}
