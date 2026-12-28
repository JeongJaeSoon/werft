/**
 * Why a press was refused is said by RefusalNote (or FieldError, which uses
 * it), beside the button pressed. A line put into the page moves the button
 * away and can be far out of sight. What draws an alert of its own is listed
 * here with why it is no answer to a press, or why it has to stand in place.
 *
 * It does not see an alert drawn by a component whose name is not in ALERTS.
 */
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");
const ALERTS = /<(?:FormError|ErrorState)\b|\brole="alert"/g;

const READ = "a read that failed, or that is out of date";
const IN_PLACE = "what it was about has changed, and needs more than a line";
const RESULT = "what the button was pressed to read, below it";
const ARRIVAL = "coming back from another site: there was no press here";

const allowed: Record<string, { count: number; why: string }> = {
  "apps/web/src/components/agent-ownerless.tsx": { count: 1, why: READ },
  "apps/web/src/components/change-managing-team.tsx": { count: 1, why: READ },
  "apps/web/src/components/load-failure.tsx": { count: 2, why: READ },
  "apps/web/src/components/paged-list-footer.tsx": { count: 1, why: READ },
  "apps/web/src/components/toast.tsx": {
    count: 1,
    why: "where a note goes once its button is gone",
  },
  "apps/web/src/routes/agent-detail/memory-document.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/routes/agent-detail/routine-channels.tsx": {
    count: 1,
    why: "a saved list, some of it left out: each with its reason",
  },
  "apps/web/src/routes/agent-detail/settings-tab.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/routes/hidden-conversation-detail.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/routes/inbox.tsx": { count: 1, why: READ },
  "apps/web/src/routes/invites.tsx": { count: 1, why: READ },
  "apps/web/src/routes/linked-accounts.tsx": {
    count: 2,
    why: `${READ}; ${ARRIVAL}`,
  },
  "apps/web/src/routes/model-connections.tsx": { count: 1, why: RESULT },
  "apps/web/src/routes/permissions/access.tsx": { count: 1, why: READ },
  "apps/web/src/routes/permissions/screen.tsx": { count: 1, why: IN_PLACE },
  "apps/web/src/routes/provider-callback.tsx": { count: 2, why: ARRIVAL },
  "apps/web/src/routes/session-share-pick.tsx": { count: 1, why: READ },
  "apps/web/src/routes/settings-entries.tsx": {
    count: 1,
    why: "what a change would stop, said before the press",
  },
  "apps/web/src/routes/settings-transfer.tsx": {
    count: 2,
    why: `${RESULT}; ${IN_PLACE}`,
  },
  "apps/web/src/routes/teams.tsx": {
    count: 1,
    why: "the agents to move first, each a link",
  },
  "apps/web/src/routes/workspace-github-new-app.tsx": {
    count: 1,
    why: ARRIVAL,
  },
  "apps/web/src/routes/workspace-github-webhook.tsx": {
    count: 1,
    why: "saved, with the Apps that could not be told and a way to tell them",
  },
  "apps/web/src/routes/workspace-slack.tsx": { count: 1, why: READ },
  "packages/react/src/blocks/session-detail.tsx": { count: 1, why: READ },
  "packages/react/src/components/feedback/api-error-state.tsx": {
    count: 1,
    why: READ,
  },
  "packages/react/src/components/feedback/outcome-line.tsx": {
    count: 2,
    why: "FormError itself and ResultLine",
  },
};

test("a refused press is said beside its button, not in an alert of the screen's own", async () => {
  const found: Record<string, number> = {};
  for (const scope of ["apps/web/src", "packages/react/src"])
    for (const file of await typescriptFiles(
      join(root, scope),
      (name) => !/\.test\.tsx?$/.test(name),
    )) {
      if (/test-support|__fixtures__/.test(file)) continue;
      const count = (await Bun.file(file).text()).match(ALERTS)?.length ?? 0;
      if (count > 0) found[relative(root, file)] = count;
    }
  // More than listed: use <RefusalNote> from @werft-ai/ui, or list why not.
  // Fewer: take the entry out.
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(allowed).map(([file, { count }]) => [file, count]),
    ),
  );
});
