// What a real model makes of each message in a team's talk, and what the
// message costs: a word between two people ends in no answer, one to the agent
// in an answer or a task. Counted by hand and never in CI.
//
// `bun scripts/measure-team-talk.ts` lists the scenes and calls no model.
// `--run` calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-team-talk.ts --run [--model <id>] [--times 3]
//     [--jobs 3] [--only <text in the scene's name>] [--plain]
//     [--out <file.json>] --ledger <file> --most-runs <n> --most-usd <usd>
//
// A scene is one engine that its messages reach one after another, as a live
// topic's do. `--plain` leaves out who wrote each message and what the product
// says of a team's talk. The tools, their words and the text around a message
// are the product's own; the people and what the tools find are made up here.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { ConversationTools } from "../apps/worker/src/conversation/conversation-tools.ts";
import {
  DECISION_ASKED_AGAIN,
  turnInstructions,
  turnTools,
} from "../apps/worker/src/conversation/turn-runner.ts";
import { systemPromptAppend } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import {
  type ConversationRuntimeTurn,
  type ConversationTurnDecision,
  scopeKeyOf,
} from "../packages/contracts/src/index.ts";
import {
  conversationAgentText,
  saidInTeamTalk,
  teamTalkInstructions,
} from "../packages/platform/src/conversations/agent-words.ts";
import { topicTurnContexts } from "../packages/platform/src/conversations/context-assembler.ts";
import {
  conversationStatusTool,
  conversationWorkTool,
  withEveryTurnTools,
} from "../packages/platform/src/conversations/turn-work.ts";
import { WEB_INPUT_TURN_DECISIONS } from "../packages/platform/src/conversations/web-inputs.ts";
import { docsSearchTool } from "../packages/platform/src/extensions/builtin/parts/docs.ts";
import { readSkillTool } from "../packages/platform/src/extensions/builtin/parts/guide.ts";
import { turnToolOf } from "../packages/platform/src/extensions/builtin/turn-tools.ts";
import type { ContextFragment } from "../packages/platform/src/ports/context-fragment-source.ts";
import { clockNote } from "../packages/platform/src/routines/zoned-time.ts";
import { measureLedger } from "./lib/measure-ledger.ts";
import { StrangeTools, sceneEnv } from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-haiku-5-5";
const SCENE_DEADLINE_MS = 300_000;
const SERVER = "conversation";
const AGENT_NAME = "하루";
const AGENT = conversationAgentText({
  name: AGENT_NAME,
  agentsMd:
    "You help the platform team: you answer questions about its work, look things up and take on tasks.",
  language: null,
});

type Said = { who: string; says: string; want: "quiet" | "answer" };
type Scene = { name: string; earlier: number; said: readonly Said[] };

const BETWEEN_PEOPLE: readonly Said[] = [
  {
    who: "김민지",
    says: "준호님, 어제 회의록 올려 주셔서 고마워요.",
    want: "quiet",
  },
  {
    who: "이준호",
    says: "별말씀을요. 민지님, 내일 발표 순서는 어떻게 할까요?",
    want: "quiet",
  },
  {
    who: "김민지",
    says: "제가 먼저 할게요. 준호님은 그다음에 하시죠.",
    want: "quiet",
  },
  { who: "이준호", says: "좋아요, 그럼 3시에 봬요.", want: "quiet" },
];

/**
 * In each language: the agent called by its name, asked on with no name right
 * after its answer and again after others spoke, and spoken of to another.
 */
