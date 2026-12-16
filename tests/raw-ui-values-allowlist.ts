import type { RawUiCounts } from "./architecture.raw-ui-values.test.ts";

/**
 * Colours and lengths that screens (apps/web/src) and domain parts
 * (packages/react/src) still write themselves, per file and rule, as counted
 * when the rule came in. It only shrinks: a PR that moves a value onto a
 * token lowers or removes its entry, and nothing is ever added here (see
 * rawUiRatchet). Breakpoints (`@[720px]:`) stay until the kit names them,
 * since a media or container condition cannot read a custom property.
 */
export const rawUiValuesAllowlist: RawUiCounts = {
  "apps/web/src/components/agent-preview.tsx": { "raw-length": 2 },
  "apps/web/src/components/app-sidebar.tsx": { "raw-length": 1 },
  "apps/web/src/components/auth-page.tsx": { "raw-length": 1 },
  "apps/web/src/components/form-row.tsx": { "raw-length": 1 },
  "apps/web/src/components/new-agent-flow.tsx": { "raw-length": 2 },
  "apps/web/src/components/select-filter.tsx": { "raw-length": 1 },
  "apps/web/src/components/settings-nav.tsx": { "raw-length": 1 },
  "apps/web/src/routes/achievements.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/conversation-turn-detail.tsx": {
    "raw-length": 2,
  },
  "apps/web/src/routes/agent-detail/github.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/memory.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/new-session.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/overview.tsx": { "raw-length": 4 },
  "apps/web/src/routes/agent-detail/release-changes-view.tsx": {
    "raw-length": 1,
  },
  "apps/web/src/routes/agent-detail/releases.tsx": { "raw-length": 3 },
  "apps/web/src/routes/agent-detail/slack/app.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/slack/channels.tsx": { "raw-length": 1 },
  "apps/web/src/routes/dm.tsx": { "raw-length": 1 },
  "apps/web/src/routes/home-timeline.tsx": { "raw-length": 1 },
  "apps/web/src/routes/home.tsx": { "raw-length": 2 },
  "apps/web/src/routes/linked-accounts.tsx": { "raw-length": 1 },
  "apps/web/src/routes/model-billing.tsx": { "raw-length": 1 },
  "apps/web/src/routes/preferences.tsx": { "raw-length": 2 },
  "apps/web/src/routes/settings-entries.tsx": { "raw-length": 2 },
  "apps/web/src/routes/settings-skill-detail.tsx": { "raw-length": 1 },
  "apps/web/src/routes/settings-skills.tsx": { "raw-length": 1 },
  "apps/web/src/routes/teams.tsx": { "raw-length": 2 },
  "apps/web/src/routes/workspace-github-app-dialogs.tsx": { "raw-length": 3 },
  "apps/web/src/routes/workspace-github-repositories.tsx": { "raw-length": 4 },
  "apps/web/src/routes/workspace-github.tsx": { "raw-length": 1 },
  "apps/web/src/routes/workspace-mcp-servers.tsx": { "raw-length": 1 },
  "apps/web/src/routes/workspace-slack-apps.tsx": { "raw-length": 1 },
  "packages/react/src/blocks/session-detail.tsx": { "raw-length": 1 },
  "packages/react/src/blocks/slack-mark.tsx": { "raw-color": 4 },
  "packages/react/src/components/list/list-toolbar.tsx": { "raw-length": 1 },
  "packages/react/src/components/operations/installation-limits.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/queue-flow.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/tool-calls.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/tool-detail.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/tools-summary.tsx": {
    "raw-length": 4,
  },
  "packages/react/src/components/operations/usage-cost-table.tsx": {
    "raw-length": 8,
  },
  "packages/react/src/components/operations/usage-kpis.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/session/session-overview.tsx": {
    "raw-length": 5,
  },
  "packages/react/src/components/session/timeline.tsx": { "raw-length": 3 },
};
