import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// Where the server masks a text, and which of those places a workspace's own
// rules are asked at. A file that begins to mask is put in one of the lists
// below, so that no place is added without a word on it.

const root = join(import.meta.dir, "..");
const SERVER =
  /^(?:packages\/(?:platform|db|adapters\/chat\/slack)|apps\/control-host)\/src\//;
const isTest = (path: string): boolean =>
  /\.(?:test|test-d|fixture)\.ts$/.test(path) ||
  /\/(?:test-support|testing|__fixtures__)\//.test(path);
const MASKS =
  /\b(?:markHidden|maskAnswer|maskFileSecrets|maskForReader|maskSecretShapes|maskSecrets|maskSecretsIn|redactValue|slackMaskedBody|slackMaskedCall)\b(?!["/-])/;
const BY_RULES =
  /\b(?:checked\(|checkedWith\(|handoffLineByRules\(|slackRowByRules\()/;

/** Asks the workspace's rules itself. */
const BY_WORKSPACE = [
  "apps/control-host/src/ingest/company-words.ts",
  "packages/adapters/chat/slack/src/slack-card-settle.ts",
  "packages/adapters/chat/slack/src/slack-routine-proposal-window.ts",
  "packages/adapters/chat/slack/src/slack-secret-mask.ts",
  "packages/platform/src/access-control/routine-names.ts",
  "packages/platform/src/conversations/conversation-call-executor.ts",
  "packages/platform/src/extensions/builtin/parts/address-ask.ts",
  "packages/platform/src/extensions/builtin/parts/progress.ts",
  "packages/platform/src/extensions/builtin/parts/repository-commands.ts",
  "packages/platform/src/extensions/builtin/parts/thread-post.ts",
  "packages/platform/src/handoffs/giving-tools.ts",
  "packages/platform/src/handoffs/handoff-confirmation.ts",
  "packages/platform/src/handoffs/session-handoffs.ts",
  "packages/platform/src/memory/harvest-checks.ts",
  "packages/platform/src/routines/hidden-words.ts",
  "packages/platform/src/routines/routine-card-views.ts",
  "packages/platform/src/sessions/shown-run-words.ts",
  "packages/platform/src/titles/session-title.ts",
  "packages/platform/src/workers/approval-words.ts",
  "packages/platform/src/workers/event-words.ts",
];

/**
 * Masks what one of those places has checked or will, a caller's text inside
 * its check, or what an agent reads.
 */
const BESIDE = [
  "apps/control-host/src/api/app.ts",
  "apps/control-host/src/ingest/engine-records.ts",
  "packages/adapters/chat/slack/src/slack-config-api.ts",
  "packages/adapters/chat/slack/src/slack-prompts.ts",
  "packages/adapters/chat/slack/src/slack-request-window.ts",
  "packages/adapters/chat/slack/src/slack-routine-digest.ts",
  "packages/db/src/handoffs/handoff-ends.ts",
  "packages/db/src/handoffs/handoff-lines.ts",
  "packages/db/src/sessions/progress-notes.ts",
  "packages/db/src/surface/address-asks.ts",
  "packages/db/src/surface/thread-posts.ts",
  "packages/platform/src/access-control/audit-log-service.ts",
  "packages/platform/src/action/change-request/merge-standing.ts",
  "packages/platform/src/action/change-request/pull-request-read.ts",
  "packages/platform/src/action/change-request/pull-request-text.ts",
  "packages/platform/src/action/change-request/push-errors.ts",
  "packages/platform/src/action/github/ci-log.ts",
  "packages/platform/src/action/tools/approval-fields.ts",
  "packages/platform/src/action/tools/tool-error.ts",
  "packages/platform/src/conversations/conversation-read-tools.ts",
  "packages/platform/src/conversations/conversation-repository-reads.ts",
  "packages/platform/src/conversations/handoff-tool.ts",
  "packages/platform/src/extensions/builtin/parts/find-work.ts",
  "packages/platform/src/extensions/builtin/server.ts",
  "packages/platform/src/extensions/ports/thread-post-store.ts",
  "packages/platform/src/index.ts",
  "packages/platform/src/memory/service.ts",
  "packages/platform/src/read-lines.ts",
  "packages/platform/src/sessions/work-finder.ts",
  "packages/platform/src/text-checks.ts",
];

/** What hands each place the rules in use, as the server is put together. */
const WIRED: readonly (readonly [place: string, file: string, text: RegExp])[] =
  [
    [
      "what a worker says, and approval cards",
      "api/server.ts",
      /companyRules: companyMasking\.ofWorkers,/,
    ],
    [
      "a worker's words and a session's files, under one set of rules",
      "wiring/masking-rules.ts",
      /const \{ rulesOf \} = company;[^;]*checkFile: createCompanyFileCheck\(\{ rulesOf, pdfText \}\),\s*ofWorkers: \{\s*rulesOf,/,
    ],
    [
      "a session's files",
      "api/server.ts",
      /const \{ rulesOf, checkFile \} = companyMasking;/,
    ],
    [
      "a file on its way to Slack",
      "wiring/worker-turns.ts",
      /const \{ checkFile \} = wireCompanyMasking\(deps\.db\);\s*const files = wireSlackFiles\(\{ \.\.\.deps, checkFile \}/,
    ],
    [
      "the names of a session's files, and their download",
      "api/server.ts",
      /createSessionOutputService\(\{[^}]*checkFile,\s*rulesOf,/,
    ],
    [
      "the download of a file an agent handed over",
      "wiring/message-files.ts",
      /checkFile: wireCompanyMasking\(db\)\.checkFile,/,
    ],
    [
      "the title a session starts with, and its turns' file names",
      "api/server.ts",
      /fleet: createPostgresSessionFleet\(db\),\s*rulesOf,/,
    ],
    [
      "the title of a session Slack starts",
      "slack/session-services.ts",
      /rulesOf: wireCompanyMasking\(db\)\.rulesOf/,
    ],
    [
      "the title a model gives",
      "api/server.ts",
      /createSessionTitler\(\{[^;]*?egressUrl: judgeEgressUrl,[^;]*?rulesOf,/,
    ],
    [
      "logs",
      "api/server.ts",
      /companyRules: \(workspaceId\) => companyMasking\.rulesOf\(/,
    ],
    ["a push", "api/server.ts", /rulesOf: companyMasking\.rulesOf,\s*logger/],
    [
      "a text for GitHub",
      "api/server.ts",
      /wireWrittenTextCheck\(logger, companyMasking\.rulesOf\)/,
    ],
    ["skills", "api/server.ts", /wireCompanyRepositories\(\{[^}]*\brulesOf,/],
    [
      "skills, as they are put together",
      "wiring/company-repositories.ts",
      /wireSkills\(deps\)/,
    ],
    ["a skill", "wiring/skills.ts", /repositorySkillGate\(db, deps\.rulesOf\)/],
    [
      "a routine's card on the web",
      "wiring/console-routine-cards.ts",
      /createRoutineCardViews\(\{[^;]*checked: wireCompanyMasking\(deps\.db\)\.checked,/,
    ],
    [
      "a routine's instructions in the console",
      "wiring/console-routines.ts",
      /const rules = \{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "a routine an agent's card changes or makes",
      "wiring/console-routines.ts",
      /createRoutineCards\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "a routine started from its proposal",
      "wiring/slack-routine-proposal-start.ts",
      /checked: wireCompanyMasking\(deps\.db\)\.checked,/,
    ],
    [
      "a person's own routines in the console",
      "api/agent-setting-routes.ts",
      /createPersonRoutineService\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "routines and a person's own, as a conversation reads and changes them",
      "wiring/scheduled-work.ts",
      /const \{ checked \} = wireCompanyMasking\(db\);[\s\S]*createRoutineService\(\{[^;]*\bchecked,[\s\S]*createPersonRoutineService\(\{[^;]*\bchecked,/,
    ],
    [
      "a person's own routines, as the assistant writes them",
      "wiring/werft-mcp.ts",
      /createAssistantRoutines\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "the routines the overview names",
      "api/overview-wiring.ts",
      /createOverviewService\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "the routines the audit log names",
      "api/audit-log-wiring.ts",
      /const \{ checked \} = wireCompanyMasking\(db\);[^;]*routineNameFor\(\s*checked,/,
    ],
    [
      "the routines a conversation to be hidden made",
      "api/conversation-console.ts",
      /createConversationHidingService\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "the routine whose run began a direct message's thread",
      "api/conversation-console.ts",
      /const talkReads = \{[^;]*checked: wireCompanyMasking\(db\)\.checked,[^;]*\};\s*const directMessages = createDirectMessageReadService\(talkReads\);/,
    ],
    [
      "the routine a task's proposal is of",
      "wiring/slack-api.ts",
      /createTaskProposalListService\(\{[^;]*checked: wireCompanyMasking\(deps\.db\)\.checked,/,
    ],
    [
      "the routines an agent is told of",
      "wiring/told-routines.ts",
      /const \{ checked \} = wireCompanyMasking\(db\);[\s\S]*routineNameFor\(\s*checked,/,
    ],
    [
      "a person's own routines in the app's Home tab",
      "wiring/slack-home.ts",
      /const \{ checked \} = wireCompanyMasking\(db\);[\s\S]*routineNameFor\(\s*checked,/,
    ],
    [
      "why an address is asked for",
      "wiring/agent-status.ts",
      /sessionAddressAskPart\(\{[^;]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "a GitHub call's card",
      "api/server.ts",
      /wireGitHubMcp\(\{[^}]*checked: companyMasking\.checked,/,
    ],
    [
      "handed-on work on the web",
      "api/server.ts",
      /handoffs: handoffs\.reader,\s*company: companyMasking,/,
    ],
    [
      "memory files of a session",
      "api/agent-memory.ts",
      /wireCompanyMasking\(db\)\.rulesOf/,
    ],
    [
      "memory files a person edits",
      "api/agent-setting-routes.ts",
      /rulesOf: wireCompanyMasking\(db\)\.rulesOf/,
    ],
    [
      "notes, reasons and posts of a session",
      "wiring/werft-mcp-stores.ts",
      /checked: wireCompanyMasking\(db\)\.checked/,
    ],
    [
      "a progress note",
      "api/routes/extensions/builtin/werft-mcp.ts",
      /progressPart\(deps\.progressNotes, deps\.checked\)/,
    ],
    [
      "the reason of a repository's commands",
      "api/routes/extensions/builtin/werft-mcp.ts",
      /repositoryCommandsPart\(deps\.repositoryCommands, deps\.checked\)/,
    ],
    [
      "a post to a thread",
      "api/routes/extensions/builtin/werft-mcp.ts",
      /threadPostPart\(\{[^}]*checked: deps\.checked,/,
    ],
    [
      "work a session hands on",
      "wiring/handoffs.ts",
      /handoffPart\(\{[^}]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "work a conversation hands on",
      "wiring/handoffs.ts",
      /createConversationHandoffTools\(\{[^}]*checked: wireCompanyMasking\(db\)\.checked,/,
    ],
    [
      "an answer of a call that serves no session",
      "wiring/conversation-calls.ts",
      /checked: wireCompanyMasking\(deps\.db\)\.checked/,
    ],
    [
      "Slack's cards as they are pressed",
      "wiring/slack-api.ts",
      /company: wireCompanyMasking\(deps\.db\)/,
    ],
    [
      "Slack's posts",
      "slack/main.ts",
      /const company = wireCompanyMasking\(db\)/,
    ],
    [
      "Slack's posts, by the pass that sends them",
      "wiring/slack-worker.ts",
      /company: deps\.company/,
    ],
  ];

/** What passes them on, or shows what they left, between the two. */
const PASSED: readonly (readonly [
  place: string,
  file: string,
  text: RegExp,
])[] = [
  [
    "work a conversation hands on",
    "platform/src/conversations/handoff-tool.ts",
    /deps\.checked && \{ checked: deps\.checked \}/,
  ],
  [
    "Slack's window of handed-on work",
    "adapters/chat/slack/src/slack-handoff-line.ts",
    /line: await handoffLineByRules\(deps\.company, app\.workspaceId, line\)/,
  ],
  [
    "Slack's line of handed-on work",
    "adapters/chat/slack/src/slack-handoff-outbox.ts",
    /const shown = await handoffLineByRules\([^)]*\);[^;]*slackHandoffLineBlocks\(\{\s*locale,\s*line: shown,/,
  ],
  [
    "Slack's line, by the pass that sends it",
    "adapters/chat/slack/src/slack-outbox.ts",
    /codeChannels: deps\.codeChannels,\s*company: deps\.company,/,
  ],
];

async function masking(): Promise<Map<string, string>> {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-co", "--exclude-standard", "-z"],
    { cwd: root },
  );
  expect(listed.exitCode).toBe(0);
  const files = new Map<string, string>();
  for (const path of listed.stdout.toString().split("\0")) {
    if (!SERVER.test(path) || !path.endsWith(".ts") || isTest(path)) continue;
    const file = Bun.file(join(root, path));
    if (!(await file.exists())) continue;
    const source = await file.text();
    if (MASKS.test(source)) files.set(path, source);
  }
  return files;
}

describe("the places a text is masked at", () => {
  test("are each in the table", async () => {
    expect([...(await masking()).keys()].sort()).toEqual(
      [...BY_WORKSPACE, ...BESIDE].sort(),
    );
  });

  test("ask the workspace's rules where the table says so", async () => {
    const files = await masking();
    expect(
      BY_WORKSPACE.filter((path) => !BY_RULES.test(files.get(path) ?? "")),
    ).toEqual([]);
  });

  test.each(WIRED)("%s: gets the rules in use", async (_place, file, text) => {
    expect(
      await Bun.file(join(root, "apps/control-host/src", file)).text(),
    ).toMatch(text);
  });

  test.each(PASSED)("%s: passes them on", async (_place, file, text) => {
    expect(await Bun.file(join(root, "packages", file)).text()).toMatch(text);
  });
});
