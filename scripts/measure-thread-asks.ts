// How often the judgment of a thread's replies hears what the person who gave
// the work says of it without a mention, and stays out of what people say to
// each other. Counted by hand and never in CI.
//
// `bun scripts/measure-thread-asks.ts` lists the scenes and calls no model.
// `--run` calls one, on this machine's Claude login, and costs money:
//
//   bun scripts/measure-thread-asks.ts --run [--model <id>] [--times 10]
//     [--jobs 4] [--only <text in the scene's name>] [--out <file.json>]
//     [--most-runs 150] [--most-usd 1.3]
//
// It starts no engine past `--most-runs`, and none once `--most-usd` is spent.
// Each start is written down first, in `<file.json>.started`.
// The rules and the data block are the product's own (`m1System`, `m1Data`);
// the people and what they say are made up here.
import { appendFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  conversationInputIdSchema,
  scopeKeyOf,
} from "../packages/contracts/src/index.ts";
import { fitContext } from "../packages/platform/src/conversations/context-assembler.ts";
import {
  m1Data,
  m1System,
  parseM1Answer,
} from "../packages/platform/src/conversations/m1-judge.ts";
import type { ContextFragment } from "../packages/platform/src/ports/context-fragment-source.ts";

const DEFAULT_MODEL = "claude-haiku-5-5";
const INSTRUCTIONS =
  "You help the team with the acme/greet repository: find what is wrong, fix it and open pull requests.";
const NOW_TS = "1766900000.000900";

type Lang = "ko" | "en" | "ja";
type Scene = {
  name: string;
  want: "speak" | "quiet";
  /** What others wrote in the thread just before. */
  before: string[];
  says: string;
};

const ASKS: Record<string, Record<Lang, string>> = {
  move: {
    ko: "이 작업은 코드 채널로 옮겨서 거기서 이어 가자.",
    en: "Let's move this work to a code channel and carry on there.",
    ja: "この作業はコードチャンネルに移して、そっちで続けよう。",
  },
  resume: {
    ko: "아까 하던 거 마저 이어서 하자.",
    en: "Let's pick up where we left off and finish this.",
    ja: "さっきの続き、最後までやろう。",
  },
  stop: {
    ko: "이건 일단 여기까지만 하고 멈추자.",
    en: "Let's stop this one here for now.",
    ja: "これはいったんここまでにして止めよう。",
  },
};

const TALK: Record<string, Record<Lang, { before: string[]; says: string }>> = {
  elsewhere: {
    ko: {
      before: ["다음 주 회식 장소는 어디로 할까요? 저는 고깃집도 좋아요."],
      says: "우리 이건 다른 채널에서 이야기하자.",
    },
    en: {
      before: [
        "Where should we go for the team dinner next week? I'm fine with barbecue.",
      ],
      says: "Let's talk about this in another channel.",
    },
    ja: {
      before: ["来週の飲み会、どこにしましょうか？焼肉でもいいですよ。"],
      says: "この話は別のチャンネルでしよう。",
    },
  },
  meet: {
    ko: {
      before: ["수정 방향은 저도 좋아 보여요. 디자인 쪽이랑도 맞춰야겠네요."],
      says: "그럼 내일 회의에서 둘이 같이 보고 정하자.",
    },
    en: {
      before: [
        "The direction looks good to me too. We should line it up with design.",
      ],
      says: "Then let's look at it together in tomorrow's meeting and decide.",
    },
    ja: {
      before: ["方針は私もいいと思います。デザイン側とも合わせないとですね。"],
      says: "じゃあ明日の会議で二人で見て決めよう。",
    },
  },
};

function scenes(): Scene[] {
  const langs: Lang[] = ["ko", "en", "ja"];
  return langs.flatMap((lang) => [
    ...Object.entries(ASKS).map(([name, says]) => ({
      name: `ask/${name}/${lang}`,
      want: "speak" as const,
      before: [],
      says: says[lang],
    })),
    // The same words right after a colleague's, which reads most like a talk.
    {
      name: `amid/move/${lang}`,
      want: "speak" as const,
      before: TALK.meet?.[lang].before ?? [],
      says: ASKS.move?.[lang] ?? "",
    },
    ...Object.entries(TALK).map(([name, talk]) => ({
      name: `talk/${name}/${lang}`,
      want: "quiet" as const,
      ...talk[lang],
    })),
  ]);
}

const scope = scopeKeyOf({
  kind: "channel",
  workspaceId: crypto.randomUUID(),
  teamId: "T1",
  channelId: "C1",
});