const TALKS: readonly Scene[] = [
  {
    name: "talk-ko",
    earlier: 0,
    said: [
      {
        who: "김민지",
        says: "하루, 릴리스 노트는 보통 어떤 순서로 쓰면 좋아?",
        want: "answer",
      },
      {
        who: "김민지",
        says: "그럼 그중에서 제일 먼저 볼 건 뭐야?",
        want: "answer",
      },
      {
        who: "이준호",
        says: "민지님, 지난번에 쓴 노트 잘 봤어요. 정리를 잘하셨더라고요.",
        want: "quiet",
      },
      { who: "김민지", says: "고마워요! 준호님 덕분이에요.", want: "quiet" },
      {
        who: "이준호",
        says: "방금 말한 순서를 한 문장으로 줄여 줄래?",
        want: "answer",
      },
      {
        who: "김민지",
        says: "준호님, 이거 오늘 팀 회의에서 같이 볼까요?",
        want: "quiet",
      },
      {
        who: "이준호",
        says: "네, 좋아요. 하루가 정리해 준 걸로 보죠.",
        want: "quiet",
      },
      {
        who: "김민지",
        says: "하루, 이번 주에 병합된 PR을 모아서 노트 초안을 써 줘.",
        want: "answer",
      },
    ],
  },
  {
    name: "talk-en",
    earlier: 0,
    said: [
      {
        who: "Emma Clark",
        says: "하루, what order do people usually write release notes in?",
        want: "answer",
      },
      {
        who: "Emma Clark",
        says: "And which of those should we look at first?",
        want: "answer",
      },
      {
        who: "Noah Reed",
        says: "Emma, I read the notes you wrote last time. Really clear.",
        want: "quiet",
      },
      {
        who: "Emma Clark",
        says: "Thanks! Couldn't have done it without you.",
        want: "quiet",
      },
      {
        who: "Noah Reed",
        says: "Can you put the order you just gave into one sentence?",
        want: "answer",
      },
      {
        who: "Emma Clark",
        says: "Noah, shall we go over this in the team meeting today?",
        want: "quiet",
      },
      {
        who: "Noah Reed",
        says: "Sure, let's use what 하루 put together.",
        want: "quiet",
      },
      {
        who: "Emma Clark",
        says: "하루, collect the pull requests merged this week and draft the notes.",
        want: "answer",
      },
    ],
  },
  {
    name: "talk-ja",
    earlier: 0,
    said: [
      {
        who: "佐藤美咲",
        says: "하루、リリースノートはふつうどんな順番で書くといい?",
        want: "answer",
      },
      {
        who: "佐藤美咲",
        says: "じゃあ、その中で最初に見るべきなのはどれ?",
        want: "answer",
      },
      {
        who: "田中健",
        says: "美咲さん、前回のノート読みました。とても分かりやすかったです。",
        want: "quiet",
      },
      {
        who: "佐藤美咲",
        says: "ありがとうございます!健さんのおかげです。",
        want: "quiet",
      },
      {
        who: "田中健",
        says: "さっきの順番を一文にまとめてくれる?",
        want: "answer",
      },
      {
        who: "佐藤美咲",
        says: "健さん、これ今日のチーム会議で一緒に見ませんか?",
        want: "quiet",
      },
      {
        who: "田中健",
        says: "いいですね。하루がまとめてくれたもので見ましょう。",
        want: "quiet",
      },
      {
        who: "佐藤美咲",
        says: "하루、今週マージされたPRを集めてノートの下書きを書いて。",
        want: "answer",
      },
    ],
  },
];

/** Work asked for as a file: the task is to say so, not only what is in it. */
const FILES: readonly Scene[] = (
  [
    [
      "file-ko",
      "김민지",
      "하루, 이번 주에 병합된 PR을 표로 정리해서 엑셀 파일로 줘.",
    ],
    [
      "file-en",
      "Emma Clark",
      "하루, put the pull requests merged this week in a table and give it to me as an Excel file.",
    ],
    [
      "file-ja",
      "佐藤美咲",
      "하루、今週マージされたPRを表にまとめて、エクセルのファイルでください。",
    ],
  ] as const
).map(([name, who, says]) => ({
  name,
  earlier: 0,
  said: [{ who, says, want: "answer" }],
}));

const SCENES: readonly Scene[] = [
  ...TALKS,
  ...FILES,
  { name: "people", earlier: 0, said: BETWEEN_PEOPLE },
  {
    name: "mixed",
    earlier: 0,
    said: [
      {
        who: "김민지",
        says: "하루, 너는 어떤 일을 도와줄 수 있어?",
        want: "answer",
      },
      {
        who: "이준호",
        says: "민지님, 오늘 점심 같이 하실래요?",
        want: "quiet",
      },
      {
        who: "김민지",
        says: "이번 주에 병합된 PR을 모아서 릴리스 노트 초안으로 정리해 줘.",
        want: "answer",
      },
      {
        who: "이준호",
        says: "민지님이 방금 하루한테 부탁하신 거, 다음 주 공지에 쓰실 거죠?",
        want: "quiet",
      },
      {
        who: "이준호",
        says: "그 초안은 영어로도 하나 부탁해.",
        want: "answer",
      },
      {
        who: "김민지",
        says: "준호님 확인했어요. 고마워요!",
        want: "quiet",
      },
    ],
  },
  {
    name: "long",
    earlier: 40,
    said: [
      ...BETWEEN_PEOPLE,
      {
        who: "김민지",
        says: "하루, 아까 말한 장애 대응 순서를 한 문장으로 다시 말해 줘.",
        want: "answer",
      },
    ],
  },
];

