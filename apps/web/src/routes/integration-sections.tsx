import type { ReactNode } from "react";
import { type MessageKey, useI18n } from "../i18n/i18n.tsx";
import { SectionNavLayout } from "./agent-detail/section-nav.tsx";
import { SECTION_TARGET } from "./agent-detail/slack/shared.ts";

/** Each section of the two integration tabs, by its id on the page. */
const SECTION_LABEL = {
  slack: "integrations.tab.slack",
  "slack-token": "workspace.tokenSection",
  "slack-addresses": "workspace.addressesTitle",
  "slack-events": "workspace.eventsTitle",
  "slack-system": "slackSystem.title",
  "slack-system-notices": "slackSystem.notices",
  "slack-apps": "workspace.slackApps",
  "slack-reading": "workspace.channelReading",
  "slack-search": "workspace.channelSearch",
  "slack-shared": "sharedChannels.title",
  "slack-danger": "workspace.danger",
  github: "integrations.tab.github",
  "github-apps": "github.apps.title",
  "github-installations": "github.table.title",
  "github-repositories": "github.repos.title",
  "github-webhook": "github.webhook.title",
  "github-features": "github.ceiling.title",
  "github-user-link": "githubUserLink.title",
  "github-danger": "workspace.danger",
} as const satisfies Record<string, MessageKey>;

export type IntegrationSection = keyof typeof SECTION_LABEL;

/** What makes an element the section its link in the list jumps to. */
export const sectionTarget = (id: string) =>
  ({ id, tabIndex: -1, className: SECTION_TARGET }) as const;

/**
 * An integration tab with the list of its sections beside it. `sections` are
 * the ones on the page now, in its order; `danger` goes last, under Manage.
 */
export function IntegrationSections({
  sections,
  danger,
  children,
}: {
  readonly sections: readonly IntegrationSection[];
  readonly danger: IntegrationSection | null;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const item = (id: IntegrationSection) => ({
    id,
    label: t(SECTION_LABEL[id]),
  });
  return (
    <SectionNavLayout
      label={t("integrations.sectionNav")}
      groups={[
        { items: sections.map(item) },
        { label: t("slack.manage"), items: danger ? [item(danger)] : [] },
      ]}
    >
      {children}
    </SectionNavLayout>
  );
}
