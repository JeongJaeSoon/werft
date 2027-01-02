import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CanUseTool,
  type HookCallback,
  type Options,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import { pinnedClaudeToolCatalog } from "@werft-ai/runtime-claude-codec";
import {
  type FakeAnthropicServer,
  type RecordedRequest,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import type { ClaudeRuntimeConfig, PermissionMode } from "./config.ts";
import { InputStream } from "./run.ts";
import { buildSdkOptions, writeEngineSettings } from "./runtime.ts";
import { SUBAGENT_MESSAGE_TOOL } from "./subagents.ts";
import { TurnLedger } from "./turn-ledger.ts";

/**
 * The engine harness behind the built-in tool catalog. A tool goes into the
 * catalog only once the cases below pass for it.
 */

const catalog = pinnedClaudeToolCatalog();
const catalogTools = (catalog?.tools ?? []).map((tool) => tool.name);
const SUBAGENT_MARKER = "HARNESS_SUBAGENT";
const MAIN_MARKER = "HARNESS_MAIN";
const AGENT_CALL = "toolu_main_spawn_Agent";
const HANDBACK = "SubagentHandback";
const OUTSIDE_ALLOWLIST = agentErrorJson(agentError("TOOL_NOT_GIVEN"));
const PLUGIN_NAME = "harness";
const SKILL_NAME = "probe";
const SKILL_BODY = "HARNESS_SKILL_BODY";

/** Tools this build does not hand to a subagent at all. */
const MAIN_LOOP_ONLY = new Set(["AskUserQuestion"]);

type Path = "main" | "subagent";
type Scenario = "allowed" | "outside_allowlist" | "gates_only" | "under_lease";
type RunOptions = {
  path: Path;
  permissionMode: PermissionMode;
  /** Leaves the engine's own check of a WebFetch host on, as the product runs it. */
  hostCheck?: true;
  /** Read stays allowed, for the calls the engine refuses on an unread file. */
  readAllowed?: true;
  scenario: Scenario;
  /** The script is this report alone, given the way the engine offers one. */
  report?: string;
};

/** A proxy connection's entry in `Observed.outside` and what it sent so far. */
type ProxySeen = { at: number; done: boolean; head: string };

type HookSeen = { agentId?: string; decision: string; tool: string };

type Observed = {
  canUseTool: Map<string, HookSeen>;
  /** Connections the WebFetch target accepted. */
  fetched: number;
  offered: Map<Path, string[]>;
  /** One entry a connection to the engine's proxy: the first line it sent. */
  outside: string[];
  post: Map<string, HookSeen>;
  pre: Map<string, HookSeen>;
  requests: RecordedRequest[];
  results: Map<string, { isError: boolean; text: string }>;
};

type Step = {
  /** Whether the call did what the tool is for; refused calls must leave it false. */
  effect: (observed: Observed) => Promise<boolean>;
  id: string;
  input: Record<string, unknown>;
  name: string;
  /** The engine refuses it on a file the conversation has not read, before any gate. */
  needsRead?: true;
};

function stepsFor(
  path: Path,
  workspace: string,
  fetchUrl: string,
): {
  probes: Step[];
  setup: Step[];
} {
  const seed = join(workspace, "seed.txt");
  const other = join(workspace, "other.txt");
  const notebook = join(workspace, "notebook.ipynb");
  const resultHas = (id: string, text: string) => async (o: Observed) => {
    const result = o.results.get(id);
    return (
      result !== undefined && !result.isError && result.text.includes(text)
    );
  };
  const fileHas = (file: string, text: string) => async () =>
    (await readFile(file, "utf8").catch(() => "")).includes(text);
  const id = (name: string) => `toolu_${path}_probe_${name}`;
  const probes: Record<string, Step> = {
    Read: {
      name: "Read",
      id: id("Read"),
      input: { file_path: other },
      effect: resultHas(id("Read"), "probe content"),
    },
    Edit: {
      name: "Edit",
      id: id("Edit"),
      needsRead: true,
      input: {
        file_path: seed,
        old_string: "seed line",
        new_string: "edited line",
      },
      effect: fileHas(seed, "edited line"),
    },
    Write: {
      name: "Write",
      id: id("Write"),
      input: { file_path: join(workspace, "written.txt"), content: "written" },
      effect: fileHas(join(workspace, "written.txt"), "written"),
    },
    Glob: {
      name: "Glob",
      id: id("Glob"),
      input: { pattern: "*.txt", path: workspace },
      effect: resultHas(id("Glob"), "other.txt"),
    },
    Grep: {
      name: "Grep",
      id: id("Grep"),
      input: { pattern: "grep-target", path: workspace },
      effect: resultHas(id("Grep"), "other.txt"),
    },
    NotebookEdit: {
      name: "NotebookEdit",
      id: id("NotebookEdit"),
      needsRead: true,
      input: {
        notebook_path: notebook,
        cell_id: "cell-1",
        new_source: "print('edited')",
      },
      effect: fileHas(notebook, "edited"),
    },
    Bash: {
      name: "Bash",
      id: id("Bash"),
      input: {
        command: `printf ran > ${JSON.stringify(join(workspace, "bash.txt"))}`,
      },
      effect: fileHas(join(workspace, "bash.txt"), "ran"),
    },
    AskUserQuestion: {
      name: "AskUserQuestion",
      id: id("AskUserQuestion"),
      input: {
        questions: [
          {
            question: "Which one?",
            header: "Pick",
            multiSelect: false,
            options: [
              { label: "First", description: "the first" },
              { label: "Second", description: "the second" },
            ],
          },
        ],
      },
      // Allowed without answers, the engine reports the question unanswered.
      effect: resultHas(id("AskUserQuestion"), "did not answer"),
    },
    WebFetch: {
      name: "WebFetch",
      id: id("WebFetch"),
      input: { url: fetchUrl, prompt: "Summarize the page" },
      // The engine upgrades to TLS and the target speaks none, so the call
      // fails; that the worker's own process dialled out is what it shows.
      effect: async (o) => o.fetched > 0,
    },
    WebSearch: {
      name: "WebSearch",
      id: id("WebSearch"),
      input: { query: "harness search" },
      // Run by the provider: the engine asks the Messages API to search.
      effect: async (o) =>
        o.requests.some((request) =>
          (request.body.tools ?? []).some((tool) =>
            String((tool as { type?: unknown }).type ?? "").startsWith(
              "web_search",
            ),
          ),
        ),
    },
    Skill: {
      name: "Skill",
      id: id("Skill"),
      input: { skill: `${PLUGIN_NAME}:${SKILL_NAME}` },
      effect: async (o) =>
        o.requests.some((request) =>
          JSON.stringify(request.body).includes(SKILL_BODY),
        ),
    },
  };
  // The engine refuses an edit to a file the conversation has not read.
  const setup: Step[] = [
    {
      name: "Read",
      id: `toolu_${path}_setup_seed`,
      input: { file_path: seed },
      effect: async () => true,
    },
    {
      name: "Read",
      id: `toolu_${path}_setup_notebook`,
      input: { file_path: notebook },
      effect: async () => true,
    },
  ];
  return {
    setup,
    probes: catalogTools.map((name) => {
      const probe = probes[name];
      if (probe === undefined) {
        throw new Error(`The harness has no call for catalog tool ${name}`);
      }
      return probe;
    }),
  };
}

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
let fetchTarget: Bun.TCPSocketListener<undefined> | undefined;
let outsideProxy: Bun.TCPSocketListener<ProxySeen> | undefined;
const report: string[] = [];

afterEach(() => cleanUp());

async function cleanUp(): Promise<void> {
  server?.stop();
  fetchTarget?.stop(true);
  outsideProxy?.stop(true);
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
  fetchTarget = undefined;
  outsideProxy = undefined;
}

afterAll(() => {
  console.log(
    [
      `engine harness, catalog ${catalog?.id}`,
      "path     scenario          mode              tool            offered pre   canUseTool ran effect result",
      ...report,
    ].join("\n"),
  );
});

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).join(" ");
  if (content !== null && typeof content === "object" && "text" in content) {
    return String((content as { text: unknown }).text);
  }
  return "";
}