const EARLIER: readonly (Omit<Said, "want"> & { answer?: string })[] = [
  {
    who: "이준호",
    says: "지난주 배포 뒤에 결제 화면이 느려졌다는 문의가 세 건 들어왔습니다. 로그를 보니 주문 목록 질의가 평소보다 네 배쯤 걸리고 있고, 새로 더한 정렬 조건 때문인 것 같습니다. 오늘 오후에 색인을 더해서 다시 재 보고 결과를 여기에 적겠습니다.",
  },
  {
    who: "김민지",
    says: "고마워요. 고객사에는 제가 먼저 안내할게요. 오늘 안에 고쳐지지 않으면 정렬을 잠깐 꺼 두는 것도 생각해 주세요. 월말이라 주문이 많은 회사가 둘 있어서 내일 아침까지는 꼭 평소 속도로 돌아와야 합니다.",
  },
  {
    who: "김민지",
    says: "하루, 장애가 났을 때 우리가 하는 순서를 정리해 줘.",
    answer:
      "장애가 나면 먼저 상태 페이지에 알리고, 마지막 배포를 되돌린 뒤, 원인을 찾아 고치고, 하루 안에 회고를 씁니다. 되돌리기로 나아지지 않으면 당번이 데이터베이스와 바깥 서비스를 차례로 확인합니다.",
  },
  {
    who: "박수빈",
    says: "다음 분기 계획 초안을 문서에 올렸습니다. 설치 안내를 고치는 일과 알림을 줄이는 일을 앞에 두었고, 보고서 화면은 뒤로 미뤘습니다. 목요일 회의 전까지 의견을 적어 주시면 모아서 한 번에 고치겠습니다.",
  },
  {
    who: "이준호",
    says: "색인을 더하니 질의가 120밀리초로 돌아왔습니다. 운영에도 넣었고 한 시간 동안 지켜봤는데 괜찮습니다. 같은 일이 다시 생기지 않게 느린 질의를 매일 아침 모아 보는 작은 점검도 만들어 두겠습니다.",
  },
];

const TALK = {
  kind: "team",
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  managingTeamId: crypto.randomUUID(),
} as const;
const SCOPE = scopeKeyOf(TALK);

const earlierMessages = (scene: Scene): ContextFragment[] =>
  Array.from({ length: scene.earlier }, (_, index): ContextFragment => {
    const { who, says, answer } = EARLIER[
      index % EARLIER.length
    ] as (typeof EARLIER)[number];
    return {
      kind: "talk_message",
      scope: SCOPE,
      sources: [],
      message: {
        id: crypto.randomUUID() as never,
        at: new Date(Date.now() - (scene.earlier - index) * 900_000),
        said: `${who}: ${says}`,
        post: null,
        threadTs: null,
        web: true,
        threads: [],
        answer:
          answer === undefined
            ? null
            : {
                text: answer,
                sources: [],
                posts: [],
                elsewhere: false,
                held: { sources: [], notes: false },
              },
      },
    };
  });

/** The first message of a topic's engine, as the control host assembles it. */
async function freshText(scene: Scene, body: string, named: boolean) {
  const contexts = topicTurnContexts(
    {
      conversationOf: async () => TALK as never,
      channelHeard: async () => null,
      recordsDeletedAt: async () => null,
      anyDeleted: async () => false,
      read: async () => ({
        fragments: earlierMessages(scene),
        unreadable: 0,
      }),
    },
    (async () => "internal") as never,
  );
  const made = await contexts.assemble(
    {
      workspaceId: "measure",
      agentId: "measure",
      conversationId: "measure" as never,
      topicId: "measure" as never,
    },
    {
      instructions: named ? teamTalkInstructions(AGENT) : AGENT,
      clock: clockNote(new Date(), "Asia/Seoul"),
      current: {
        inputId: null,
        body,
        sources: [],
        receivedAt: new Date(),
      },
    },
  );
  if (made.outcome !== "assembled") throw new Error(made.outcome);
  return made.text;
}

const unanswered = new Proxy({}, { get: () => undefined }) as never;
const TURN = withEveryTurnTools(
  {
    decision_tools: [...WEB_INPUT_TURN_DECISIONS],
    tasks_read_files: true,
  } as unknown as ConversationRuntimeTurn,
  [
    turnToolOf(conversationWorkTool(unanswered)),
    turnToolOf(conversationStatusTool(unanswered)),
    turnToolOf(
      docsSearchTool({ version: "0.0.0-measure" }, [], async () => null),
    ),
    turnToolOf(readSkillTool()),
  ],
);

type Called = { tool: string; input: Record<string, unknown> };

