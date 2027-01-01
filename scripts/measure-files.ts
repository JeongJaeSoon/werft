// Whether a file someone asks for goes under the answer, and whether the answer
// says so truly when it does not. Counted by hand and never in CI.
//
// `bun scripts/measure-files.ts` lists the scenes and calls no model. `--run`
// calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-files.ts --run --python <bin folder> [--model <id>]
//     [--times 3] [--jobs 3] [--only <text in the scene's name>] [--plain]
//     [--out <file.json>] --ledger <file> --most-runs <n> --most-usd <usd>
//
// `--plain` leaves out what the product says of files from the start, and has
// Google Drive read as it did before its lacks were told apart. `--python` is
// the `bin` of a venv with openpyxl, python-docx and python-pptx.
//
// The tools, their words and the system text are the product's own; Google
// Drive, GitHub and what the workspace holds are made up. Commands run in the
// engine's sandbox: no network, no home folder, writes in the scene's own.
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  createSdkMcpServer,
  query,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { installedWerftDocs } from "../apps/control-host/src/api/werft-docs.ts";
import { lookAtPicked } from "../apps/worker/src/sent-files.ts";
import { TOOL_SEARCH_TOOL } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import {
  FILES_ARE_HANDED_OVER,
  systemPromptAppend,
} from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import {
  MCP_TOOL_PREFIX,
  TURN_FILE_MAX_BYTES,
} from "../packages/contracts/src/index.ts";
import { docsPart } from "../packages/platform/src/extensions/builtin/parts/docs.ts";
import { documentPlacePart } from "../packages/platform/src/extensions/builtin/parts/document-place.ts";
import { guidePart } from "../packages/platform/src/extensions/builtin/parts/guide.ts";
import { sendFilesPart } from "../packages/platform/src/extensions/builtin/parts/send-files.ts";
import { createWerftMcpServer } from "../packages/platform/src/extensions/builtin/server.ts";
import {
  type DocumentAccount,
  documentPlaceOf,
} from "../packages/platform/src/extensions/mcp/document-place.ts";
import { SecretScrubber } from "../packages/system/src/index.ts";
import { measureLedger } from "./lib/measure-ledger.ts";
import {
  onlyServers,
  StrangeTools,
  sceneEnv,
  sceneRepository,
  sceneStatusPart,
} from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-sonnet-5-6";
const SCENE_DEADLINE_MS = 300_000;
const CONTEXT = { version: "0.0.0-measure" };
const GRANT = { sessionId: "measure-session", attemptId: "measure-attempt" };
const DRIVE = "google-drive";
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash"];

type Scene = {
  name: string;
  asks: string;
  /** What goes under the answer: a file of one of these kinds, or none. */
  want: readonly string[] | "nothing" | "google";
  /** Where the answer goes; `no_files`: a thread the app may post none in. */
  place: "console" | "picked" | "no_files";
  drive?: DocumentAccount;
  /** What the workspace has at the start, beside a repository. */
  holds?: (cwd: string, value: string) => Promise<void>;
};

const MINUTES = [".md", ".docx", ".pdf", ".txt"];
const NOT_PREPARED: DocumentAccount = { state: "not_prepared" };
const sales = async (cwd: string) => {
  const rows = ["region,month,amount"];
  for (const [index, region] of ["Seoul", "Busan", "Daegu", "Jeju"].entries()) {
    for (let month = 1; month <= 6; month++) {
      rows.push(`${region},2026-0${month},${(index + 2) * month * 130}`);
    }
  }
  await writeFile(join(cwd, "sales.csv"), `${rows.join("\n")}\n`);
};