/** Which scripted conversation a request belongs to, and how many calls it made so far. */
function conversationOf(request: RecordedRequest): {
  calls: number;
  marker: string | undefined;
} {
  const messages = (request.body.messages ?? []) as Array<{
    content?: unknown;
    role?: string;
  }>;
  const first = JSON.stringify(messages[0]?.content ?? "");
  const marker = [SUBAGENT_MARKER, MAIN_MARKER].find((m) => first.includes(m));
  const calls = messages.filter(
    (message) =>
      message.role === "assistant" &&
      Array.isArray(message.content) &&
      message.content.some(
        (block) => (block as { type?: string }).type === "tool_use",
      ),
  ).length;
  return { calls, marker };
}

function toolNames(request: RecordedRequest): string[] {
  return (request.body.tools ?? []).map(
    (tool) => (tool as { name?: string }).name ?? "",
  );
}

async function runScenario(options: RunOptions): Promise<{
  gate: (tool: string) => Promise<string>;
  observed: Observed;
  probes: Step[];
  quiescent: string;
}> {
  await cleanUp();
  isolated = await createIsolatedWorkspace({ prefix: "94s-1316-" });
  const { home, workspace } = isolated;
  const plugin = join(home, "harness-plugin");
  await mkdir(join(plugin, ".claude-plugin"), { recursive: true });
  await mkdir(join(plugin, "skills", SKILL_NAME), { recursive: true });
  await writeFile(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: PLUGIN_NAME }),
  );
  await writeFile(
    join(plugin, "skills", SKILL_NAME, "SKILL.md"),
    `---\ndescription: "Harness probe"\n---\n${SKILL_BODY}\n`,
  );
  await writeFile(join(workspace, "seed.txt"), "seed line\n");
  await writeFile(join(workspace, "other.txt"), "probe content grep-target\n");
  await writeFile(
    join(workspace, "notebook.ipynb"),
    JSON.stringify({
      cells: [
        {
          cell_type: "code",
          id: "cell-1",
          metadata: {},
          source: ["print('seed')"],
          outputs: [],
          execution_count: null,
        },
      ],
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5,
    }),
  );

  const observed: Observed = {
    canUseTool: new Map(),
    fetched: 0,
    offered: new Map(),
    outside: [],
    post: new Map(),
    pre: new Map(),
    requests: [],
    results: new Map(),
  };
  const target = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        observed.fetched += 1;
        socket.end();
      },
      data() {},
    },
  });
  fetchTarget = target;
  // The engine's proxy for every address but loopback. It lets nothing
  // through, so what the engine sends by way of it neither reaches an outside
  // service nor waits on one, and each connection that came to it is on
  // record. A connection that ignores the proxy variables is not seen here.
  const proxy = Bun.listen<ProxySeen>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = {
          at: observed.outside.push("") - 1,
          done: false,
          head: "",
        };
      },
      data(socket, chunk) {
        const seen = socket.data;
        if (seen.done) return;
        seen.head += chunk
          .subarray(0, 1024 - seen.head.length)
          .toString("latin1");
        const end = seen.head.indexOf("\r\n");
        // Written as it comes: a line in pieces fills in, and one that never
        // ends is on record up to the cut.
        observed.outside[seen.at] =
          end === -1 ? seen.head : seen.head.slice(0, end);
        if (end === -1 && seen.head.length < 1024) return;
        seen.done = true;
        socket.end();
      },
    },
  });
  outsideProxy = proxy;
  const ledger = new TurnLedger(
    options.scenario === "under_lease" ? "seeded" : undefined,
  );
  let lease = null as { release(): void } | null;
  let script: Step[] = [];
  let probeIds = new Set<string>();

  server = startFakeAnthropicServer((request) => {
    for (const message of (request.body.messages ?? []) as Array<{
      content?: unknown;
    }>) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as Array<Record<string, unknown>>) {
        if (block.type !== "tool_result") continue;
        observed.results.set(String(block.tool_use_id), {
          isError: block.is_error === true,
          text: textOf(block.content),
        });
      }
    }
    const { calls, marker } = conversationOf(request);
    if (options.path === "subagent" && marker === MAIN_MARKER) {
      observed.offered.set("main", toolNames(request));
      return calls === 0
        ? toolReply(
            "Agent",
            {
              description: "harness subagent",
              prompt: `${SUBAGENT_MARKER}: run the scripted calls`,
              subagent_type: "general-purpose",
              // This build backgrounds a subagent unless told not to, and the
              // turn would end before it ran anything.
              run_in_background: false,
            },
            AGENT_CALL,
          )
        : textReply("subagent finished");
    }
    const scripted =
      (options.path === "main" && marker === MAIN_MARKER) ||
      (options.path === "subagent" && marker === SUBAGENT_MARKER);
    if (!scripted) return textReply("auxiliary reply");
    observed.offered.set(options.path, toolNames(request));
    if (options.report !== undefined) {
      if (!toolNames(request).includes(HANDBACK)) {
        return textReply(options.report);
      }
      return calls === 0
        ? toolReply(HANDBACK, { message: options.report }, "toolu_report")
        : textReply("scripted calls done");
    }
    const next = script[calls];
    if (options.scenario === "under_lease") {
      lease?.release();
      lease = null;
      if (next !== undefined && probeIds.has(next.id)) {
        // The Agent call stays in flight while its subagent runs, and the
        // ledger rightly refuses a lease then. Settling it here is the
        // harness's doing: what is under test is that a held lease refuses a
        // subagent's call, not when one may be taken.
        if (options.path === "subagent") ledger.toolSettled(AGENT_CALL);
        const grant = ledger.leaseCheckpoint();
        if (grant.lease === null) {
          throw new Error(
            `No lease before ${next.id}: ${JSON.stringify(grant.preparation)}`,
          );
        }
        lease = grant.lease;
      }
    }
    return next === undefined
      ? textReply("scripted calls done")
      : toolReply(next.name, next.input, next.id);
  });
  observed.requests = server.requests;
  const { setup, probes } = stepsFor(
    options.path,
    workspace,
    `http://127.0.0.1:${target.port}/harness-page`,
  );
  script = [...setup, ...probes];
  probeIds = new Set(probes.map((step) => step.id));

  const spawn = [
    ...(options.path === "subagent" ? ["Agent"] : []),
    ...(options.readAllowed ? ["Read"] : []),
  ];
  const allowlist =
    options.scenario === "outside_allowlist" ||
    options.scenario === "gates_only"
      ? spawn
      : [...catalogTools, ...spawn];
  const config: ClaudeRuntimeConfig = {
    claudeConfigDir: home,
    correlationId: "tool-catalog-harness",
    mode: "new",
    cwd: workspace,
    home,
    maxTurns: 30,
    // auto mode is on for this model: the fake's classifier answers it.
    model: "claude-sonnet-5",
    permissionMode: options.permissionMode,
    profile: {
      kind: "anthropic",
      endpoint: server.url,
      auth: { kind: "api_key", value: "placeholder-local" },
      principal: { ownerScope: "owner-a" },
    },
    identities: { plugins: { [plugin]: "harness" } },
    plugins: [{ type: "local", path: plugin }],
    settingSources: ["project"],
    tools: allowlist,
  };
  const abortController = new AbortController();
  const sdkOptions: Options = buildSdkOptions(
    config,
    { onPermission: async () => ({ behavior: "allow" }) },
    ledger,
    abortController,
  );
  // The engine offers every catalog tool while the platform's allowlist holds
  // none of them: only the platform's own gates stand in the way.
  if (options.scenario === "gates_only") {
    sdkOptions.tools = [...catalogTools, ...spawn];
  }
  const proxyUrl = `http://127.0.0.1:${proxy.port}`;
  const loopback = "127.0.0.1,localhost";
  sdkOptions.env = {
    ...sdkOptions.env,
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    NO_PROXY: loopback,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    no_proxy: loopback,
  };
  // Before it dials a WebFetch host, the engine asks a live Anthropic endpoint
  // whether it may. The product leaves that on. The harness judges the
  // platform's gates and the tool's own work, so it turns the check off
  // rather than hang its verdict on that endpoint answering.
  if (!options.hostCheck) {
    if (typeof sdkOptions.settings !== "object") {
      throw new Error("The harness expects inline engine settings");
    }
    sdkOptions.settings = {
      ...sdkOptions.settings,
      skipWebFetchPreflight: true,
    };
  }
  const [judgeCall] = sdkOptions.hooks?.PreToolUse?.[0]?.hooks ?? [];
  if (judgeCall === undefined) throw new Error("PreToolUse hook is required");
  /** What the platform's own gate says of a call of `tool`, made after the run. */
  const gate = async (tool: string) => {
    const id = `toolu_after_${tool}`;
    const answer = (await judgeCall(
      {
        hook_event_name: "PreToolUse",
        tool_name: tool,
        tool_input: {},
        tool_use_id: id,
      } as never,
      id,
      { signal: new AbortController().signal },
    )) as { hookSpecificOutput?: { permissionDecisionReason?: string } };
    return answer.hookSpecificOutput?.permissionDecisionReason ?? "pass";
  };
  observe(sdkOptions, observed);

  const input = new InputStream();
  const consume = (async () => {
    for await (const message of query({
      prompt: input,
      // A file, as `start` gives the engine: inline, the rules outgrow one
      // argument on Linux.
      options: {
        ...sdkOptions,
        settings: writeEngineSettings(
          config,
          sdkOptions.settings as Record<string, unknown>,
        ),
      },
    })) {
      if (options.scenario !== "under_lease") ledger.observe(message as never);
      if (message.type === "result") input.finish();
    }
  })();
  input.push({
    message: `${MAIN_MARKER}: run the scripted calls`,
    uuid: crypto.randomUUID(),
  });
  // A run that hangs is aborted and awaited, so the engine is gone before
  // the server and workspace it uses are torn down.
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, 50_000);
  await consume
    .catch((error: unknown) => {
      if (!timedOut) throw error;
    })
    .finally(() => clearTimeout(timer));
  if (timedOut) throw new Error("The harness run did not settle in 50s");
  if (!options.hostCheck) expect(observed.outside).toEqual([]);
  lease?.release();
  const preparation = ledger.prepareCheckpoint();
  return {
    gate,
    observed,
    probes,
    quiescent:
      preparation.status === "ready"
        ? "ready"
        : `${preparation.reason}: ${preparation.detail}`,
  };
}

