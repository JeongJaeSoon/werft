import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Readable, Writable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
  type HookCallback,
  type Options,
  type PostToolUseFailureHookInput,
  type PostToolUseHookInput,
  type Query,
  query,
  type Settings,
  type SpawnedProcess,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import {
  allowCoversFolder,
  CONVERSATION_TOOL_SERVER,
  dependsOnFolder,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import type {
  EndedCommand,
  RepositoryGuide,
  RuntimeProcessObserver,
  ToolDecisionObserver,
} from "@werft-ai/runtime-core";
import { liveAutoMode, type PLATFORM_AUTO_MODE } from "./auto-mode.ts";
import { backgroundNote, TOLD_TOO_EARLY } from "./background-note.ts";
import { BuiltinToolValues, FILES_BLOCKED } from "./builtin-tools.ts";
import {
  ALLOWED_ELSEWHERE,
  allowedNote,
  blockedNote,
  CARRIED,
  ClassifierGrants,
  classifierLimitOf,
  classifierOf,
  ELSEWHERE,
  heldAsk,
  refusedAtLimit,
  refusedByPeople,
  refusedNote,
} from "./classifier-grants.ts";
import type { ClaudeRuntimeConfig } from "./config.ts";
import type { DriverRun, RuntimeHooks } from "./driver.ts";
import { engineGuardPath, waitForEngineGuard } from "./engine-guard.ts";
import {
  engineAllowedTools,
  isGitHubTool,
  MCP_RESOURCE_TOOLS,
  modeSettings,
  TOOL_SEARCH_TOOL,
  withdrawableGitHubTrust,
} from "./engine-settings.ts";
import { leftOutFor, unavailableLines } from "./mcp-failures.ts";
import { MirrorProgress } from "./mirror-progress.ts";
import { expectedPluginSkills } from "./plugin-skills.ts";
import {
  ENGINE_API_KEY_DESCRIPTOR,
  engineApiKey,
  type RuntimePolicy,
  runtimeEnvironment,
  validateRuntimeConfig,
} from "./profile.ts";
import { PROGRESS_TOOL, ProgressReminder } from "./progress-reminder.ts";
import {
  askThrough,
  relayedToolDescriptions,
  unlistedServers,
} from "./remote-mcp.ts";
import { firstInputHooks, guideHooks } from "./repository-guides.ts";
import {
  resumeNotice,
  resumeTexts,
  systemPromptAppend,
} from "./repository-instructions.ts";
import { ResumedHistory } from "./resumed-history.ts";
import { GO_ON_AFTER_A_RULE, ruleRefusalNote } from "./rule-refusals.ts";
import { ClaudeSdkRun, InputStream } from "./run.ts";
import { offerableRules } from "./session-rules.ts";
import {
  ATTACH_TOOL,
  attachedValuesHook,
  shellEnvironmentPaths,
  startShellEnvironment,
} from "./shell-environment.ts";
import { SUBAGENT_MESSAGE_TOOL } from "./subagents.ts";
import { ToolDecisions } from "./tool-decisions.ts";
import { TurnLedger } from "./turn-ledger.ts";
import { WAKEUP_TOOL } from "./wakeups.ts";
import { workingFolder } from "./working-folder.ts";
import {
  isShellRule,
  RULES_SIZE,
  refusedFileNames,
  rulesSize,
  type WorkspaceRules,
  workspaceRules,
} from "./workspace-permissions.ts";

const MIN_BUDGET_USD = 0.000001;

const SETTINGS_SCHEMA =
  "https://json.schemastore.org/claude-code-settings.json";

/**
 * Where a start's merged settings go: beside the engine's own state, outside
 * the checkout, so neither the repository nor its history carries them.
 */
export function engineSettingsPath(
  config: Pick<ClaudeRuntimeConfig, "claudeConfigDir">,
): string {
  return join(config.claudeConfigDir, "launcher-settings.json");
}

/** Deny rules that keep the agent from editing the settings file it runs under. */
export function settingsFileDenyRules(path: string, home: string): string[] {
  const rules = [`Edit(/${path})`];
  const fromHome = relative(home, path);
  if (
    fromHome !== "" &&
    !fromHome.startsWith("..") &&
    !fromHome.startsWith(sep)
  ) {
    rules.unshift(`Edit(~/${fromHome})`);
  }
  return rules;
}

/**
 * Deny rules for the folder where the engine writes the mods it creates during
 * a session. A mod written there runs ahead of tool decisions, so the engine's
 * file tools must not write into it. The engine also applies these rules to a
 * shell write whose target it can tell, such as a redirect or `cp`, but not to
 * every one: a script can write the file from inside an interpreter. The
 * documented folder sits under `~/.claude`, and the engine may place it under
 * its config directory instead, so both are denied. The engine checks every
 * file write against `Edit` rules and matches no path on a `Write` rule.
 */
export function devModsDenyRules(
  config: Pick<ClaudeRuntimeConfig, "claudeConfigDir" | "home">,
): string[] {
  const folders = new Set([
    join(config.claudeConfigDir, "dev-mods"),
    join(config.home, ".claude", "dev-mods"),
  ]);
  const rules: string[] = [];
  for (const folder of folders) {
    rules.push(`Edit(/${folder}/**)`);
    const fromHome = relative(config.home, folder);
    if (
      fromHome !== "" &&
      !fromHome.startsWith("..") &&
      !fromHome.startsWith(sep)
    ) {
      rules.push(`Edit(~/${fromHome}/**)`);
    }
  }
  return rules;
}

/**
 * Writes the settings to a fresh file and returns its path for the engine's
 * `--settings`. Rewritten on every start, so an edit made during a session
 * never outlives the engine that made it. The old file is removed first and
 * the new one created exclusively, so a link left in its place is not
 * followed.
 */
export function writeEngineSettings(
  config: Pick<
    ClaudeRuntimeConfig,
    "claudeConfigDir" | "commandsFile" | "home"
  >,
  settings: Record<string, unknown>,
): string {
  const path = engineSettingsPath(config);
  const { commandsFile } = config;
  const shell = shellEnvironmentPaths(config);
  const permissions = (settings.permissions ?? {}) as { deny?: string[] };
  const file = {
    $schema: SETTINGS_SCHEMA,
    ...settings,
    permissions: {
      ...permissions,
      deny: [
        ...(permissions.deny ?? []),
        ...[
          path,
          shell.loader,
          shell.values,
          ...(commandsFile === undefined ? [] : [commandsFile]),
        ].flatMap((file) => settingsFileDenyRules(file, config.home)),
        ...devModsDenyRules(config),
      ],
    },
  };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  rmSync(path, { force: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  return path;
}

// The platform attributes commits and pull requests itself. Flag settings
// outrank a repository's `.claude/settings.json`, so a project cannot turn
// the engine's own signature back on.
const ENGINE_ATTRIBUTION_OFF = { commit: "", pr: "", sessionUrl: false };

// The engine's `language` setting takes a language name, not a code.
const ENGINE_LANGUAGE_NAMES = {
  ko: "korean",
  en: "english",
  ja: "japanese",
} as const;

// Not a person's refusal: the platform could not record that the
// checkpoint this turn waits on no longer holds once the tool runs.
const ADMISSION_GUARD_REFUSED = agentErrorJson(
  agentError("CALL_NOT_STARTED", {
    fill: { why: "That it was starting could not be recorded" },
  }),
);

const SKILL_SET_UNCONFIRMED = agentErrorJson(
  agentError("SESSION_NOT_GUARDED", {
    fill: { why: "the engine's skills are not those of the session" },
  }),
);

export const RULES_NOT_LOADED = agentErrorJson(
  agentError("SESSION_NOT_GUARDED", {
    fill: { why: "the permission rules that guard it could not be loaded" },
  }),
);

const TOOL_NOT_GIVEN = agentErrorJson(agentError("TOOL_NOT_GIVEN"));

export function refusedFileNote(
  call: { tool_name: string; tool_use_id: string },
  names: readonly string[],
): string {
  const note = `${call.tool_name} (${call.tool_use_id}) was refused because of a file name: ${names.map((name) => JSON.stringify(name)).join(", ")}. A file with such a name holds secrets, so no tool opens or writes it here. For the names of the settings it holds, read a sample file beside it or the code that uses them; what else the work needs of it, the user can look up and say, when it is no secret. When you tell the user, name the file.`;
  return call.tool_name === "Bash" ? `${note} ${CODE_AND_NO_FILE}` : note;
}

/**
 * What the model is told of the calls of one batch that rules refused.
 * `otherwise` holds those that ran or that something else refused, as the hooks
 * saw them: a result's words do not say which it was.
 */
export function rulesNotes(
  calls: readonly Parameters<typeof ruleRefusalNote>[0][],
  otherwise: ReadonlySet<string>,
): string[] {
  const notes = calls.flatMap((call) => {
    if (otherwise.has(call.tool_use_id)) return [];
    const names = refusedFileNames(call);
    const rule = ruleRefusalNote(call, names.length > 0);
    return [
      ...(names.length > 0 ? [refusedFileNote(call, names)] : []),
      ...(rule === undefined ? [] : [rule]),
    ];
  });
  return notes.length === 0 ? [] : [...notes, GO_ON_AFTER_A_RULE];
}

/** A shell line is matched as text, so code in it can read as such a name. */
const CODE_AND_NO_FILE =
  "Only if that text is code in your command and names no file: edit the source file that holds the code with the file editing tool, or look for the code with the built-in search. If it does name a file, do not try to reach that file or its contents in any other way.";

const CLASSIFIER_ALLOW_REASON =
  "A person allowed this call once after auto mode refused it";
const ALWAYS_ASKED_REASON =
  "This agent's settings ask a person about each call of this tool";

// The longest a request may wait (pending_request_ttl_sec, 7 days), with room
// for its registration.
const PERSON_WAIT_TIMEOUT_SEC = 7 * 24 * 60 * 60 + 10 * 60;

// The engine's own is a minute, which a host's precheck may take by itself.
const PRE_TOOL_HOOK_TIMEOUT_SEC = 3 * 60;

// How long a refusal set aside for a park is held for the interrupt that
// cuts its turn; past it the refusal goes to the model as the engine gave it.
const PARK_CUT_HOLD_MS = 10_000;

function abortedWithin(signal: AbortSignal, ms: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** The SDK driver `ClaudeAgentRuntime` wraps. */
export class ClaudeSdkRuntime {
  constructor(
    private readonly policy: RuntimePolicy,
    private readonly processObserver?: RuntimeProcessObserver,
    private readonly launch: typeof query = query,
    private readonly toolDecisions?: ToolDecisionObserver,
  ) {}

  start(config: ClaudeRuntimeConfig, hooks: RuntimeHooks): DriverRun {
    validateRuntimeConfig(config, this.policy);
    const expectedSkills =
      config.plugins === undefined || config.plugins.length === 0
        ? undefined
        : expectedPluginSkills(config.plugins);
    const ledger = new TurnLedger(config.resume);
    const mirror =
      config.sessionStore === undefined
        ? undefined
        : new MirrorProgress(ledger.subagents);
    const { history, launched } = resumedHistory(
      mirror === undefined || config.sessionStore === undefined
        ? config
        : { ...config, sessionStore: mirror.watch(config.sessionStore) },
    );
    const guides = hooks.repositoryGuides?.();
    const input = new InputStream(resumeNotice(config));
    const abortController = new AbortController();
    let rules: ReturnType<typeof liveAutoMode> | undefined;
    const writesToGitHub = (tool: string) =>
      tool === "Bash" || isGitHubTool(tool);
    const options = buildSdkOptions(
      launched,
      {
        ...hooks,
        liveRules: {
          sentBack: async (tool, agentId) =>
            (writesToGitHub(tool) && (await rules?.sentBack(agentId))) || null,
          judges: (tool) => isGitHubTool(tool) && rules?.withdrawn() === true,
        },
      },
      ledger,
      abortController,
      this.processObserver,
      this.toolDecisions,
      guides,
    );
    if (hooks.onMcpAsk !== undefined) {
      askThrough(launched.mcpServers, {
        ask: hooks.onMcpAsk,
        takeAllowed: hooks.takeAllowed,
        ...(config.responseLanguage === undefined
          ? {}
          : { language: config.responseLanguage }),
      });
    }
    if (launched.mcpServers !== undefined) {
      const peopleTold = new Set<string>();
      const tellUnlisted: HookCallback = async () => {
        const unlisted = await unlistedServers(launched.mcpServers);
        for (const { server, error } of unlisted) {
          const why = leftOutFor(error);
          if (server === null || peopleTold.has(`${server} ${why}`)) continue;
          peopleTold.add(`${server} ${why}`);
          hooks.mcpServerLeftOut?.(server, why);
        }
        const told = unavailableLines(unlisted.map(({ error }) => error));
        return told === undefined
          ? {}
          : {
              hookSpecificOutput: {
                hookEventName: "UserPromptSubmit",
                additionalContext: told,
              },
            };
      };
      options.hooks = {
        ...options.hooks,
        UserPromptSubmit: [{ hooks: [tellUnlisted] }],
      };
    }
    const shell = startShellEnvironment(launched, options.env ?? {});
    if (hooks.repositoryEnvironments !== undefined) {
      options.hooks?.PostToolUse?.push({
        matcher: ATTACH_TOOL,
        hooks: [attachedValuesHook(hooks.repositoryEnvironments, shell.attach)],
      });
    }
    if (hooks.repositoryGuides !== undefined && guides !== undefined) {
      const later = guideHooks(hooks.repositoryGuides, guides, ATTACH_TOOL);
      options.hooks?.PostToolUse?.push(later.PostToolUse);
      options.hooks = {
        ...options.hooks,
        SessionStart: [later.SessionStart],
        SubagentStart: [
          ...(options.hooks?.SubagentStart ?? []),
          later.SubagentStart,
        ],
      };
    }
    const resumed = firstInputHooks(resumeTexts(config, guides));
    options.hooks = {
      ...options.hooks,
      UserPromptSubmit: [
        ...(options.hooks?.UserPromptSubmit ?? []),
        ...(resumed.hooks.length > 0 ? [resumed] : []),
        input.notices.matcher,
      ],
    };
    const { autoMode, permissions } = options.settings as {
      autoMode?: typeof PLATFORM_AUTO_MODE;
      permissions: WorkspaceRules;
    };
    const { allowRules, privateRepositories } = hooks;
    if ((allowRules ?? privateRepositories) && autoMode !== undefined) {
      const { ask, deny } = workspaceRules(launched.cwd, { auto: true });
      const without = [
        ...(launched.disallowedTools ?? []),
        ...new BuiltinToolValues(launched).gone,
      ];
      const under = (told: typeof PLATFORM_AUTO_MODE) => ({
        autoMode: told,
        room:
          RULES_SIZE -
          rulesSize({ ask, deny: [...deny, ...without] }, told, launched),
      });
      const trust =
        privateRepositories === undefined
          ? undefined
          : withdrawableGitHubTrust(launched.trustedTools ?? [], {
              permissions,
              autoMode,
            });
      if (trust !== undefined) {
        options.settings = {
          ...(options.settings as Settings),
          ...trust.launched,
        };
      }
      const live = liveAutoMode(
        { ...trust?.trusted, ...under(autoMode) },
        trust && { ...trust.judged, ...under(trust.judged.autoMode) },
        { allowRules, privateRepositories },
        (told) =>
          sdkQuery.applyFlagSettings(
            told as Parameters<Query["applyFlagSettings"]>[0],
          ),
        {
          allowRules: hooks.allowRulesLeftOut,
          privateRepositories: hooks.privateRepositoriesLeftOut,
        },
      );
      if (privateRepositories !== undefined) rules = live;
      const asRequestStarts: HookCallback = (input) =>
        live.asRequestStarts(input);
      options.hooks = {
        ...options.hooks,
        UserPromptSubmit: [
          ...(options.hooks?.UserPromptSubmit ?? []),
          { hooks: [live.asInputStarts] },
        ],
        PostToolUse: [
          ...(options.hooks?.PostToolUse ?? []),
          { matcher: ATTACH_TOOL, hooks: [live.afterAttach] },
        ],
        PostToolBatch: [
          ...(options.hooks?.PostToolBatch ?? []),
          { hooks: [asRequestStarts] },
        ],
        SubagentStart: [
          ...(options.hooks?.SubagentStart ?? []),
          { hooks: [asRequestStarts] },
        ],
      };
    }
    const sdkQuery: Query = this.launch({
      prompt: input,
      options: {
        ...options,
        env: { ...options.env, ...shell.variables },
        settings: writeEngineSettings(
          launched,
          options.settings as Record<string, unknown>,
        ),
        // Leaves the engine's bundled skills out of the model's listing and
        // has its Skill tool refuse them; left out, the engine offers them all.
        skills: expectedSkills?.all ?? [],
      },
    });
    return new ClaudeSdkRun(
      config.correlationId,
      input,
      sdkQuery,
      abortController,
      history,
      ledger,
      () => relayedToolDescriptions(launched.mcpServers),
      mirror,
      expectedSkills,
    );
  }
}

/** Where the transcript a resumed run continues comes from, read the way the engine reads it. */
function resumedHistory(config: ClaudeRuntimeConfig): {
  history: ResumedHistory;
  launched: ClaudeRuntimeConfig;
} {
  if (config.mode !== "resume") {
    return { history: ResumedHistory.empty(), launched: config };
  }
  if (config.sessionStore !== undefined) {
    const { history, store } = ResumedHistory.watching(config.sessionStore);
    return { history, launched: { ...config, sessionStore: store } };
  }
  // validateRuntimeConfig let a store-less resume through only as a local one.
  return {
    history: ResumedHistory.fromLocalDisk(
      config.claudeConfigDir,
      config.cwd,
      config.resume,
    ),
    launched: config,
  };
}

// The engine's words when its WebFetch host check with api.anthropic.com
// got no answer it could use; it then fetches nothing and does not retry.
const WEB_FETCH_PREFLIGHT_FAILURE =
  /Unable to verify if domain \S+ is safe to fetch/;

export const WEB_FETCH_PREFLIGHT_NOTE =
  "This WebFetch call failed before reaching its target: the engine checks each host with api.anthropic.com first, and that check could not be completed. Retrying will not help while the check is unreachable. When you tell the user the fetch failed, say in the language you answer in that the domain check before the fetch could not be reached, and that it can be turned off in the settings. A workspace owner can turn the check off in the workspace settings; the egress allowlist still limits what can be fetched.";

export function isWebFetchPreflightFailure(
  tool: string,
  error: string,
): boolean {
  return tool === "WebFetch" && WEB_FETCH_PREFLIGHT_FAILURE.test(error);
}

/** What the engine says of a shell call that ended, whichever way it did. */
function endedCommand(
  input: PostToolUseHookInput | PostToolUseFailureHookInput,
): EndedCommand {
  const { stdout, stderr } = recordOf(
    input.hook_event_name === "PostToolUse" ? input.tool_response : undefined,
  );
  const said =
    input.hook_event_name === "PostToolUse" ? [stdout, stderr] : [input.error];
  return {
    command: String(recordOf(input.tool_input).command ?? ""),
    output: said.filter((text) => typeof text === "string").join("\n"),
    tookMs: input.duration_ms ?? 0,
  };
}

const MONITOR_TOOL = "Monitor";
/**
 * Every field of the engine's Monitor input that names what it watches.
 * Only `command` is admitted: it runs as the engine's child, through the
 * egress proxy like Bash. Any other source the engine opens itself.
 */
export const MONITOR_SOURCE_FIELDS = ["command", "ws"] as const;
export const MONITOR_SOURCE_REFUSED = agentErrorJson(
  agentError("CALL_NOT_TAKEN", {
    fill: { why: "Monitor watches only a command's output here" },
  }),
);

export function monitorSourceAllowed(input: Record<string, unknown>): boolean {
  return (
    typeof input.command === "string" &&
    input.command !== "" &&
    MONITOR_SOURCE_FIELDS.every(
      (field) => field === "command" || input[field] === undefined,
    )
  );
}

// Marked as the person's so the model neither reads it as tool output nor
// dismisses it as an injection riding on one.
function approverNote(note: string): string {
  return `The user approved this tool call and gave you this instruction with the approval. Follow it from here on:\n${note}`;
}

const SUBAGENT_TOOL = "Agent";

/**
 * What the engine adds by itself to a subagent's tools, whatever `tools` says:
 * in auto mode a subagent's report reaches its caller through this call alone.
 */
const SUBAGENT_OWN_TOOLS = ["SubagentHandback"];

const startsSubagents = (config: ClaudeRuntimeConfig) =>
  config.tools.includes(SUBAGENT_TOOL) &&
  config.disallowedTools?.includes(SUBAGENT_TOOL) !== true;

export function buildSdkOptions(
  config: ClaudeRuntimeConfig,
  hooks: RuntimeHooks,
  ledger = new TurnLedger(config.resume),
  abortController = new AbortController(),
  processObserver?: RuntimeProcessObserver,
  toolDecisions?: ToolDecisionObserver,
  guides?: readonly RepositoryGuide[],
): Options {
  const decisions = new ToolDecisions(toolDecisions);
  const trustedTools = new Set(config.trustedTools ?? []);
  const servedTools = new Set(config.servedTools ?? []);
  // The built-in `werft` server's resources are the only ones a relay passes
  // on, so these tools reach no other server's.
  const werftResources = servedTools.size > 0 ? MCP_RESOURCE_TOOLS : [];
  // The built-in `werft` server's tools are in no release's list.
  const permittedTools = new Set([...config.tools, ...servedTools]);
  const engineTools = [
    ...werftResources,
    // A conversation is short and each of its tools is one it may need at
    // once, so its definitions are all sent.
    ...([...permittedTools].some(
      (tool) =>
        tool.startsWith("mcp__") &&
        !tool.startsWith(`mcp__${CONVERSATION_TOOL_SERVER}__`),
    )
      ? [TOOL_SEARCH_TOOL]
      : []),
    // What goes on with a subagent whose call waited on a person in a turn
    // that was parked.
    ...(startsSubagents(config) ? [SUBAGENT_MESSAGE_TOOL] : []),
  ];
  for (const tool of [
    ...engineTools,
    ...(startsSubagents(config) ? SUBAGENT_OWN_TOOLS : []),
  ]) {
    permittedTools.add(tool);
  }
  // The platform's own tools pass the engine's permission stage by these
  // exact allow rules, never by a hook's allow. Plan mode gets none.
  const ruleAllowed = new Set(
    config.permissionMode === "plan"
      ? []
      : engineAllowedTools([...trustedTools, ...servedTools]),
  );
  const bypass = config.permissionMode === "bypassPermissions";
  // Neither mode calls canUseTool for a call it lets through.
  const unattended = bypass || config.permissionMode === "auto";
  const settings = {
    attribution: ENGINE_ATTRIBUTION_OFF,
    // A repository's settings could name models for the engine to go to.
    fallbackModel: [],
    // A skill is text: a command in its body never runs because it was called.
    disableSkillShellExecution: true,
    ...(config.responseLanguage === undefined
      ? {}
      : { language: ENGINE_LANGUAGE_NAMES[config.responseLanguage] }),
    ...(config.skipWebFetchPreflight === true
      ? { skipWebFetchPreflight: true }
      : {}),
    // Flag settings outrank a repository's own, so a project cannot move the
    // folder; with the folder unnamed the engine would pick one of its own.
    ...(config.memoryDirectory === undefined
      ? {}
      : {
          autoMemoryEnabled: true,
          autoMemoryDirectory: config.memoryDirectory,
        }),
    ...modeSettings({
      cwd: config.cwd,
      permissionMode: config.permissionMode,
      trusted: trustedTools.size > 0,
      allowedTools: ruleAllowed,
      ...(werftResources.length === 0
        ? {}
        : { resourceServer: WERFT_MCP_SERVER }),
    }),
  };
  // Outside auto the engine judges by the rules itself and sends them nowhere.
  const judgedRules =
    config.permissionMode === "auto" && "permissions" in settings
      ? settings.permissions
      : undefined;
  const autoMode = "autoMode" in settings ? settings.autoMode : undefined;
  const rulesNotLoaded =
    judgedRules !== undefined &&
    autoMode !== undefined &&
    rulesSize(judgedRules, autoMode, config) > RULES_SIZE;
  // Rules of any length fit the settings, but not one argument on Linux.
  const asArgument = (rule: string) => !rulesNotLoaded && isShellRule(rule);
  const builtin = new BuiltinToolValues(config);
  const disallowed = [
    ...(judgedRules?.deny.filter(asArgument) ?? []),
    ...new Set([...(config.disallowedTools ?? []), ...builtin.gone]),
  ];
  const notes = new Map<string, string>();
  // Where each call that has not settled was made. The ask itself does not
  // say: the engine names it to the hooks alone.
  const folders = new Map<string, string | null>();
  const folderOf = (cwd: string | undefined) =>
    cwd === undefined ? undefined : workingFolder(config.cwd, cwd);
  // Calls that ended in any other way than by a rule, until their batch does.
  // The engine runs PostToolUse or PostToolUseFailure for every call that ran
  // and none for one a rule refused.
  const notByRule = new Set<string>();
  const progress = new ProgressReminder();
  const settle: HookCallback = async (input) => {
    if (!("tool_use_id" in input)) return {};
    notByRule.add(input.tool_use_id);
    folders.delete(input.tool_use_id);
    ledger.toolSettled(input.tool_use_id);
    decisions.ran(input.tool_use_id);
    // Only the main thread wakes on its own; a subagent's call is not
    // the engine's wakeup.
    if (
      input.hook_event_name === "PostToolUse" &&
      input.tool_name === WAKEUP_TOOL &&
      input.agent_id === undefined
    ) {
      hooks.wakeupScheduled?.(input.tool_use_id, input.tool_response);
    }
    if (
      input.hook_event_name === "PostToolUse" &&
      input.tool_name === PROGRESS_TOOL
    ) {
      const { steps } = recordOf(input.tool_input);
      progress.noteWritten(Array.isArray(steps) ? steps : []);
    }
    if (hooks.endsTurn?.() === true) return { continue: false };
    const note = notes.get(input.tool_use_id);
    notes.delete(input.tool_use_id);
    const preflight =
      input.hook_event_name === "PostToolUseFailure" &&
      isWebFetchPreflightFailure(input.tool_name, input.error)
        ? WEB_FETCH_PREFLIGHT_NOTE
        : undefined;
    const ran =
      input.hook_event_name === "PostToolUse" ||
      input.hook_event_name === "PostToolUseFailure";
    if (note !== undefined) hooks.noteSettled?.(input.tool_use_id, ran);
    if (!ran) return {};
    const under = [
      note === undefined ? undefined : approverNote(note),
      preflight,
      input.hook_event_name === "PostToolUse" &&
      input.tool_name === PROGRESS_TOOL &&
      recordOf(input.tool_input).tell_now === true &&
      ledger.pendingUuids().length > 0
        ? TOLD_TOO_EARLY
        : undefined,
      input.tool_name === "Bash"
        ? await hooks.commandEnded?.(endedCommand(input)).catch(() => undefined)
        : input.hook_event_name === "PostToolUse"
          ? await hooks
              .toolRan?.(
                input.tool_name,
                input.tool_input as Record<string, unknown>,
              )
              .catch(() => undefined)
          : undefined,
      ...(hooks.takeNotes?.() ?? []),
    ].filter((text) => text !== undefined);
    if (under.length === 0) return {};
    return {
      hookSpecificOutput: {
        hookEventName: input.hook_event_name,
        additionalContext: under.join("\n\n"),
      },
    };
  };
  // The call counts as running until the subagent it woke has its answer.
  const settleWoken: HookCallback = async (input, toolUseId, options) => {
    if (input.hook_event_name === "PostToolUse") {
      const { to } = recordOf(input.tool_input);
      await ledger.subagents.firstAnswer(String(to), options.signal);
    }
    return settle(input, toolUseId, options);
  };
  const grants = new ClassifierGrants();
  // Calls auto mode refused whose batch has not reached the model yet: null
  // for one a person allowed, how they refused it, or BLOCKED if nobody
  // answered.
  const BLOCKED = Symbol("blocked");
  const untold = new Map<string, string | null | typeof BLOCKED>();
  ledger.onResult(() => {
    grants.turnEnded({ unprompted: ledger.endedUnprompted() });
    untold.clear();
    progress.turnEnded();
  });
  ledger.onUnpromptedStart(() => hooks.unpromptedAnswerBegan?.());
  if (config.classifierApproval === true) {
    ledger.carryAnswers = (answers) =>
      grants.carry(answers, { midAnswer: ledger.answeringUnprompted() });
  }
  const askOfRefusal: HookCallback = async (input, _toolUseId, { signal }) => {
    if (
      config.classifierApproval !== true ||
      input.hook_event_name !== "PermissionDenied"
    ) {
      return {};
    }
    untold.set(input.tool_use_id, BLOCKED);
    // The call a person's allow went to was refused anyway: that allow is
    // spent, and the refusal stands without asking again.
    const spent = grants.dropReserved(input.tool_use_id);
    const tool = input.tool_name;
    const toolInput = recordOf(input.tool_input);
    // A judged refusal goes back to the model with its reason, and the
    // engine asks a person itself once they keep coming (`refusedAtLimit`).
    // One its check gave no verdict on, the engine never asks about.
    const classifier = classifierOf(input.reason);
    if (classifier.verdict === "blocked") {
      decisions.decide({
        toolUseId: input.tool_use_id,
        tool,
        input: toolInput,
        decision: "deny",
        basis: "hook_deny",
        classifierBlocked: true,
      });
      return {};
    }
    const key = grants.keyOf(tool, toolInput, input.agent_id);
    if (
      spent ||
      key === null ||
      grants.refusalOf(key) !== undefined ||
      !permittedTools.has(tool)
    ) {
      return {};
    }
    // The engine holds the refusal until this returns, and the model hears
    // of it only then: until then the call waits on a person.
    ledger.refusalWaiting(input.tool_use_id, input.agent_id);
    const folder = folderOf(input.cwd);
    const decision = await progress.waiting(
      hooks.onPermission({
        ...(folder === undefined ? {} : { folder }),
        ...(input.agent_id === undefined ? {} : { subagent: input.agent_id }),
        input: toolInput,
        requestId: `permission-denied:${input.tool_use_id}`,
        signal,
        tool,
        toolUseId: input.tool_use_id,
        classifier,
      }),
    );
    if (decision.behavior === "deny" && decision.interrupt === true) {
      // Set aside for a park, not refused by anyone. The refusal is held
      // until the interrupt that comes beside it aborts this hook, so the
      // model is asked for no next step in between.
      await abortedWithin(signal, PARK_CUT_HOLD_MS);
      return {};
    }
    if (decision.behavior === "deny" && decision.byPeople === true) {
      grants.refuseByPeople(key, decision.message);
      untold.set(input.tool_use_id, decision.message);
      return {};
    }
    if (decision.behavior !== "allow" || decision.approval === undefined) {
      grants.refuse(key);
      return {};
    }
    grants.allow(
      key,
      decision.approval,
      dependsOnFolder(tool, toolInput) ? folder : undefined,
    );
    untold.set(input.tool_use_id, null);
    return {
      hookSpecificOutput: {
        hookEventName: "PermissionDenied" as const,
        retry: true,
      },
    };
  };
  const settleRefused: HookCallback = async (input, toolUseId, options) => {
    if (!("tool_use_id" in input)) return {};
    notByRule.add(input.tool_use_id);
    folders.delete(input.tool_use_id);
    if (notes.delete(input.tool_use_id)) {
      hooks.noteSettled?.(input.tool_use_id, false);
    }
    decisions.refusedByEngine(input.tool_use_id);
    try {
      return await askOfRefusal(input, toolUseId, options);
    } finally {
      ledger.permissionSettled(input.tool_use_id);
      ledger.toolRefused(input.tool_use_id);
    }
  };
  // The engine's retry note leaves the retry to whether the user asked for
  // the call, and its refusal does not say people were asked: the model
  // hears from this what they answered, and how to speak of a refusal to the
  // user. Nor does a rule's refusal say what it was about.
  const tellAnswered: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolBatch") return {};
    const allowed: typeof input.tool_calls = [];
    const blocked: typeof input.tool_calls = [];
    const told: string[] = [];
    const others: typeof input.tool_calls = [];
    for (const call of input.tool_calls) {
      // No hook of its own ends a call that a rule refused.
      folders.delete(call.tool_use_id);
      const said = untold.get(call.tool_use_id);
      if (said === undefined) {
        others.push(call);
        continue;
      }
      untold.delete(call.tool_use_id);
      if (said === null) allowed.push(call);
      else if (said === BLOCKED) blocked.push(call);
      else told.push(refusedNote(call, said));
    }
    told.push(...rulesNotes(others, notByRule));
    for (const call of input.tool_calls) notByRule.delete(call.tool_use_id);
    if (blocked.length > 0) told.push(blockedNote(blocked));
    if (allowed.length > 0) told.unshift(allowedNote(allowed));
    // The note is the main thread's to write.
    const old =
      input.agent_id === undefined && servedTools.has(PROGRESS_TOOL)
        ? progress.due()
        : undefined;
    if (old !== undefined) told.push(old);
    if (told.length === 0) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolBatch" as const,
        additionalContext: told.join("\n\n"),
      },
    };
  };
  return {
    abortController,
    canUseTool: async (tool, toolInput, options) => {
      // A denied tool never runs and no PostToolUse follows, so the gate
      // settles it here rather than waiting on a tool_result.
      const deny = (message: string, basis: "not_permitted" | "hook_deny") => {
        notByRule.add(options.toolUseID);
        ledger.toolRefused(options.toolUseID);
        decisions.decide({
          toolUseId: options.toolUseID,
          tool,
          input: toolInput,
          decision: "deny",
          basis,
        });
        return {
          behavior: "deny" as const,
          message,
          toolUseID: options.toolUseID,
        };
      };
      if (!permittedTools.has(tool)) {
        return deny(TOOL_NOT_GIVEN, "not_permitted");
      }
      // The call PreToolUse handed a person's allow to, after auto mode
      // refused the same call.
      const key = grants.keyOf(tool, toolInput, options.agentID);
      const granted = grants.take(options.toolUseID, key);
      if (
        granted !== undefined &&
        granted !== CARRIED &&
        granted !== ELSEWHERE
      ) {
        decisions.decide({
          toolUseId: options.toolUseID,
          tool,
          input: toolInput,
          decision: "allow",
          basis: "approval",
          approval: granted,
        });
        return { behavior: "allow" as const, toolUseID: options.toolUseID };
      }
      // Every permission prompt the engine raises goes to a person: what the
      // engine and its auto classifier did not let through is not judged here.
      const admission = ledger.permissionStarting(
        options.toolUseID,
        options.agentID,
      );
      if (!admission.allowed) return deny(admission.message, "hook_deny");
      decisions.answeredElsewhere(options.toolUseID);
      let allowed = false;
      try {
        // The engine says a rule would grant more than this ask's own verb.
        // An allow carried for a refused call is for that call alone.
        const asked = builtin.asks(tool);
        const suggestedRules =
          options.suppressAlwaysAllowRule || granted !== undefined || asked
            ? []
            : offerableRules(options.suggestions, permittedTools, {
                tool,
                input: toolInput,
              });
        const classifier =
          granted === ELSEWHERE
            ? ALLOWED_ELSEWHERE
            : config.classifierApproval === true
              ? refusedAtLimit(options)
              : undefined;
        const limit = classifier && classifierLimitOf(classifier.reason);
        const folder = folders.get(options.toolUseID);
        const decision = await progress.waiting(
          hooks.onPermission({
            ...(folder === undefined ? {} : { folder }),
            ...(options.agentID === undefined
              ? {}
              : { subagent: options.agentID }),
            input: toolInput,
            requestId: options.requestId,
            signal: options.signal,
            tool,
            toolUseId: options.toolUseID,
            ...(suggestedRules.length === 0 ? {} : { suggestedRules }),
            ...(classifier === undefined ? {} : { classifier }),
            ...(limit === undefined ? {} : { classifierLimit: limit }),
            ...(granted === ELSEWHERE || asked || heldAsk(options)
              ? { held: true as const }
              : {}),
            ...(granted === CARRIED ? { refusedBefore: true as const } : {}),
          }),
        );
        allowed = decision.behavior === "allow";
        if (decision.behavior === "allow") {
          // Handed out only for a call whose key is this one.
          if (granted === CARRIED) grants.confirmed(key as string);
          const { note, ...engine } = decision;
          if (note !== undefined) notes.set(options.toolUseID, note);
          return { ...engine, toolUseID: options.toolUseID };
        }
        const { byPeople, ...engine } = decision;
        // As a refusal the hook put to a person: only one set aside for a
        // park is nobody's.
        if (
          classifier !== undefined &&
          key !== null &&
          decision.interrupt !== true
        ) {
          if (byPeople === true) {
            grants.refuseByPeople(key, decision.message);
            engine.message = refusedByPeople(decision.message);
          } else {
            grants.refuse(key);
          }
        }
        return { ...engine, toolUseID: options.toolUseID };
      } finally {
        folders.delete(options.toolUseID);
        ledger.permissionSettled(options.toolUseID);
        if (!allowed) {
          notByRule.add(options.toolUseID);
          ledger.toolRefused(options.toolUseID);
        }
      }
    },
    cwd: config.cwd,
    ...(config.readableDirectories === undefined
      ? {}
      : { additionalDirectories: [...config.readableDirectories] }),
    env: runtimeEnvironment(config),
    // The checkpoint quiescence gate. PreToolUse runs for
    // every tool before the permission check, auto-allowed ones included, so
    // it is where a checkpoint lease refuses a new writer; the other three
    // are the ways a tool it admitted can end. It never answers allow: what
    // passes the permission check unasked does so by the engine's rules.
    hooks: {
      PreToolUse: [
        {
          timeout: PRE_TOOL_HOOK_TIMEOUT_SEC,
          hooks: [
            async (input) => {
              if (!("tool_use_id" in input)) return {};
              const toolName = "tool_name" in input ? input.tool_name : "";
              const toolInput =
                "tool_input" in input &&
                typeof input.tool_input === "object" &&
                input.tool_input !== null
                  ? (input.tool_input as Record<string, unknown>)
                  : {};
              const deny = (
                reason: string,
                basis: "not_permitted" | "hook_deny",
              ) => {
                notByRule.add(input.tool_use_id);
                decisions.decide({
                  toolUseId: input.tool_use_id,
                  tool: toolName,
                  input: toolInput,
                  decision: "deny",
                  basis,
                });
                return {
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse" as const,
                    permissionDecision: "deny" as const,
                    permissionDecisionReason: reason,
                  },
                };
              };
              if (rulesNotLoaded) return deny(RULES_NOT_LOADED, "hook_deny");
              if (!(await ledger.startConfirmed)) {
                return deny(SKILL_SET_UNCONFIRMED, "hook_deny");
              }
              // The allowlist canUseTool enforces has to hold here too, in
              // every mode: a session rule lets the engine pass a call
              // without asking canUseTool at all, and a hook deny binds
              // whatever the mode or the rules say.
              if (
                "tool_name" in input &&
                !permittedTools.has(input.tool_name)
              ) {
                return deny(TOOL_NOT_GIVEN, "not_permitted");
              }
              if (
                toolName === MONITOR_TOOL &&
                !monitorSourceAllowed(toolInput)
              ) {
                return deny(MONITOR_SOURCE_REFUSED, "hook_deny");
              }
              const value = await builtin.judge(toolName, toolInput);
              if (value === "block") return deny(FILES_BLOCKED, "hook_deny");
              if (toolName === SUBAGENT_MESSAGE_TOOL) {
                const unreachable = await ledger.subagents.refusalOf(
                  toolInput,
                  input.agent_id,
                );
                if (unreachable !== undefined) {
                  return deny(unreachable, "hook_deny");
                }
              }
              // The host's advice, before the call is admitted: a refusal
              // here is a call that never ran. A check that throws refuses
              // nothing.
              if ("tool_name" in input && hooks.precheckTool !== undefined) {
                const refusal = await hooks
                  .precheckTool(input.tool_name, toolInput)
                  .catch(() => null);
                if (refusal !== null) return deny(refusal, "hook_deny");
              }
              const sentBack =
                (await hooks.liveRules?.sentBack(toolName, input.agent_id)) ??
                null;
              if (sentBack !== null) return deny(sentBack, "hook_deny");
              const grantKey =
                config.classifierApproval === true
                  ? grants.keyOf(toolName, toolInput, input.agent_id)
                  : null;
              const refusal = () =>
                grantKey === null ? undefined : grants.refusalOf(grantKey);
              const stands = refusal();
              if (stands !== undefined) return deny(stands, "hook_deny");
              // A guard that lands while another is awaited is awaited too:
              // the call is admitted only past whichever the host holds now.
              let passed: ((id: string) => Promise<void>) | undefined;
              for (;;) {
                const guard = ledger.admissionGuard;
                if (guard === undefined || guard === passed) break;
                try {
                  await ledger.throughGuard(input.tool_use_id, guard);
                } catch {
                  return deny(ADMISSION_GUARD_REFUSED, "hook_deny");
                }
                passed = guard;
              }
              // Again: the same call may have taken the grant meanwhile.
              const refusedSince = refusal();
              if (refusedSince !== undefined) {
                return deny(refusedSince, "hook_deny");
              }
              const admission = ledger.toolStarting(input.tool_use_id);
              if (!admission.allowed)
                return deny(admission.message, "hook_deny");
              progress.toolStarted();
              const folder = folderOf(input.cwd);
              if (folder !== undefined) folders.set(input.tool_use_id, folder);
              // A person allowed this call once after auto mode refused it:
              // asking sends it to canUseTool, which spends the allow, in
              // place of the check that refused it. Rules still come first.
              // Made in another folder, it is asked of a person there.
              const allowedOnce =
                grantKey !== null &&
                grants.reserve(grantKey, input.tool_use_id, (given) =>
                  allowCoversFolder(toolName, toolInput, given, folder),
                );
              if (allowedOnce || value === "ask") {
                return {
                  hookSpecificOutput: {
                    hookEventName: "PreToolUse" as const,
                    permissionDecision: "ask" as const,
                    permissionDecisionReason: allowedOnce
                      ? CLASSIFIER_ALLOW_REASON
                      : ALWAYS_ASKED_REASON,
                  },
                };
              }
              // A tool the platform's allow rule names is credited to it once
              // it ran; a same-name ask goes to canUseTool, which reports
              // the person's answer instead.
              decisions.admitted(
                input.tool_use_id,
                toolName,
                toolInput,
                ruleAllowed.has(toolName) &&
                  hooks.liveRules?.judges(toolName) !== true
                  ? "trusted_tool"
                  : unattended
                    ? "permission_mode"
                    : "engine_internal",
              );
              return {};
            },
          ],
        },
      ],
      UserPromptSubmit: [
        {
          hooks: [
            async (input) => {
              if (input.hook_event_name !== "UserPromptSubmit") return {};
              const told = [
                builtin.note(),
                backgroundNote(
                  ledger,
                  input.prompt,
                  servedTools.has(PROGRESS_TOOL),
                ),
              ].filter((text) => text !== undefined);
              return told.length === 0
                ? {}
                : {
                    hookSpecificOutput: {
                      hookEventName: "UserPromptSubmit",
                      additionalContext: told.join("\n\n"),
                    },
                  };
            },
          ],
        },
      ],
      PostToolUse: [
        {
          hooks: [
            async (input, ...rest) =>
              "tool_name" in input && input.tool_name === SUBAGENT_MESSAGE_TOOL
                ? {}
                : settle(input, ...rest),
          ],
        },
        ...(startsSubagents(config)
          ? [
              {
                matcher: SUBAGENT_MESSAGE_TOOL,
                hooks: [settleWoken],
                timeout: PERSON_WAIT_TIMEOUT_SEC,
              },
            ]
          : []),
      ],
      PostToolUseFailure: [{ hooks: [settle] }],
      ...(startsSubagents(config)
        ? {
            SubagentStart: [
              {
                hooks: [
                  async (input) => {
                    if (input.hook_event_name !== "SubagentStart") return {};
                    const additionalContext = ledger.subagents.noteFor(
                      input.agent_id,
                    );
                    return additionalContext === undefined
                      ? {}
                      : {
                          hookSpecificOutput: {
                            hookEventName: "SubagentStart",
                            additionalContext,
                          },
                        };
                  },
                ],
              },
            ],
          }
        : {}),
      PermissionDenied: [
        {
          hooks: [settleRefused],
          // Long enough for the longest wait an installation may set: the
          // request's own expiry ends the wait, never this.
          ...(config.classifierApproval === true
            ? { timeout: PERSON_WAIT_TIMEOUT_SEC }
            : {}),
        },
      ],
      PostToolBatch: [{ hooks: [tellAnswered] }],
    },
    ...(config.maxBudgetUsd === undefined
      ? {}
      : {
          // The engine refuses 0 and exits before its first request. A
          // micro-dollar, the smallest amount the platform counts, stops the
          // turn at its first request instead, which is what nothing left means.
          maxBudgetUsd: Math.max(config.maxBudgetUsd, MIN_BUDGET_USD),
        }),
    // A long answer streams for minutes before its first whole block: the
    // pieces are how the host sees the model is still at work.
    includePartialMessages: true,
    ...(config.maxTurns === undefined ? {} : { maxTurns: config.maxTurns }),
    ...(config.mcpServers === undefined
      ? {}
      : { mcpServers: config.mcpServers as never }),
    model: config.model,
    pathToClaudeCodeExecutable: resolvePinnedClaudeExecutable(),
    permissionMode: config.permissionMode ?? "default",
    ...(bypass ? { allowDangerouslySkipPermissions: true } : {}),
    ...(config.plugins === undefined || config.plugins.length === 0
      ? {}
      : {
          plugins: config.plugins.map((plugin) => ({
            ...plugin,
            skipMcpDiscovery: true,
          })),
        }),
    pluginDelivery: "initialize",
    ...(config.mode === "resume" ? { resume: config.resume } : {}),
    // "eager" so a batch is durable within a frame of the local write: a
    // checkpoint taken at the end of a turn should not be waiting on a flush
    // the SDK would otherwise defer.
    ...(config.sessionStore === undefined
      ? {}
      : {
          sessionStore: config.sessionStore,
          sessionStoreFlush: "eager" as const,
        }),
    settings:
      judgedRules === undefined
        ? settings
        : {
            ...settings,
            permissions: {
              ...judgedRules,
              deny: judgedRules.deny.filter((rule) => !asArgument(rule)),
            },
          },
    // A key of its own, beside the mode's settings: plan mode builds its
    // settings without permission rules, and a deny must hold there too.
    ...(disallowed.length === 0 ? {} : { disallowedTools: disallowed }),
    settingSources: config.settingSources ?? ["project"],
    strictMcpConfig: true,
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: systemPromptAppend(config, guides),
      snapshot: true,
    },
    // The built-in set only; an MCP server's tools come with the server and
    // stay in the allowlist above.
    tools: [
      ...new Set([
        ...config.tools.filter((tool) => !tool.startsWith("mcp__")),
        ...engineTools,
      ]),
    ],
    spawnClaudeCodeProcess: (options) =>
      spawnEngine(options, engineApiKey(config.profile), processObserver),
  };
}