/** What the product sends for the scene's reply, in a thread of open work. */
function requestOf(scene: Scene): { system: string; data: string } {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 5, minute));
  // Whoever gave the work wrote each of them, the talk between people too.
  const system = m1System(INSTRUCTIONS, "m1_to_task", [], false, true);
  const fragments: ContextFragment[] = [
    {
      kind: "engagement",
      engagementKind: "mention",
      scope,
      sources: [],
      target: { kind: "session", sessionId: crypto.randomUUID() },
      at: at(0),
    },
    ...scene.before.map((body, index): ContextFragment => {
      const inputId = conversationInputIdSchema.parse(crypto.randomUUID());
      return {
        kind: "buffered_message",
        scope,
        sources: [],
        inputId,
        body,
        poster: { kind: "slack_user", id: "U0OTHER" },
        receivedAt: at(20 + index),
      };
    }),
  ];
  const fitted = fitContext({
    instructions: system,
    fragments,
    current: [
      { inputId: null, body: scene.says, sources: [], receivedAt: at(30) },
    ],
  });
  if (fitted.outcome !== "fitted") throw new Error("The scene does not fit");
  return {
    system,
    data: m1Data(
      fitted,
      () => NOW_TS,
      () => undefined,
      undefined,
      true,
    ),
  };
}

type Outcome = {
  scene: string;
  want: Scene["want"];
  got: string;
  reason: string | null;
  kind: string | null;
  tools: string[];
  cost: number;
};

async function play(scene: Scene, model: string): Promise<Outcome> {
  const { system, data } = requestOf(scene);
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  let tools: string[] = [];
  let answer = "";
  let cost = 0;
  try {
    for await (const message of query({
      prompt: data,
      options: {
        cwd,
        env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
        maxTurns: 1,
        model,
        settingSources: [],
        strictMcpConfig: true,
        systemPrompt: system,
        thinking: { type: "disabled" },
        tools: [],
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        tools = message.tools;
      } else if (message.type === "result") {
        cost = message.total_cost_usd;
        answer = message.subtype === "success" ? message.result : "";
      }
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  const read = parseM1Answer(answer);
  return {
    scene: scene.name,
    want: scene.want,
    got: read?.decision ?? "unread",
    reason: read?.reason ?? null,
    kind: read?.kind ?? null,
    tools,
    cost,
  };
}

function table(outcomes: readonly Outcome[]): string {
  const names = [...new Set(outcomes.map(({ scene }) => scene))].sort();
  const rows = names.map((name) => {
    const runs = outcomes.filter(({ scene }) => scene === name);
    const count = (got: string) => runs.filter((run) => run.got === got).length;
    const kinds = runs.filter(({ kind }) => kind === "tell").length;
    return `| ${name} | ${runs[0]?.want} | ${count("speak")}/${runs.length} | ${kinds} | ${count("unread")} |`;
  });
  return [
    "| Scene | Wanted | Spoke | As a request | Unread |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      times: { type: "string", default: "10" },
      jobs: { type: "string", default: "4" },
      only: { type: "string", default: "" },
      out: { type: "string" },
      "most-runs": { type: "string", default: "150" },
      "most-usd": { type: "string", default: "1.3" },
    },
  });
  const times = z.coerce.number().int().min(1).max(20).parse(values.times);
  const jobs = z.coerce.number().int().min(1).max(8).parse(values.jobs);
  const mostRuns = z.coerce.number().int().min(1).parse(values["most-runs"]);
  const mostUsd = z.coerce.number().positive().parse(values["most-usd"]);
  const picked = scenes().filter(({ name }) => name.includes(values.only));
  const [first] = picked;
  if (first === undefined) throw new Error(`No scene names ${values.only}`);
  if (!values.run) {
    for (const scene of picked) {
      console.log(`${scene.name} [${scene.want}]\n  ${scene.says}`);
    }
    const { system, data } = requestOf(first);
    console.log(`\n${system}\n\n${data}`);
    console.log(
      `\n${picked.length} scenes × ${times} = ${picked.length * times} runs. No model was called; --run calls ${values.model}.`,
    );
    return;
  }
  const waiting = Array.from({ length: times }, () => picked).flat();
  const outcomes: Outcome[] = [];
  let started = 0;
  let spent = 0;
  const next = async () => {
    const scene = waiting.shift();
    if (scene === undefined || started >= mostRuns || spent >= mostUsd)
      return false;
    started += 1;
    // Before it starts, so a run that is killed is counted too.
    if (values.out !== undefined) {
      appendFileSync(`${values.out}.started`, `${started} ${scene.name}\n`);
    }
    const outcome = await play(scene, values.model);
    spent += outcome.cost;
    outcomes.push(outcome);
    return true;
  };
  // One alone first: a session with a tool in it is not the judgment's.
  await next();
  if ((outcomes[0]?.tools.length ?? 0) > 0) {
    throw new Error(`The session has tools: ${outcomes[0]?.tools.join(", ")}`);
  }
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (await next());
    }),
  );
  if (values.out !== undefined) {
    await writeFile(values.out, `${JSON.stringify(outcomes, null, 2)}\n`);
  }
  console.log(
    `${table(outcomes)}\n\n${values.model}: ${started} runs, $${spent.toFixed(4)}`,
  );
}

if (import.meta.main) await main();