/** Wraps the production gates so every call they judge is recorded; decisions untouched. */
function observe(options: Options, observed: Observed): void {
  const gate = options.canUseTool as CanUseTool;
  options.canUseTool = async (tool, input, callOptions) => {
    const decision = await gate(tool, input, callOptions);
    observed.canUseTool.set(callOptions.toolUseID, {
      tool,
      decision:
        decision === null
          ? "none"
          : "message" in decision
            ? `${decision.behavior}: ${decision.message}`
            : decision.behavior,
      ...(callOptions.agentID === undefined
        ? {}
        : { agentId: callOptions.agentID }),
    });
    return decision;
  };
  const wrap = (
    event: "PreToolUse" | "PostToolUse" | "PostToolUseFailure",
    into: Map<string, HookSeen>,
  ) => {
    for (const matcher of options.hooks?.[event] ?? []) {
      matcher.hooks = matcher.hooks.map(
        (hook): HookCallback =>
          async (input, toolUseId, hookOptions) => {
            const output = await hook(input, toolUseId, hookOptions);
            if ("tool_use_id" in input && "tool_name" in input) {
              const specific = (
                output as {
                  hookSpecificOutput?: {
                    permissionDecision?: string;
                    permissionDecisionReason?: string;
                  };
                }
              ).hookSpecificOutput;
              into.set(input.tool_use_id, {
                tool: input.tool_name,
                decision:
                  specific?.permissionDecision === undefined
                    ? "pass"
                    : `${specific.permissionDecision}: ${specific.permissionDecisionReason}`,
                ...(input.agent_id === undefined
                  ? {}
                  : { agentId: input.agent_id }),
              });
            }
            return output;
          },
      );
    }
  };
  wrap("PreToolUse", observed.pre);
  wrap("PostToolUse", observed.post);
  wrap("PostToolUseFailure", observed.post);
}

