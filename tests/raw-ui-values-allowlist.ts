import type { RawUiCounts } from "./architecture.raw-ui-values.test.ts";

/**
 * Colours and lengths that screens (apps/web/src, its styles.css included)
 * and domain parts (packages/react/src) still write themselves, per file and
 * rule, as counted when the rule came in. It only shrinks: a PR that moves a
 * value onto a token lowers or removes its entry. rawUiRatchet fails a value
 * above its entry, and .github/scripts/baseline-ratchet.ts fails a PR that
 * raises a file's total over the base's, a new file's entry included, so
 * raising a count together with the value it allows fails too. Only a PR
 * carrying the `baseline-grows` label may raise one. Breakpoints (`@[720px]:`,
 * `@media (min-width: 48rem)`) stay until the kit names them, since a media
 * or container condition cannot read a custom property.
 */
export const rawUiValuesAllowlist: RawUiCounts = {
  // Rows of the sidebar stand 2px apart.
  "apps/web/src/components/agent-menu.tsx": { "half-step": 1 },
  "apps/web/src/components/agent-preview.tsx": { "raw-length": 2 },
  "apps/web/src/components/app-sidebar.tsx": { "half-step": 1 },
  "apps/web/src/components/auth-page.tsx": { "raw-length": 1 },
  "apps/web/src/components/hidden-conversation.tsx": { "half-step": 2 },
  "apps/web/src/components/new-agent-flow.tsx": { "raw-length": 1 },
  "apps/web/src/components/toast.tsx": { "raw-length": 1 },
  "apps/web/src/components/work-nav.tsx": { "half-step": 1 },
  "apps/web/src/routes/achievement-rules.tsx": { "raw-length": 2 },
  "apps/web/src/routes/achievements.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/conversation-turn-detail.tsx": {
    "raw-length": 2,
  },
  "apps/web/src/routes/agent-detail/lazy-tabs.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/memory.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/new-session.tsx": { "raw-length": 1 },
  "apps/web/src/routes/agent-detail/slack/channels.tsx": { "raw-length": 1 },
  "apps/web/src/routes/decision-model.tsx": { "raw-length": 1 },
  "apps/web/src/routes/hidden-conversations.tsx": { "half-step": 1 },
  "apps/web/src/routes/home.tsx": { "raw-length": 3 },
  "apps/web/src/routes/model-billing.tsx": { "raw-length": 1 },
  "apps/web/src/routes/permissions/access.tsx": { "half-step": 1 },
  "apps/web/src/routes/session-share-change.tsx": { "raw-length": 1 },
  "apps/web/src/routes/settings-entries.tsx": { "raw-length": 1 },
  "apps/web/src/routes/workspace-github-app-dialogs.tsx": { "raw-length": 3 },
  "apps/web/src/routes/workspace-github-repositories.tsx": { "raw-length": 2 },
  "apps/web/src/styles.css": { "raw-length": 4 },
  // Its dots and the line through them share one middle.
  "packages/react/src/blocks/checkpoint-timeline.tsx": { "half-step": 3 },
  "packages/react/src/blocks/session-detail.tsx": { "raw-length": 1 },
  "packages/react/src/blocks/slack-mark.tsx": { "raw-color": 4 },
  "packages/react/src/components/list/list-toolbar.tsx": { "raw-length": 1 },
  "packages/react/src/components/operations/placeholders.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/slot-use.tsx": { "raw-length": 1 },
  "packages/react/src/components/operations/tool-calls.tsx": {
    "raw-length": 2,
  },
  "packages/react/src/components/operations/tool-detail.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/tools-summary.tsx": {
    "raw-length": 4,
  },
  "packages/react/src/components/operations/usage-basis.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/operations/usage-initiator-split.tsx": {
    "raw-length": 2,
  },
  "packages/react/src/components/operations/usage-outcomes.tsx": {
    "raw-length": 1,
  },
  "packages/react/src/components/session/session-overview.tsx": {
    "raw-length": 5,
  },
  "packages/react/src/components/session/session-row.tsx": { "raw-length": 2 },
  "packages/react/src/components/session/timeline.tsx": { "raw-length": 3 },
  // Rows of the sidebar, as above.
  "packages/ui/src/patterns/app-nav.tsx": { "half-step": 1 },
  // Bars share the chart's width by the number of days.
  "packages/ui/src/patterns/bar-chart.tsx": { "half-step": 1 },
  // A count on an icon's corner.
  "packages/ui/src/primitives/item-count.tsx": { "half-step": 1 },
  // The groove its choices sit in: 28px in a height of 32px.
  "packages/ui/src/primitives/segmented-control.tsx": { "half-step": 1 },
};