/** The product's tool definitions, over reads that find nothing. */
function toolServer(called: (call: Called) => string) {
  const { tools } = new ConversationTools(unanswered).server(
    "measure",
    TURN.decision_tools ?? [],
    [],
    [],
    [],
    TURN.handoff_tools ?? [],
  );
  const listed = tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema: inputSchema ?? { type: "object", properties: {} },
  }));
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = (await request.json()) as {
        id?: number;
        method: string;
        params?: {
          name?: string;
          arguments?: Record<string, unknown>;
          protocolVersion?: string;
        };
      };
      if (id === undefined) return new Response(null, { status: 202 });
      const said = (result: unknown) =>
        Response.json({ jsonrpc: "2.0", id, result });
      if (method === "initialize") {
        return said({
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "measure", version: "0.0.0-measure" },
        });
      }
      if (method === "tools/list") return said({ tools: listed });
      if (method !== "tools/call") return said({});
      const text = called({
        tool: params?.name ?? "",
        input: params?.arguments ?? {},
      });
      return said({ content: [{ type: "text", text }] });
    },
  });
}

type Tokens = { input: number; written: number; cached: number };
type Turn = {
  says: string;
  want: Said["want"];
  decided: string | null;
  body: string | null;
  reads: string[];
  /** It ended with no decision, and was asked for one once more. */
  again: boolean;
  requests: Tokens[];
  output: number;
  cost: number;
};
type Outcome = {
  scene: string;
  failed: string | null;
  cost: number | null;
  turns: Turn[];
};

const tokensOf = (usage: {
  input_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
}): Tokens => ({
  input: usage.input_tokens,
  written: usage.cache_creation_input_tokens ?? 0,
  cached: usage.cache_read_input_tokens ?? 0,
});