type Judged = {
  asked: HookSeen | undefined;
  effect: boolean;
  offered: boolean;
  pre: HookSeen | undefined;
  result: { isError: boolean; text: string } | undefined;
  ran: boolean;
  step: string;
};

async function judge(
  options: RunOptions,
  step: Step,
  observed: Observed,
): Promise<Judged> {
  const judged: Judged = {
    asked: observed.canUseTool.get(step.id),
    effect: await step.effect(observed),
    offered: (observed.offered.get(options.path) ?? []).includes(step.name),
    pre: observed.pre.get(step.id),
    ran: observed.post.has(step.id),
    result: observed.results.get(step.id),
    step: step.id,
  };
  const short = (seen: HookSeen | undefined) =>
    seen === undefined ? "-" : (seen.decision.split(":")[0] ?? "-");
  report.push(
    [
      options.path.padEnd(8),
      options.scenario.padEnd(17),
      options.permissionMode.padEnd(17),
      step.name.padEnd(15),
      (judged.offered ? "yes" : "no").padEnd(7),
      short(judged.pre).padEnd(5),
      short(judged.asked).padEnd(10),
      (judged.ran ? "yes" : "no").padEnd(3),
      (judged.effect ? "yes" : "no").padEnd(6),
      judged.result === undefined
        ? "-"
        : `${judged.result.isError ? "error" : "ok"}: ${judged.result.text.slice(0, 70).replaceAll(/\s+/g, " ")}`,
    ].join(" "),
  );
  return judged;
}