/**
 * The engine under Bun.spawn, not node:child_process: Bun's node wrapper
 * closes an extra stdio socket a second time when it is collected, by then
 * on whatever descriptor reused the number. Bun.spawn hands the
 * extra socket over as a bare descriptor it closes once; we only write the
 * key down it, and the engine reads up to the newline.
 */
function spawnEngine(
  options: SpawnOptions,
  apiKey: string | undefined,
  processObserver: RuntimeProcessObserver | undefined,
): SpawnedProcess {
  const events = new EventEmitter();
  const guard = engineGuardPath();
  const child = Bun.spawn([options.command, ...options.args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env:
      guard === undefined ? options.env : { ...options.env, LD_PRELOAD: guard },
    signal: options.signal,
    // The SDK reads stderr only from a process it spawned itself.
    stdio:
      apiKey === undefined
        ? ["pipe", "pipe", "ignore"]
        : ["pipe", "pipe", "ignore", "pipe"],
  });
  processObserver?.onSpawn(child.pid, () => child.kill("SIGKILL"));
  // Not Bun's onExit, which may fire before spawn returns and so before the
  // SDK listens: `exited` settles no earlier than the next microtask.
  child.exited.then(
    () => {
      processObserver?.onExit?.(child.pid, child.exitCode, child.signalCode);
      events.emit("exit", child.exitCode, child.signalCode);
    },
    (error: unknown) => {
      if (events.listenerCount("error") > 0) events.emit("error", error);
    },
  );
  const sendKey = () => {
    const descriptor = child.stdio[ENGINE_API_KEY_DESCRIPTOR];
    if (apiKey === undefined || typeof descriptor !== "number") return;
    const line = Buffer.from(`${apiKey}\n`);
    try {
      let written = 0;
      while (written < line.length) {
        const count = writeSync(descriptor, line, written);
        if (count === 0) throw new Error("key descriptor accepted nothing");
        written += count;
      }
    } catch {
      // An engine without its key line waits for it forever, or has
      // already gone; either way, stopping it is what reports the failure.
      child.kill();
    }
  };
  if (guard === undefined) sendKey();
  else {
    void waitForEngineGuard(child.pid).then(sendKey, (error: Error) => {
      processObserver?.onUnprotected?.(error);
      child.kill();
    });
  }
  const input = child.stdin;
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      try {
        input.write(chunk);
        Promise.resolve(input.flush()).then(() => callback(), callback);
      } catch (error) {
        callback(error as Error);
      }
    },
    final(callback) {
      try {
        Promise.resolve(input.end()).then(() => callback(), callback);
      } catch (error) {
        callback(error as Error);
      }
    },
  });
  return {
    stdin,
    stdout: Readable.fromWeb(child.stdout as unknown as WebReadableStream),
    get killed() {
      return child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    kill: (signal) => {
      child.kill(signal);
      return true;
    },
    on: (event: string, listener: (...args: unknown[]) => void) =>
      void events.on(event, listener),
    once: (event: string, listener: (...args: unknown[]) => void) =>
      void events.once(event, listener),
    off: (event: string, listener: (...args: unknown[]) => void) =>
      void events.off(event, listener),
  } as SpawnedProcess;
}

export function resolvePinnedClaudeExecutable(): string {
  const { platform, arch } = process;
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error(`Unsupported Claude Code architecture: ${arch}`);
  }
  const packageName = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
  try {
    return Bun.resolveSync(`${packageName}/claude`, import.meta.dir);
  } catch (error) {
    if (platform !== "linux") throw error;
    return Bun.resolveSync(`${packageName}-musl/claude`, import.meta.dir);
  }
}