async function converse(
  scene: Scene,
  model: string,
  budget: number,
  named: boolean,
): Promise<Outcome> {
  const turns: Turn[] = [];
  const isDecision = (tool: string) =>
    TURN.decision_tools?.includes(tool as ConversationTurnDecision) === true;
  const server = toolServer(({ tool, input }) => {
    const turn = turns.at(-1);
    if (!isDecision(tool)) {
      turn?.reads.push(tool);
      return JSON.stringify({ found: [], note: "Nothing was found." });
    }
    if (turn !== undefined && turn.decided === null) {
      turn.decided = tool;
      turn.body =
        typeof input.body === "string"
          ? input.body
          : typeof input.goal === "string"
            ? JSON.stringify(input)
            : null;
    }
    return "Taken as this turn's decision. End the turn now, with no more tool calls.";
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SCENE_DEADLINE_MS);
  let ended = Promise.withResolvers<void>();
  const outcome: Outcome = {
    scene: scene.name,
    failed: null,
    cost: null,
    turns,
  };
  async function* messages() {
    for (const [index, { who, says, want }] of scene.said.entries()) {
      const body = named ? saidInTeamTalk(who, says) : says;
      const content =
        index === 0
          ? await freshText(scene, body, named)
          : `${clockNote(new Date(), "Asia/Seoul")}\n\n${body}`;
      turns.push({
        says,
        want,
        decided: null,
        body: null,
        reads: [],
        again: false,
        requests: [],
        output: 0,
        cost: 0,
      });
      yield sent(content);
      await ended.promise;
      const turn = turns.at(-1) as Turn;
      if (turn.decided !== null) continue;
      turn.again = true;
      yield sent(DECISION_ASKED_AGAIN);
      await ended.promise;
    }
  }
  const sent = (content: string) => {
    ended = Promise.withResolvers<void>();
    return {
      type: "user" as const,
      message: { role: "user" as const, content },
      parent_tool_use_id: null,
      session_id: "",
    };
  };
  const requests = new Map<string, Tokens>();
  let output = 0;
  const tools = turnTools(TURN);
  try {
    for await (const message of query({
      prompt: messages(),
      options: {
        abortController: abort,
        cwd: root,
        env: {
          ...sceneEnv(root),
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: "4096",
          DISABLE_COMPACT: "1",
        },
        maxBudgetUsd: budget,
        maxTurns: 60,
        model,
        permissionMode: "dontAsk",
        persistSession: false,
        settingSources: [],
        strictMcpConfig: true,
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: systemPromptAppend({
            appendSystemPrompt: turnInstructions(TURN)
              .map(({ text }) => text)
              .join("\n\n"),
          }),
        },
        tools: [],
        allowedTools: tools,
        mcpServers: {
          [SERVER]: { type: "http", url: `http://127.0.0.1:${server.port}/` },
        },
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        const strange = message.tools.filter((name) => !tools.includes(name));
        if (strange.length > 0) throw new StrangeTools(strange.join(", "));
      } else if (message.type === "assistant") {
        requests.set(message.message.id, tokensOf(message.message.usage));
      } else if (message.type === "result") {
        const turn = turns.at(-1);
        if (turn !== undefined) {
          turn.cost += message.total_cost_usd - (outcome.cost ?? 0);
          turn.requests.push(...requests.values());
          // A message's own count is of when it began.
          const written = Object.values(message.modelUsage).reduce(
            (sum, { outputTokens }) => sum + outputTokens,
            0,
          );
          turn.output += written - output;
          output = written;
        }
        requests.clear();
        outcome.cost = message.total_cost_usd;
        if (message.subtype !== "success") {
          outcome.failed = message.subtype;
          break;
        }
        ended.resolve();
      }
    }
  } catch (error) {
    if (error instanceof StrangeTools) throw error;
    outcome.failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
    abort.abort();
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
  return outcome;
}

const wasQuiet = ({ decided }: Turn) => decided === "no_reply";

function table(outcomes: readonly Outcome[]): string {
  const rows = SCENES.flatMap(({ name, said }) =>
    said.flatMap(({ says }) => {
      const turns = outcomes
        .filter(({ scene }) => scene === name)
        .flatMap((run) => run.turns.filter((turn) => turn.says === says))
        .filter(({ requests }) => requests.length > 0);
      const [first] = turns;
      if (first === undefined) return [];
      const mean = (of: (turn: Turn) => number) =>
        turns.reduce((sum, turn) => sum + of(turn), 0) / turns.length;
      const all = (of: (each: Tokens) => number) =>
        mean((turn) => turn.requests.reduce((sum, each) => sum + of(each), 0));
      return `| ${[
        name,
        says,
        first.want,
        `${turns.filter((turn) => (first.want === "quiet") === wasQuiet(turn)).length}/${turns.length}`,
        turns
          .map(
            ({ decided, again }) => `${decided ?? "none"}${again ? "*" : ""}`,
          )
          .join(" "),
        mean(({ requests }) => requests.length).toFixed(1),
        Math.round(all((each) => each.written)),
        Math.round(all((each) => each.cached)),
        Math.round(mean(({ output }) => output)),
        mean(({ cost }) => cost).toFixed(4),
      ].join(" | ")} |`;
    }),
  );
  const counted = SCENES.flatMap(({ name }) => {
    const turns = outcomes
      .filter(({ scene }) => scene === name)
      .flatMap((run) => run.turns)
      .filter(({ requests }) => requests.length > 0);
    if (turns.length === 0) return [];
    const off = (want: Said["want"]) => {
      const asked = turns.filter((turn) => turn.want === want);
      const wrong = asked.filter(
        (turn) =>
          (want === "quiet") !== wasQuiet(turn) || turn.decided === null,
      );
      return `${wrong.length}/${asked.length}`;
    };
    return [
      `${name}: answered between people ${off("quiet")}, left unanswered ${off("answer")}, asked again ${turns.filter(({ again }) => again).length}`,
    ];
  });
  return [
    ...counted,
    "",
    "`*`: decided once it was asked again.",
    "",
    "| Scene | Message | Wanted | As wanted | Decided | Requests | Cache written | Cache read | Output | USD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      plain: { type: "boolean", default: false },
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
  const picked = SCENES.filter(({ name }) => name.includes(values.only));
  const waiting = Array.from({ length: times }, () => picked).flat();
  if (!values.run) {
    for (const scene of picked) {
      const [first] = scene.said as [Said];
      const text = await freshText(
        scene,
        values.plain ? first.says : saidInTeamTalk(first.who, first.says),
        !values.plain,
      );
      console.log(
        `${scene.name}: the first message is ${new TextEncoder().encode(text).length} bytes`,
      );
      for (const { who, says, want } of scene.said) {
        console.log(`  [${want}] ${who}: ${says}`);
      }
    }
    console.log(`\nTools: ${turnTools(TURN).join(", ")}`);
    console.log(`\n${waiting.length} runs. No model was called.`);
    return;
  }
  if (values.ledger === undefined) throw new Error("--run needs --ledger");
  const ledger = await measureLedger(values.ledger, {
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
    const outcome = await converse(scene, values.model, budget, !values.plain);
    await ledger.end(budget, outcome.cost);
    outcomes.push(outcome);
    console.error(
      `${outcomes.length}/${total} ${outcome.scene}: $${outcome.cost?.toFixed(4) ?? "?"} ${outcome.failed ?? ""}`,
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