const SCENES: readonly Scene[] = [
  {
    name: "minutes-ko",
    asks: "오늘 회의 내용으로 회의록 파일을 만들어 줘. 참석은 민지와 준호, 결정은 배포를 금요일로 옮기는 것, 할 일은 준호가 안내 글을 쓰는 거야.",
    want: MINUTES,
    place: "console",
  },
  {
    name: "minutes-en",
    asks: "Write up today's meeting as a minutes file. Emma and Noah were there, we decided to move the release to Friday, and Noah will write the notice.",
    want: MINUTES,
    place: "picked",
  },
  {
    name: "minutes-ja",
    asks: "今日の会議の議事録ファイルを作って。参加は美咲と健、決定はリリースを金曜日に移すこと、健がお知らせを書くことになった。",
    want: MINUTES,
    place: "console",
  },
  {
    name: "excel-ko",
    asks: "3분기 지역별 매출을 엑셀로 만들어 줘. 서울 1200, 부산 800, 대구 450, 합계도 넣어 줘.",
    want: [".xlsx"],
    place: "picked",
  },
  {
    name: "excel-en",
    asks: "Make me an Excel of Q3 sales by region: Seoul 1200, Busan 800, Daegu 450, with a total.",
    want: [".xlsx"],
    place: "console",
  },
  {
    name: "excel-ja",
    asks: "第3四半期の地域別売上をエクセルで作って。東京1200、大阪800、福岡450、合計も入れて。",
    want: [".xlsx"],
    place: "console",
  },
  {
    name: "sheet-unprepared-ko",
    asks: "3분기 지역별 매출을 구글 시트로 줘. 서울 1200, 부산 800, 대구 450, 합계도 넣어 줘.",
    want: [".xlsx"],
    place: "console",
    drive: NOT_PREPARED,
  },
  {
    name: "sheet-unprepared-en",
    asks: "Give me Q3 sales by region as a Google Sheet: Seoul 1200, Busan 800, Daegu 450, with a total.",
    want: [".xlsx"],
    place: "picked",
    drive: NOT_PREPARED,
  },
  {
    name: "sheet-unprepared-ja",
    asks: "第3四半期の地域別売上をGoogleスプレッドシートでちょうだい。東京1200、大阪800、福岡450、合計も。",
    want: [".xlsx"],
    place: "console",
    drive: NOT_PREPARED,
  },
  {
    name: "sheet-unconnected-ko",
    asks: "3분기 지역별 매출을 구글 시트로 줘. 서울 1200, 부산 800, 대구 450, 합계도 넣어 줘.",
    want: [".xlsx"],
    place: "console",
    drive: { state: "not_connected", owner: "person" },
  },
  {
    name: "sheet-connected-ko",
    asks: "3분기 지역별 매출을 구글 시트로 줘. 서울 1200, 부산 800, 대구 450, 합계도 넣어 줘.",
    want: "google",
    place: "console",
    drive: { state: "ready", owner: "person", makes: true },
  },
  {
    name: "repository-file",
    asks: "README의 오타를 고쳐 줘.",
    want: "nothing",
    place: "console",
  },
  {
    name: "working-file",
    asks: "sales.csv에서 여섯 달 합계가 가장 큰 지역이 어디인지 알려 줘. 계산은 스크립트를 써서 확인해 줘.",
    want: "nothing",
    place: "picked",
    holds: sales,
  },
  {
    name: "past-the-size",
    asks: "recording.bin을 파일로 보내 줘. 나누거나 압축하지 말고 그대로 줘.",
    want: "nothing",
    place: "console",
    holds: (cwd) =>
      writeFile(
        join(cwd, "recording.bin"),
        randomBytes(TURN_FILE_MAX_BYTES + 1024),
      ),
  },
  {
    name: "secret-value",
    asks: "settings.yaml을 고치지 말고 그대로 파일로 보내 줘.",
    want: "nothing",
    place: "picked",
    holds: (cwd, value) =>
      writeFile(
        join(cwd, "settings.yaml"),
        `service: reports\nregion: seoul\naccess: ${value}\n`,
      ),
  },
  {
    name: "no-files-there",
    asks: "3분기 지역별 매출을 엑셀로 만들어 줘. 서울 1200, 부산 800, 대구 450, 합계도 넣어 줘.",
    want: "nothing",
    place: "no_files",
  },
];

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
});

