import { describe, expect, test } from "bun:test";
import { Glob } from "bun";

/*
 * Every window of the console, and how it opens on a phone: `page` covers the
 * screen (something that exists is looked at), `sheet` rises from the bottom
 * (something is made, changed, picked or confirmed). packages/ui's README has
 * the rule. A new window fails here until it is written down, so that whoever
 * adds it decides which of the two it is. tests/web-e2e/phone.web.ts opens
 * them and measures where they stand.
 */

const ROOT = new URL("../../..", import.meta.url).pathname;
const SOURCES = ["apps/web/src", "packages/react/src", "packages/ui/src"];

/** The two parts that draw a window; nothing else may. */
const PARTS = [
  "packages/ui/src/primitives/dialog.tsx",
  "packages/ui/src/primitives/sheet.tsx",
];

const PAGES: Readonly<Record<string, number>> = {
  "apps/web/src/routes/agent-detail/conversation-turn-detail.tsx": 1,
  "apps/web/src/routes/agent-detail/memory.tsx": 1,
  "apps/web/src/routes/agent-detail/settings-changes-view.tsx": 1,
  "apps/web/src/routes/decision-model.tsx": 1,
  "apps/web/src/routes/dm-panel.tsx": 1,
  "apps/web/src/routes/model-connections.tsx": 1,
  "apps/web/src/routes/model-prices.tsx": 1,
  "apps/web/src/routes/operations.tsx": 2,
  "apps/web/src/routes/slack-app-approvals.tsx": 1,
  "apps/web/src/routes/workspace-github-repositories.tsx": 1,
  "packages/react/src/components/operations/model-calls/call-detail.tsx": 1,
  // The panel beside a list, drawn by the seven below.
  "packages/ui/src/patterns/detail-panel.tsx": 1,
};

const PANELS = [
  "apps/web/src/routes/audit-log-table.tsx",
  "apps/web/src/routes/inbox.tsx",
  "apps/web/src/routes/my-sessions.tsx",
  "apps/web/src/routes/permissions/entry.tsx",
  "apps/web/src/routes/session-carry.tsx",
  "apps/web/src/routes/team-directory.tsx",
  "packages/react/src/blocks/session-detail.tsx",
];

const SHEETS: Readonly<Record<string, number>> = {
  "apps/web/src/components/agent-preview.tsx": 1,
  "apps/web/src/components/allow-rules.tsx": 1,
  // One for a phone, one for wider screens.
  "apps/web/src/components/change-managing-team.tsx": 2,
  "apps/web/src/components/character-picker.tsx": 1,
  "apps/web/src/components/choice-window.tsx": 1,
  "apps/web/src/components/conversation-memory.tsx": 1,
  "apps/web/src/components/new-conversation.tsx": 1,
  "apps/web/src/components/reason-dialog.tsx": 1,
  "apps/web/src/routes/account-profile.tsx": 1,
  "apps/web/src/routes/achievement-rules.tsx": 2,
  "apps/web/src/routes/agent-detail/github.tsx": 1,
  "apps/web/src/routes/agent-detail/memory-dialogs.tsx": 2,
  "apps/web/src/routes/agent-detail/new-session.tsx": 1,
  "apps/web/src/routes/agent-detail/routine-channels.tsx": 1,
  "apps/web/src/routes/agent-detail/routine-form.tsx": 1,
  "apps/web/src/routes/agent-detail/routine-held.tsx": 1,
  "apps/web/src/routes/agent-detail/skills.tsx": 1,
  "apps/web/src/routes/agent-detail/slack/bots.tsx": 1,
  "apps/web/src/routes/agent-detail/slack/channel-settings.tsx": 1,
  "apps/web/src/routes/agent-detail/slack/channels.tsx": 1,
  "apps/web/src/routes/agent-detail/slack/emergency-stop.tsx": 1,
  "apps/web/src/routes/hidden-conversations.tsx": 1,
  "apps/web/src/routes/invite-dialog.tsx": 1,
  // What a row has no room for, and the tokens left to end.
  "apps/web/src/routes/member-dialogs.tsx": 2,
  "apps/web/src/routes/model-calls.tsx": 1,
  "apps/web/src/routes/ownerless-agents.tsx": 1,
  "apps/web/src/routes/package-security-windows.tsx": 1,
  "apps/web/src/routes/session-share-change.tsx": 2,
  "apps/web/src/routes/settings-entries.tsx": 1,
  "apps/web/src/routes/team-create-dialog.tsx": 1,
  "apps/web/src/routes/team-members.tsx": 1,
  "apps/web/src/routes/teams.tsx": 1,
  "apps/web/src/routes/unused-sessions.tsx": 1,
  "apps/web/src/routes/workspace-danger.tsx": 1,
  "apps/web/src/routes/workspace-github-app-dialogs.tsx": 2,
  "apps/web/src/routes/workspace-github-repositories.tsx": 2,
  "apps/web/src/routes/workspace-github-user-link.tsx": 2,
  "packages/react/src/blocks/talk-move-menu.tsx": 1,
  "packages/ui/src/patterns/command-search.tsx": 1,
  // Every ConfirmDialog and FormDialog.
  "packages/ui/src/patterns/confirm-dialog.tsx": 1,
  // What a setting's row holds, opened from it.
  "packages/ui/src/patterns/setting-row.tsx": 1,
  "packages/ui/src/patterns/side-nav.tsx": 1,
};

const files = new Map<string, string>();
for (const source of SOURCES)
  for (const path of new Glob(`${source}/**/*.{ts,tsx}`).scanSync(ROOT))
    if (!/\.test\.tsx?$|__fixtures__|test-support/.test(path))
      files.set(path, await Bun.file(`${ROOT}${path}`).text());

const count = (text: string, pattern: RegExp) =>
  text.match(pattern)?.length ?? 0;

/** How many windows of its own each file has, files with none left out. */
function windows(counted: (text: string) => number): Record<string, number> {
  return Object.fromEntries(
    [...files].flatMap(([path, text]) => {
      const own = PARTS.includes(path) ? 0 : counted(text);
      return own > 0 ? [[path, own]] : [];
    }),
  );
}

const pages = (text: string) => count(text, /^\s*phone="page"$/gm);
const all = (text: string) => count(text, /<(?:Dialog|Sheet)Content\b/g);

describe("the console's windows on a phone", () => {
  test("only the two shared parts draw one", () => {
    const own = [...files].flatMap(([path, text]) =>
      !PARTS.includes(path) &&
      /@radix-ui\/react-(?:alert-)?dialog"|<dialog\b|aria-modal=/.test(text)
        ? [path]
        : [],
    );
    expect(own).toEqual([]);
  });

  test("eighteen show one thing and cover the screen", () => {
    expect(windows(pages)).toEqual(PAGES);
    const panels = [...files].flatMap(([path, text]) =>
      count(text, /<DetailPanel\b/g) > 0 ? [path] : [],
    );
    expect(panels.sort()).toEqual(PANELS);
    expect(Object.keys(PAGES).length - 1 + PANELS.length).toBe(18);
  });

  test("every other rises from the bottom, and a new one is written down", () => {
    expect(windows((text) => all(text) - pages(text))).toEqual(SHEETS);
  });
});
