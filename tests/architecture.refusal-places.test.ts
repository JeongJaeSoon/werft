/**
 * Why a press was refused is said by RefusalNote (or FieldError, which uses
 * it), beside the button pressed. A line put into the page moves the button
 * away and can be far out of sight. What draws an alert of its own is listed
 * here with why it is no answer to a press, or why it has to stand in place.
 *
 * It does not see an alert drawn by a component whose name is not in ALERTS,
 * nor a FieldError with no form around it, which stays a line in place: the
 * form is often another component's.
 */
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");
const ALERTS =
  /<(?:FormError|ErrorState)\b|\brole="alert"|<Alert\b(?![^>]*\brole="alert")[^>]*\bvariant="red"/g;

const READ = "a read that failed, or that is out of date";
const STATE = "how things stand, whatever was pressed";
const IN_PLACE = "what it was about has changed, and needs more than a line";
const RESULT = "what the button was pressed to read, below it";
const ARRIVAL = "coming back from another site: there was no press here";

const allowed: Record<string, { count: number; why: string }> = {
  "apps/web/src/components/agent-ownerless.tsx": { count: 1, why: READ },
  "apps/web/src/components/change-managing-team.tsx": { count: 1, why: READ },
  "apps/web/src/components/load-failure.tsx": { count: 2, why: READ },
  "apps/web/src/components/paged-list-footer.tsx": { count: 1, why: READ },
  "apps/web/src/components/settings-conflict.tsx": { count: 1, why: IN_PLACE },
  "apps/web/src/components/toast.tsx": {
    count: 2,
    why: "where a note goes once its button is gone",
  },
  "apps/web/src/components/unanswered-agents.tsx": { count: 1, why: STATE },
  "apps/web/src/routes/agent-detail/emergency-stop.tsx": {
    count: 1,
    why: STATE,
  },
  "apps/web/src/routes/agent-detail/memory-change.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/routes/agent-detail/memory-document.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/routes/agent-detail/routine-channels.tsx": {
    count: 1,
    why: "a saved list, some of it left out: each with its reason",
  },
  "apps/web/src/routes/agent-detail/settings-activation.tsx": {
    count: 1,
    why: IN_PLACE,
  },
  "apps/web/src/components/delete-conversation.tsx": {
    count: 2,
    why: `${IN_PLACE}; ${STATE}`,
  },
  "apps/web/src/routes/hidden-conversation-detail.tsx": {
    count: 2,
    why: STATE,
  },
  "apps/web/src/routes/inbox.tsx": { count: 1, why: READ },
  "apps/web/src/routes/invites.tsx": { count: 1, why: READ },
  "apps/web/src/routes/link-callback.tsx": { count: 1, why: ARRIVAL },
  "apps/web/src/routes/linked-accounts.tsx": { count: 1, why: READ },
  "apps/web/src/routes/model-connections.tsx": {
    count: 2,
    why: `${RESULT}; ${STATE}`,
  },
  "apps/web/src/routes/permissions/access.tsx": { count: 1, why: READ },
  "apps/web/src/routes/permissions/screen.tsx": { count: 1, why: IN_PLACE },
  "apps/web/src/routes/provider-callback.tsx": { count: 2, why: ARRIVAL },
  "apps/web/src/routes/session-share-pick.tsx": { count: 1, why: READ },
  "apps/web/src/routes/settings-entries.tsx": {
    count: 1,
    why: "what a change would stop, said before the press",
  },
  "apps/web/src/routes/settings-skill-review.tsx": { count: 2, why: STATE },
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
  "packages/react/src/blocks/session-chat.tsx": { count: 1, why: STATE },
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

const CONFIRMED = "a confirmation that has closed, and its button with it";
const MOVED = "what it was about has changed, and its row goes with the button";

/** Errors a screen says over the page's foot, away from any button. */
const aside: Record<string, { count: number; why: string }> = {
  "apps/web/src/components/allow-rules.tsx": {
    count: 1,
    why: "a menu's item and a notice's button, which go as they are pressed",
  },
  "apps/web/src/components/conversation-memory.tsx": {
    count: 1,
    why: CONFIRMED,
  },
  "apps/web/src/components/conversation-menu.tsx": {
    count: 2,
    why: "a menu's item, which goes as the menu closes",
  },
  "apps/web/src/components/hidden-conversation.tsx": {
    count: 3,
    why: `${CONFIRMED}; ${MOVED}; a notice's button, which goes with the notice`,
  },
  "apps/web/src/components/toast.tsx": {
    count: 1,
    why: "where a note goes once its button is gone",
  },
  "apps/web/src/routes/conversation-runtimes.tsx": { count: 1, why: CONFIRMED },
  "apps/web/src/routes/dm-talk.tsx": { count: 1, why: MOVED },
  "apps/web/src/routes/invites.tsx": { count: 1, why: CONFIRMED },
  "apps/web/src/routes/layout.tsx": {
    count: 1,
    why: "a write refused after its screen was left",
  },
  "apps/web/src/routes/login-sessions.tsx": { count: 1, why: CONFIRMED },
  "apps/web/src/routes/members.tsx": { count: 1, why: CONFIRMED },
  "apps/web/src/routes/ownerless-agents.tsx": { count: 1, why: MOVED },
  "apps/web/src/routes/teams.tsx": { count: 1, why: CONFIRMED },
  "apps/web/src/routes/unused-sessions.tsx": { count: 1, why: MOVED },
};

/**
 * Refusals caught and drawn by hand, which know their press all the same: the
 * write goes through a mutation, whose cache marks it.
 */
const caught: Record<string, number> = {
  "apps/web/src/routes/invite-dialog.tsx": 1,
  "apps/web/src/routes/invite.tsx": 1,
  "packages/react/src/forms/step-form.ts": 1,
};

/** Each `catch (…) {…}` that draws what it caught without naming its press. */
function unmarked(source: string): number {
  let count = 0;
  for (const { index, 0: head } of source.matchAll(/\bcatch \(\w+\) \{/g)) {
    let at = index + head.length;
    for (let depth = 1; depth > 0 && at < source.length; at += 1)
      depth += source[at] === "{" ? 1 : source[at] === "}" ? -1 : 0;
    const body = source.slice(index, at);
    if (
      /\b(?:set[A-Z]\w*|onOutcome)\(/.test(body) &&
      !/\b(?:markRefused|refused)\(/.test(body)
    )
      count += 1;
  }
  return count;
}

async function countOf(
  counted: (source: string) => number,
): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const scope of ["apps/web/src", "packages/react/src"])
    for (const file of await typescriptFiles(
      join(root, scope),
      (name) => !/\.test\.tsx?$/.test(name),
    )) {
      if (/test-support|__fixtures__/.test(file)) continue;
      const count = counted(await Bun.file(file).text());
      if (count > 0) found[relative(root, file)] = count;
    }
  return found;
}

const matches = (pattern: RegExp) => (source: string) =>
  source.match(pattern)?.length ?? 0;

const counts = (listed: typeof allowed) =>
  Object.fromEntries(
    Object.entries(listed).map(([file, { count }]) => [file, count]),
  );

// More than listed: use <RefusalNote> from @werft-ai/ui, or list why not.
// Fewer: take the entry out.
test("a refused press is said beside its button, not in an alert of the screen's own", async () => {
  expect(await countOf(matches(ALERTS))).toEqual(counts(allowed));
});

test("nor over the page's foot while its button is still there", async () => {
  expect(await countOf(matches(/\btone: "error"/g))).toEqual(counts(aside));
});

// More than listed: keep the press with useSentPress, or send the write
// through useMutation.
test("nor by a button pressed while its answer was awaited", async () => {
  expect(await countOf(unmarked)).toEqual(caught);
});