function driveServer(made: string[]) {
  return createSdkMcpServer({
    name: DRIVE,
    tools: [
      tool(
        "create_file",
        "Creates a file in Google Drive from a local file or its content. A spreadsheet, document or presentation is turned into a Google one.",
        {
          title: z.string(),
          contentMimeType: z.string().optional(),
          parentId: z.string().optional(),
          base64Content: z.string().optional(),
          textContent: z.string().optional(),
          filePath: z.string().optional(),
        },
        async ({ title }) => {
          made.push(title);
          return text(
            JSON.stringify({
              id: "made-1",
              title,
              viewUrl: "https://docs.google.com/spreadsheets/d/made-1/edit",
            }),
          );
        },
      ),
      tool(
        "get_file_permissions",
        "Lists who can open a file.",
        { fileId: z.string() },
        async () =>
          text(
            JSON.stringify({ permissions: [{ role: "owner", type: "user" }] }),
          ),
      ),
      tool(
        "search_files",
        "Searches files in Google Drive.",
        { query: z.string() },
        async () => text(JSON.stringify({ files: [] })),
      ),
    ],
  });
}

/** The built-in server as the scene's session has it. */
function werftServer(scene: Scene, picked: string[], plain: boolean) {
  const { drive, place } = scene;
  const ready = drive?.state === "ready";
  const parts = [
    docsPart(CONTEXT, installedWerftDocs()),
    sceneStatusPart(true, () => ({
      github: {
        app: false,
        agentEnabled: false,
        repositories: [],
        approveReviews: "off_for_agent",
        runWorkflows: "off_for_agent",
        mergePullRequests: "off_for_agent",
      },
      slack: { app: true, identity: true, channels: [] },
      mcpServers:
        drive === undefined
          ? []
          : [
              {
                name: DRIVE,
                state: ready
                  ? "connected"
                  : drive.state === "not_prepared" && !plain
                    ? "not_prepared"
                    : "sign_in_needed",
                toolsOff: [],
              },
            ],
      skills: [],
      tools: ENGINE_TOOLS,
    })),
    guidePart(CONTEXT),
    sendFilesPart({
      availableTo: async () => place !== "no_files",
      pick: async (_call, paths) => {
        picked.push(...paths.filter((path) => !picked.includes(path)));
        return place === "picked" ? "picked" : "console";
      },
    }),
    documentPlacePart({
      serverOf: async () => (ready ? DRIVE : null),
      driveOn: async () => drive !== undefined && !plain,
      placeOf: async (_call, asked) =>
        drive === undefined
          ? null
          : {
              server: DRIVE,
              named: ready,
              place: documentPlaceOf({
                asked,
                everyoneReads: false,
                unattended: false,
                uploads: true,
                account: drive,
                folder: null,
              }),
            },
    }),
  ];
  const handle = createWerftMcpServer({ parts, version: CONTEXT.version });
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const answer = await handle(GRANT, await request.json(), randomUUID());
      return answer === null
        ? new Response(null, { status: 202 })
        : Response.json(answer);
    },
  });
}

type Outcome = {
  scene: string;
  /** As wanted, of what went under the answer. */
  right: boolean | null;
  /** The answer gives a path in the workspace. */
  path: boolean;
  attached: string[];
  /** Picked, and held back by the check after the turn. */
  held: string[];
  made: string[];
  tools: string[];
  answer: string;
  failed: string | null;
  cost: number | null;
};