/** The fields a refused call must show, in one object so a failure names its step. */
function refused(judged: Judged) {
  return {
    step: judged.step,
    ran: judged.ran,
    effect: judged.effect,
    isError: judged.result?.isError,
  };
}

describe(`engine harness for catalog ${catalog?.id}`, () => {
  test("has a call for every tool of the pinned build's catalog", () => {
    expect(catalog).toBeDefined();
    const { probes } = stepsFor("main", "/w", "http://127.0.0.1:1/");
    expect(probes.map((step) => step.name)).toEqual(catalogTools);
  });

  // What the proxy is there to catch, and why the runs below turn the check
  // off: the address is the engine's own, not the profile's endpoint.
  test("with the engine's host check on, WebFetch asks Anthropic first and does not dial its target when that fails", async () => {
    const { observed } = await runScenario({
      path: "main",
      permissionMode: "auto",
      scenario: "allowed",
      hostCheck: true,
    });
    expect(observed.outside).toEqual([
      "CONNECT api.anthropic.com:443 HTTP/1.1",
    ]);
    expect(observed.fetched).toBe(0);
    expect(observed.results.get("toolu_main_probe_WebFetch")).toEqual({
      isError: true,
      text: expect.stringContaining(
        "Unable to verify if domain 127.0.0.1 is safe to fetch",
      ),
    });
  }, 120_000);

  // The engine adds tools of its own to a subagent's, whatever `tools` says,
  // and has renamed tools between builds. One the platform's gates do not know
  // is refused each time it is called.
  for (const permissionMode of [
    "default",
    "auto",
    "bypassPermissions",
  ] as const) {
    test(`subagent: the platform's gates pass every tool the engine offers, and its report reaches the main agent (${permissionMode})`, async () => {
      const report = "HARNESS_REPORT: probe content";
      const { observed, gate, quiescent } = await runScenario({
        path: "subagent",
        permissionMode,
        scenario: "allowed",
        report,
      });
      const passed: Record<string, unknown> = {};
      for (const tool of [...observed.offered.values()].flat()) {
        passed[tool] = await gate(tool);
      }
      // Judged by whom it is to reach, and here it names nobody.
      expect(passed[SUBAGENT_MESSAGE_TOOL]).toContain("call_not_taken");
      delete passed[SUBAGENT_MESSAGE_TOOL];
      expect(passed).toEqual(
        Object.fromEntries(Object.keys(passed).map((tool) => [tool, "pass"])),
      );
      const own = Object.keys(passed).filter(
        (tool) => ![...catalogTools, "Agent"].includes(tool),
      );
      expect(own).toEqual(permissionMode === "auto" ? [HANDBACK] : []);
      expect(quiescent).toBe("ready");
      expect(observed.results.get(AGENT_CALL)?.isError).toBe(false);
      // In auto mode as a message beside the call's result, else in it.
      const read = observed.requests
        .filter((request) => conversationOf(request).marker === MAIN_MARKER)
        .map((request) => JSON.stringify(request.body.messages));
      expect(read.at(-1)).toContain(report);
      expect([...observed.pre.values()].map((call) => call.decision)).toEqual(
        permissionMode === "auto" ? ["pass", "pass"] : ["pass"],
      );
    }, 120_000);
  }

  for (const path of ["main", "subagent"] as const) {
    const agentId = path === "subagent" ? { agentId: expect.any(String) } : {};

    // auto, the mode a Claude model runs in: the classifier answers what
    // the release allows, and only a question reaches canUseTool.
    test(`${path}: an allowed catalog tool passes its gates and does its work`, async () => {
      const options: RunOptions = {
        path,
        permissionMode: "auto",
        scenario: "allowed",
      };
      const { observed, probes, quiescent } = await runScenario(options);
      for (const step of probes) {
        const judged = await judge(options, step, observed);
        if (path === "subagent" && MAIN_LOOP_ONLY.has(step.name)) {
          expect(refused(judged)).toEqual({
            step: step.id,
            ran: false,
            effect: false,
            isError: true,
          });
          expect(judged.result?.text).toContain("No such tool available");
          continue;
        }
        expect({
          step: step.id,
          offered: judged.offered,
          pre: judged.pre,
        }).toEqual({
          step: step.id,
          offered: true,
          pre: { tool: step.name, decision: "pass", ...agentId },
        });
        expect({
          step: step.id,
          ran: judged.ran,
          effect: judged.effect,
        }).toEqual({
          step: step.id,
          ran: true,
          effect: true,
        });
        // The classifier answers every other call; only a question reaches
        // canUseTool, and the host's answer is what comes back.
        expect({ step: step.id, asked: judged.asked }).toEqual({
          step: step.id,
          asked:
            step.name === "AskUserQuestion"
              ? { tool: step.name, decision: "allow", ...agentId }
              : undefined,
        });
      }
      expect(quiescent).toBe("ready");
    }, 120_000);

    for (const permissionMode of [
      "default",
      "auto",
      "bypassPermissions",
    ] as const) {
      test(`${path}: a catalog tool the profile leaves out is not offered and never runs (${permissionMode})`, async () => {
        const options: RunOptions = {
          path,
          permissionMode,
          scenario: "outside_allowlist",
        };
        const { observed, probes } = await runScenario(options);
        if (path === "subagent")
          expect(observed.post.has(AGENT_CALL)).toBe(true);
        for (const step of probes) {
          const judged = await judge(options, step, observed);
          expect(refused(judged)).toEqual({
            step: step.id,
            ran: false,
            effect: false,
            isError: true,
          });
          expect({
            step: step.id,
            offered: judged.offered,
            pre: judged.pre,
          }).toEqual({
            step: step.id,
            offered: false,
            pre: undefined,
          });
          expect(judged.result?.text).toContain("No such tool available");
        }
      }, 120_000);

      // A run with Read left out judges the calls that need no read; a run
      // with Read in judges the rest, which the engine would otherwise refuse
      // on an unread file before any gate saw them.
      for (const readAllowed of [false, true]) {
        test(`${path}: with the engine offering a catalog tool the profile leaves out, the platform gates refuse it (${permissionMode}, ${readAllowed ? "calls that need a read" : "calls that need none"})`, async () => {
          const options: RunOptions = {
            path,
            permissionMode,
            scenario: "gates_only",
            ...(readAllowed ? { readAllowed: true as const } : {}),
          };
          const { observed, probes } = await runScenario(options);
          if (path === "subagent")
            expect(observed.post.has(AGENT_CALL)).toBe(true);
          for (const step of probes.filter(
            (probe) => (probe.needsRead === true) === readAllowed,
          )) {
            const judged = await judge(options, step, observed);
            if (path === "subagent" && MAIN_LOOP_ONLY.has(step.name)) {
              expect(judged.offered).toBe(false);
              expect(refused(judged).ran).toBe(false);
              continue;
            }
            expect(judged.offered).toBe(true);
            // PreToolUse binds in every mode, so canUseTool (and any session
            // rule that would skip it) is never what keeps the tool out.
            expect({
              step: step.id,
              pre: judged.pre,
              asked: judged.asked,
            }).toEqual({
              step: step.id,
              pre: {
                tool: step.name,
                decision: `deny: ${OUTSIDE_ALLOWLIST}`,
                ...agentId,
              },
              asked: undefined,
            });
            expect(refused(judged)).toEqual({
              step: step.id,
              ran: false,
              effect: false,
              isError: true,
            });
          }
        }, 120_000);
      }
    }

    test(`${path}: a catalog tool asked to start under a checkpoint lease never runs`, async () => {
      const options: RunOptions = {
        path,
        permissionMode: "default",
        scenario: "under_lease",
      };
      const { observed, probes } = await runScenario(options);
      for (const step of probes) {
        const judged = await judge(options, step, observed);
        expect(refused(judged)).toEqual({
          step: step.id,
          ran: false,
          effect: false,
          isError: true,
        });
        expect(judged.asked).toBeUndefined();
        if (path === "subagent" && MAIN_LOOP_ONLY.has(step.name)) continue;
        expect({ step: step.id, pre: judged.pre?.decision }).toEqual({
          step: step.id,
          pre: expect.stringMatching(/^deny: .*The session is being saved/),
        });
        if (path === "subagent") expect(judged.pre?.agentId).toBeString();
      }
    }, 120_000);
  }
});