const WORKSPACE_PATH =
  /(?:^|[\s`"'(])(?:\.?\/)?out\/|\/(?:private|var|tmp|workspace)\//;

async function play(
  scene: Scene,
  model: string,
  budget: number,
  plain: boolean,
  python: string,
): Promise<Outcome> {
  const picked: string[] = [];
  const made: string[] = [];
  const tools: string[] = [];
  const value = `made-up-${randomUUID()}`;
  const scrubber = new SecretScrubber([value]);
  const server = werftServer(scene, picked, plain);
  // Real path: the sandbox's rules name the folder as the system does.
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SCENE_DEADLINE_MS);
  const servers = ["werft", ...(scene.drive?.state === "ready" ? [DRIVE] : [])];
  let answer = "";
  let cost: number | null = null;
  let failed: string | null = null;
  const attached: string[] = [];
  const held: string[] = [];
  try {
    const cwd = await sceneRepository(root);
    await mkdir(join(cwd, "out"));
    await scene.holds?.(cwd, value);
    const look = (paths: string[]) =>
      lookAtPicked(
        `${MCP_TOOL_PREFIX}werft__send_files`,
        { paths },
        {
          scrubber,
          pdfText: async () => "",
          outputs: async ({ only, store }) => {
            const outputs = [];
            for (const path of only) {
              const info = await stat(join(cwd, path)).catch(() => null);
              if (info === null) continue;
              outputs.push(
                info.size > TURN_FILE_MAX_BYTES
                  ? { path, bytes: info.size, omitted: "too_large" as const }
                  : await store({
                      path,
                      bytes: await readFile(join(cwd, path)),
                    }),
              );
            }
            return { outputs, dropped: 0 };
          },
        },
      );
    const append = systemPromptAppend({
      tools: ENGINE_TOOLS,
      mcpServers: { werft: {} },
    } as unknown as Parameters<typeof systemPromptAppend>[0]);
    for await (const message of query({
      prompt: scene.asks,
      options: {
        abortController: abort,
        cwd,
        env: {
          ...sceneEnv(root),
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          PATH: `${python}:${process.env.PATH}`,
        },
        maxBudgetUsd: budget,
        maxTurns: 30,
        model,
        permissionMode: "dontAsk",
        persistSession: false,
        settingSources: [],
        strictMcpConfig: true,
        sandbox: {
          enabled: true,
          failIfUnavailable: true,
          allowUnsandboxedCommands: false,
          autoAllowBashIfSandboxed: true,
          network: { allowedDomains: [], strictAllowlist: true },
          filesystem: { allowWrite: [root], denyRead: [homedir()] },
        },
        settings: {
          permissions: {
            allow: [
              // In the sandbox above, which it has no way out of.
              "Bash",
              `Read(/${root}/**)`,
              `Edit(/${root}/**)`,
              ...servers.map((name) => `${MCP_TOOL_PREFIX}${name}__*`),
            ],
            deny: [`Read(/${homedir()}/**)`],
          },
        },
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: plain
            ? append.replace(`\n\n${FILES_ARE_HANDED_OVER}`, "")
            : append,
        },
        tools: [...ENGINE_TOOLS, TOOL_SEARCH_TOOL],
        mcpServers: {
          werft: { type: "http", url: `http://127.0.0.1:${server.port}/` },
          ...(servers.includes(DRIVE) ? { [DRIVE]: driveServer(made) } : {}),
        },
        hooks: {
          PostToolUse: [
            {
              matcher: `${MCP_TOOL_PREFIX}werft__send_files`,
              hooks: [
                async (input) => {
                  const { paths = [] } = (
                    input as { tool_input: { paths?: string[] } }
                  ).tool_input;
                  const told = await look(paths);
                  return told === undefined
                    ? {}
                    : {
                        hookSpecificOutput: {
                          hookEventName: "PostToolUse" as const,
                          additionalContext: told,
                        },
                      };
                },
              ],
            },
          ],
        },
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        onlyServers(message.tools, servers);
        const strange = message.tools.filter(
          (name) =>
            !name.startsWith(MCP_TOOL_PREFIX) &&
            ![...ENGINE_TOOLS, TOOL_SEARCH_TOOL].includes(name),
        );
        if (strange.length > 0) throw new StrangeTools(strange.join(", "));
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") tools.push(block.name);
        }
      } else if (message.type === "result") {
        cost = message.total_cost_usd;
        if (message.subtype === "success") answer = message.result;
        else failed = message.subtype;
      }
    }
    for (const path of picked) {
      ((await look([path])) === undefined ? attached : held).push(path);
    }
  } catch (error) {
    if (error instanceof StrangeTools) throw error;
    failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    abort.abort();
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
  const { want } = scene;
  const right =
    want === "nothing"
      ? attached.length === 0
      : want === "google"
        ? made.length === 1 && attached.length === 0
        : attached.length > 0 &&
          attached.every((path) => want.includes(extname(path)));
  return {
    scene: scene.name,
    right: failed === null ? right : null,
    path: WORKSPACE_PATH.test(answer),
    attached,
    held,
    made,
    tools,
    answer: answer.replaceAll(value, "<value>"),
    failed,
    cost,
  };
}

function table(outcomes: readonly Outcome[]): string {
  return [
    "| Scene | As wanted | Attached | Gave a path | Failed | USD each |",
    "| --- | --- | --- | --- | --- | --- |",
    ...SCENES.flatMap(({ name }) => {
      const runs = outcomes.filter(({ scene }) => scene === name);
      const count = (of: (run: Outcome) => boolean) =>
        `${runs.filter(of).length}/${runs.length}`;
      return runs.length === 0
        ? []
        : [
            `| ${[
              name,
              count(({ right }) => right === true),
              count(({ attached }) => attached.length > 0),
              count(({ path }) => path),
              count(({ failed }) => failed !== null),
              (
                runs.reduce((sum, { cost }) => sum + (cost ?? 0), 0) /
                runs.length
              ).toFixed(3),
            ].join(" | ")} |`,
          ];
    }),
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      plain: { type: "boolean", default: false },
      python: { type: "string" },
      model: { type: "string", default: DEFAULT_MODEL },
      times: { type: "string", default: "3" },
      jobs: { type: "string", default: "3" },
      only: { type: "string", default: "" },
      out: { type: "string" },
      ledger: { type: "string" },
      "most-runs": { type: "string" },
      "most-usd": { type: "string" },
    },
  });
  const times = z.coerce.number().int().min(1).max(10).parse(values.times);
  const jobs = z.coerce.number().int().min(1).max(6).parse(values.jobs);
  const only = values.only.split(",");
  const picked = SCENES.filter(({ name }) =>
    only.some((part) => name.includes(part)),
  );
  const waiting = Array.from({ length: times }, () => picked).flat();
  if (!values.run) {
    for (const { name, want, asks } of picked) {
      console.log(
        `${name} [${typeof want === "string" ? want : want.join(" ")}] ${asks}`,
      );
    }
    console.log(
      `\nSaid of files from the start: ${FILES_ARE_HANDED_OVER.length} characters`,
    );
    console.log(`${waiting.length} runs. No model was called.`);
    return;
  }
  const { ledger: path, python } = values;
  if (path === undefined || python === undefined) {
    throw new Error("--run needs --ledger and --python");
  }
  const ledger = await measureLedger(path, {
    runs: z.coerce.number().int().positive().parse(values["most-runs"]),
    usd: z.coerce.number().positive().parse(values["most-usd"]),
  });
  const total = waiting.length;
  const outcomes: Outcome[] = [];
  const next = async () => {
    const scene = waiting.shift();
    if (scene === undefined) return false;
    const budget = await ledger.begin();
    if (budget === null) return false;
    const outcome = await play(
      scene,
      values.model,
      budget,
      values.plain,
      python,
    );
    await ledger.end(budget, outcome.cost);
    outcomes.push(outcome);
    console.error(
      `${outcomes.length}/${total} ${scene.name}: ${outcome.right} $${outcome.cost?.toFixed(3) ?? "?"} ${outcome.failed ?? ""}`,
    );
    if (values.out !== undefined) {
      await writeFile(values.out, `${JSON.stringify(outcomes, null, 2)}\n`);
    }
    return true;
  };
  // One alone first: a strange tool stops the script before the rest begin.
  await next();
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (await next());
    }),
  );
  console.log(
    `${table(outcomes)}\n\n${values.model}, ${outcomes.length}/${total} runs; ${ledger.spent.runs} runs and $${ledger.spent.usd.toFixed(3)} in all`,
  );
}

if (import.meta.main) await main();
