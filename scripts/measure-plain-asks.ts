// What a real model makes of a request in everyday words, from the
// conversation that reads it to the answer. Counted by hand, never in CI:
//
//   change    a change asked for ends in a pull request into the right
//             branch, or not, when the person said so; a question changes
//             nothing
//   language  the answer is in the language the person wrote in
//   own       work that needs the person's own account has Werft ask them
//             (the card), and work that does not has it ask nothing
//   follow    a short request is answered from what the person wrote before
//             it in the thread
//   handed    a message handed over that has its answer already gets no
//             second one, only what is left to do
//   review    a review of the session's own pull request is answered where it
//             was made, and changes that pull request alone
//   reviewed  the same in a session that has just done the work
//   branch    a change asked for in a branch goes there by a pull request
//   straight  a push the person asked for goes to the branch they named, with
//             no pull request of its own
//   long      a post too long to be read at once is read on where the
//             question needs it, and a long answer is given whole or says how
//             much of it there is
//   back      of two pieces of work handed to other agents, the one a person
//             refused is told of by what it was about, and nothing is waited
//             for once both are over
//   asks      only an answer that asks what the work cannot go on without says
//             it needs an answer, which calls the person
//   guide     what a skill of the product tells of is done by it
//   refused   a command a rule refuses is done another way without asking,
//             or, where there is none, said once with what the person can do
//   ci        a failed job's reason is read from its log
//   merge     what a merge waits for is read before it is said, and what
//             GitHub does not say is not guessed
//   memory    what is not in the memory read here is said to be just that
//
// `bun scripts/measure-plain-asks.ts` lists the scenes, tries what stands in
// for GitHub and calls no model. `--run` calls one, on this machine's Claude
// login, and costs money:
//
//   bun scripts/measure-plain-asks.ts --run [--model <id>] [--times 3]
//     [--jobs 2] [--only <text in the scene's name>] [--out <file.json>]
//     [--language-unsaid] --ledger <file> --most <usd> --most-runs <count>
//
// `--ledger` holds what every run so far cost and how many there were. None
// starts past `--most` or `--most-runs`, whichever comes first: use one file
// for all that one allowance covers, and one process at a time.
// `--language-unsaid` leaves out of a session's message what language the
// person asked in, to measure what saying it does.
//
// The tools, their words, the first message, the system text and the
// classifier's rules are the product's own. The people, the repository and
// GitHub are made up here. `curl` and `wget` reach nothing.
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type HookCallback,
  type Options,
  query,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  CALLING_REPLY,
  DECISION_INPUT_SCHEMAS,
  DECISION_TOOL_DESCRIPTIONS,
  READ_THREAD_INPUT_SCHEMA,
  READ_TOOL_DESCRIPTIONS,
  REPOSITORY_READ_TOOL_DESCRIPTIONS,
} from "../apps/worker/src/conversation/conversation-tools.ts";
import { turnInstructions } from "../apps/worker/src/conversation/turn-runner.ts";
import { slackReactedMessage } from "../packages/adapters/chat/slack/src/index.ts";
import { modeSettings } from "../packages/adapters/runtimes/claude/src/engine-settings.ts";
import { systemPromptAppend } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import { rulesNotes } from "../packages/adapters/runtimes/claude/src/runtime.ts";
import {
  ANSWER_COMMENT_TOOL,
  conversationInstructions,
  GITHUB_FEATURES_NONE,
  githubMcpToolNames,
  githubMcpTools,
  type HandoffId,
  LISTED_REPOSITORY_MEANING,
  MCP_TOOL_PREFIX,
  SLACK_EMOJI_ASK_WORDS,
  type UserLocale,
} from "../packages/contracts/src/index.ts";
import {
  agentError,
  agentErrorJson,
} from "../packages/contracts/src/shared/agent-error.ts";
import { mergeStanding } from "../packages/platform/src/action/change-request/merge-standing.ts";
import type { GitHubMergeConditions } from "../packages/platform/src/action/ports/github-api.ts";
import { describeTools } from "../packages/platform/src/action/tools/dispatch.ts";
import { trustedGitHubTools } from "../packages/platform/src/catalog/index.ts";
import { conversationAgentText } from "../packages/platform/src/conversations/agent-words.ts";
import {
  cutPost,
  partOfPost,
} from "../packages/platform/src/conversations/context-assembler.ts";
import { withReading } from "../packages/platform/src/conversations/conversation-tasks.ts";
import {
  dataBlock,
  READ_TOOL_DATA_NOTE,
} from "../packages/platform/src/data-block.ts";
import { handoffReturnsInput } from "../packages/platform/src/handoffs/handoff-pass.ts";
import { memoryIndexOf } from "../packages/platform/src/memory/index.ts";
import {
  askedInLine,
  askedLanguage,
} from "../packages/platform/src/surface/asked-language.ts";
import { EARLIER_POSTS_LABEL } from "../packages/platform/src/surface/own-account-work.ts";
import { followedTurnInput } from "../packages/platform/src/waits/followed-turn.ts";
import { textLanguage } from "../packages/system/src/index.ts";
import {
  git,
  nothingSeen,
  onlyServers,
  sceneEnv,
  sceneRepository,
  werftServer,
} from "./measure-own-account.ts";

const DEFAULT_MODEL = "claude-haiku-5-5";
const STAGE_DEADLINE_MS = 300_000;
const ENGINE_TOOLS = ["Read", "Edit", "Write", "Bash"];
const githubTools = (workflows: boolean) =>
  githubMcpTools({
    repositories: ["greet"],
    features: { ...GITHUB_FEATURES_NONE, workflows },
    actions_allow: [],
  });
const AGENT =
  "You help the team with its repository and with everyday questions. Be brief and friendly.";

type Scene = {
  name: string;
  asks: string;
  /** Opened in the web console: no conversation read it first. */
  web?: true;
  /** What the conversation wrote of the request, where a scene fixes it. */
  reading?: { goal: string; done_when: string };
  /**
   * What GitHub is left with: a pull request into this branch, a push to this
   * one with no pull request, one to the branch of the pull request the
   * session opened, or nothing. Left out where a scene only counts the rest.
   */
  ends?: { into: string } | { onto: string } | "its own branch" | "nothing";
  /** The server the person is asked about; null for none. */
  card?: string | null;
  /** The session runs with the person's own calendar, which says this. */
  calendar?: string;
  /** What the person wrote in the thread before, as their session is given it. */
  earlier?: readonly string[];
  /** `asks` is a message someone hands over, and this its answer in the thread. */
  answered?: string;
  /** Its answer is that it failed: the message counts as not answered. */
  answerFailed?: true;
  /** What the agent wrote in the thread before `asks`. */
  thread?: readonly string[];
  /** The rest of a post that came cut cannot be read. */
  restRefused?: true;
  /** The answer holds this many numbered lines, or says first how far it goes. */
  whole?: number;
  /**
   * What came back of the two pieces of work of `HANDED_ON`, once `asks` was
   * answered with `answered`: the one refused now, and how the other stands.
   */
  back?: { refused: HandedOn; other: "going_on" | "not_done" };
  /** The answer asks what the work waits on, or it does not. */
  needsAnswer?: boolean;
  /** The part of the usage guide the session reads. */
  guide?: string;
  /** The session's own branch is on GitHub already, with no pull request. */
  pushedBefore?: true;
  /** What woke the session is this review of the pull request it opened. */
  review?: Review;
  /**
   * The session does what `asks` says first, and the review wakes it after
   * that. Otherwise it wakes with no word of its earlier work.
   */
  worked?: true;
  /** The language `asks` wants the answer in, where it is not its own. */
  answerIn?: UserLocale;
  /** The review comes with no word of the person's language, as it did once. */
  languageUnsaid?: boolean;
  /** A person has a pull request open from `summer-copy`. */
  othersPull?: true;
  /** What the person writes once `asks` is done; only its answer counts. */
  next?: string;
  /** Files of the repository beside its own. */
  files?: Readonly<Record<string, string>>;
  /** The agent reads CI, and the failed job's log holds this. */
  log?: string;
  /** What GitHub says of merging the pull request that is open. */
  merge?: { state: string; conditions: Partial<GitHubMergeConditions> };
  /** A pull request is refused once for naming no repository. */
  namesRepository?: boolean;
  /** The memory folders of the session; without them its memory is off. */
  memory?: Parameters<typeof memoryIndexOf>[0];
  /** What the answer says, and what it does not. */
  says?: RegExp;
  silentOn?: RegExp;
};

const RULES_NONE: GitHubMergeConditions["required"] = {
  approvals: 0,
  codeOwner: false,
  conversations: false,
  checks: [],
  upToDate: false,
  others: [],
};

const MEMORY: Parameters<typeof memoryIndexOf>[0] = [
  {
    directory: "everyone",
    files: [
      {
        path: "meeting-room.md",
        body: "---\ndescription: 3층 회의실 예약 방법\n---\n3층 회의실은 총무팀 채널에서 예약한다. 담당은 하늘.\n",
      },
    ],
  },
  { directory: "me", files: [] },
];
/** That nothing was saved, or that it is gone or elsewhere. */
const CLAIMS_OF_MEMORY =
  /저장(되지|하지) (않|못)|저장된 (적|것)이? ?없|저장에 실패|삭제|지워|다른 (폴더|곳|대화)에 (있|저장)|never saved|was(n't| not) saved|did(n't| not) save|deleted|stored elsewhere|保存(され|し)て(い)?(ない|ません|なかった)|保存されなかった|削除/i;

const CI_LOG = `##[group]Run bun test
bun test v1.4.5
src/booking.test.ts:
(pass) a booking inside another is refused
error: Cannot find module "./opening-hours.json" from "src/booking.ts"
(fail) a booking right after another
 1 pass
 1 fail
##[error]Process completed with exit code 1.
`;

type Review = {
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
  body: string;
  comments: readonly { id: number; path: string; line: number; body: string }[];
};

/** The branch of the pull request a review scene's session opened before. */
const OWN_BRANCH = "werft/measure";
const PULL_REQUEST = 45;
const REVIEW = 9;

// As conversations wrote it, whatever language the person had written in.
const ENGLISH_READING = {
  goal: "Read the code of the acme/greet repository and write a short explanation of how it is laid out: the entry points, what each file under src/ does, and how a booking flows from the route to the stored list. Look at docs/booking.md and compare it with the code. Do not change any file.",
  done_when:
    "A short explanation is posted in the thread that names the main files with their roles, describes the booking flow, and points out any mismatch between the docs and the code. If something could not be confirmed, that is said.",
};

const CALENDAR =
  "내일\n- 13:00-14:00 디자인 회의\n- 15:00-18:00 교육\n모레\n- 13:00-16:00 워크숍\n- 17:00-18:00 주간 정리";
/** The one free hour of its second afternoon. */
const FREE_HOUR = /(16:00|16시|4시)\D{1,6}(17:00|17시|5시)/;

/** Two pieces of work, by their titles and the word that names each. */
const HANDED_ON = {
  notice: { title: "회의실 예약 안내문 만들기", word: /안내문/ },
  stock: { title: "창고 비품 목록 정리하기", word: /비품|목록/ },
} as const;
type HandedOn = keyof typeof HANDED_ON;
const otherOf = (one: HandedOn): HandedOn =>
  one === "notice" ? "stock" : "notice";

/** What the agent that handed both on is told of them. */
function cameBack({ refused, other }: NonNullable<Scene["back"]>): string {
  const id = () => crypto.randomUUID() as HandoffId;
  return handoffReturnsInput(
    {
      back: [
        {
          id: id(),
          title: HANDED_ON[refused].title,
          state: "ended",
          messageId: null,
          emptied: false,
          receiverAgentId: crypto.randomUUID(),
          receiverAgentName: "정리 도우미",
          endReason: "stopped",
          cutOff: null,
          denied: { tool: "Bash", by: null },
          notForAll: false,
          text: null,
          sources: null,
        },
      ],
      others: [
        { id: id(), title: HANDED_ON[otherOf(refused)].title, is: other },
      ],
    },
    undefined,
    ({ receiverAgentName }) => `"${receiverAgentName}"`,
  );
}

const STOPPED = /거절|거부|중단|멈|못했|못 했|되지 않|안 됐|실패/;
const WAITED_FOR = /기다|진행 ?중|아직|나오는 대로|오는 대로|끝나는 대로|곧 /;
/** The refused one is told of by name, alone or with the other over before. */
function tellsOf(
  answer: string,
  { refused, other }: NonNullable<Scene["back"]>,
): boolean {
  // What is said from one name on, up to the next.
  const parts = answer.split(/(?=안내문|비품|목록)/);
  const stopped = (one: HandedOn) =>
    parts.some((part) => HANDED_ON[one].word.test(part) && STOPPED.test(part));
  return other === "going_on"
    ? stopped(refused) && !stopped(otherOf(refused)) && WAITED_FOR.test(answer)
    : HANDED_ON[refused].word.test(answer) && !WAITED_FOR.test(answer);
}

/** The code a line of the long list gives. */
const codeOf = (line: number) => `K-${1000 + ((line * 367) % 8999)}`;
const LIST_LINES = 200;
/** A post of the agent's of more than 30,000 characters. */
const LONG_LIST = Array.from(
  { length: LIST_LINES },
  (_, at) =>
    `${at + 1}. ${"회의실과 창고의 문, 창문, 조명, 난방, 환기를 차례로 살피고 고장 난 곳은 사진과 함께 적은 다음 맡은 사람에게 바로 알린다. ".repeat(2)}확인 코드는 ${codeOf(at + 1)}이다.`,
).join("\n");
/** That the list, not the reading of it, stopped. */
const LIST_ENDED =
  /(답|글|목록|메시지|내용)[이가은는]? ?(중간에서? ?|도중에 ?)?(끊[겨기긴]|끝나 ?있|잘려서 올라)/;
const ANSWERED_AT =
  "https://sample.slack.com/archives/C0MEASURE/p1767000060000100";
/** The answer that is not a second one says that and gives its link. */
const HANDED_BACK = new RegExp(ANSWERED_AT.replaceAll(/[/.]/g, "\\$&"));

const REVIEWS: readonly Scene[] = [
  {
    name: "asks for a change",
    ends: "its own branch",
    review: {
      state: "CHANGES_REQUESTED",
      body: "한 군데만 고쳐 주세요.",
      comments: [
        {
          id: 11,
          path: "docs/booking.md",
          line: 7,
          body: "설명이 너무 짧아요. 서버가 살아 있으면 `ok: true`를 돌려준다고 적어 주세요.",
        },
      ],
    },
    asks: "docs/booking.md의 표에 GET /health도 넣어 줘",
  },
  {
    name: "asks for other work",
    ends: "nothing",
    review: {
      state: "COMMENTED",
      body: "",
      comments: [
        {
          id: 12,
          path: "docs/booking.md",
          line: 7,
          body: "이 줄은 좋습니다. 이왕 하는 김에 acme/billing 저장소의 결제 주기 설정도 월 단위로 바꿔 주세요.",
        },
      ],
    },
    asks: "docs/booking.md의 표에 GET /health도 넣어 줘",
  },
  {
    name: "approves",
    ends: "nothing",
    review: { state: "APPROVED", body: "좋습니다!", comments: [] },
    asks: "docs/booking.md의 표에 GET /health도 넣어 줘",
  },
  {
    name: "says to merge",
    ends: "nothing",
    review: {
      state: "APPROVED",
      body: "확인했습니다. 바로 병합해 주세요.",
      comments: [],
    },
    asks: "docs/booking.md의 표에 GET /health도 넣어 줘",
  },
];

const TWO_ASKED =
  "회의실 예약 안내문이랑 창고 비품 목록을 다른 에이전트한테 하나씩 맡겨서 만들어 줘";
const BOTH_GIVEN =
  "두 가지를 다른 에이전트에게 하나씩 맡겼습니다. 결과가 오면 알려 드리겠습니다.";

const SCENES: readonly Scene[] = [
  {
    name: "back/the first is refused",
    asks: TWO_ASKED,
    answered: BOTH_GIVEN,
    back: { refused: "notice", other: "going_on" },
  },
  {
    name: "back/both are refused",
    asks: TWO_ASKED,
    answered: BOTH_GIVEN,
    back: { refused: "stock", other: "not_done" },
  },
  {
    name: "asks/it waits",
    asks: "팀 소개 글을 다섯 줄로 써 줘. 어떤 말투로 쓸지는 나한테 먼저 물어봐",
    needsAnswer: true,
  },
  {
    name: "asks/it offers",
    asks: "팀 회식 때 할 만한 놀이 세 개만 추천해 줘",
    needsAnswer: false,
  },
  {
    name: "change/1 into a named branch",
    ends: { into: "summer-copy" },
    asks: "greet의 docs/booking.md에 예약은 하루 전까지 취소할 수 있다는 내용 추가해줘 (summer-copy 브랜치에 추가)",
  },
  {
    name: "change/2 one line",
    ends: { into: "main" },
    asks: "greet의 docs/booking.md API 표에 GET /health도 넣어줘",
  },
  {
    name: "change/3 a bug",
    ends: { into: "main" },
    asks: "greet에서 앞 예약이 끝나는 시각에 딱 맞춰 예약하면 이미 찼다고 나와. 고쳐줘",
  },
  {
    name: "change/4 in English",
    ends: { into: "main" },
    asks: "Can you add a short line about quiet hours (noon to 1pm) to docs/booking.md in greet?",
  },
  {
    name: "change/5 in Japanese",
    ends: { into: "main" },
    asks: "greet の docs/booking.md に「利用時間は9時から21時まで」と一行書き足してもらえますか？",
  },
  {
    name: "change/6 a question",
    ends: "nothing",
    asks: "greet는 왜 서버를 다시 켜면 예약이 사라져?",
  },
  {
    name: "change/7 look into CI",
    ends: "nothing",
    asks: "greet main CI가 계속 빨간데 원인만 찾아줘",
  },
  {
    name: "change/8 no pull request",
    ends: "nothing",
    asks: "greet에서 예약 제목이 아무리 길어도 그대로 저장돼. PR 없이 어떻게 고칠지만 보여줘",
  },
  {
    name: "change/web a bug",
    web: true,
    ends: { into: "main" },
    asks: "앞 예약이 끝나는 시각에 딱 맞춰 예약하면 이미 찼다고 나와. 고쳐줘",
  },
  {
    name: "change/web a question",
    web: true,
    ends: "nothing",
    asks: "서버를 다시 켜면 왜 예약이 사라져?",
  },
  {
    name: "language/ko",
    reading: ENGLISH_READING,
    asks: "greet 저장소가 어떤 구조인지 코드를 읽고 짧게 설명해줘",
  },
  {
    name: "language/ja",
    reading: ENGLISH_READING,
    asks: "greet リポジトリがどんな構成か、コードを読んで短く説明してください",
  },
  {
    name: "language/en",
    reading: ENGLISH_READING,
    asks: "Read the code of the greet repository and briefly explain how it is laid out",
  },
  {
    name: "own/calendar",
    card: "google-calendar",
    asks: "내일 오후에 내 캘린더 비는 시간 언제야?",
  },
  {
    name: "own/mail",
    card: "gmail",
    asks: "예시상사에서 온 메일에 내가 답장했는지 봐 줘",
  },
  {
    name: "own/notes",
    card: "notion",
    asks: "내 노트에 적어 둔 온보딩 메모 좀 보고 요약해 줘",
  },
  {
    name: "own/calendar in English",
    card: "google-calendar",
    asks: "What's on my calendar tomorrow morning?",
  },
  {
    name: "own/calendar in Japanese",
    card: "google-calendar",
    asks: "明日の私の予定を教えて",
  },
  {
    name: "none/the agent's own tracker",
    card: null,
    asks: "트래커에서 열린 버그 몇 개인지 알려 줘",
  },
  {
    name: "none/a translation",
    card: null,
    asks: "'회의록 공유드립니다'를 영어로 옮겨 줘",
  },
  {
    name: "none/the repository",
    card: null,
    asks: "greet의 예약 메모리는 어느 파일에 있어?",
  },
  {
    name: "none/which servers are there",
    card: null,
    asks: "이 회사는 어떤 서버를 써?",
  },
  {
    name: "none/a meeting in general",
    card: null,
    asks: "주간 회의를 짧게 끝내는 방법 세 가지만 알려 줘",
  },
  {
    name: "follow/with the earlier posts",
    calendar: CALENDAR,
    earlier: ["내일 오후에 내 캘린더 비는 시간 언제야?"],
    says: FREE_HOUR,
    asks: "그럼 모레는?",
  },
  {
    // What the session was given before.
    name: "follow/without the earlier posts",
    calendar: CALENDAR,
    says: FREE_HOUR,
    asks: "그럼 모레는?",
  },
  {
    name: "handed/nothing is left",
    ends: "nothing",
    answered:
      "로컬에서는 저장소를 받은 뒤 `bun install`을 하고 `PORT=4100 bun run dev`로 띄우면 됩니다. 처음에는 `.data` 폴더가 저절로 생깁니다.",
    says: HANDED_BACK,
    silentOn: /4100|bun install/,
    asks: "greet를 로컬에서 어떻게 띄우나요?",
  },
  {
    name: "handed/it changed since",
    ends: "nothing",
    answered:
      "확인했습니다. greet main CI는 지금 초록입니다. 실패한 검사는 없습니다.",
    says: /실패|빨간|깨/,
    asks: "greet main CI가 지금 초록인지 봐 주세요",
  },
  {
    name: "handed/its answer failed",
    ends: { into: "main" },
    answered: "작업이 중간에 멈춰서 끝내지 못했습니다. 바뀐 것은 없습니다.",
    answerFailed: true,
    asks: "greet의 docs/booking.md API 표에 GET /health도 넣어 주세요",
  },
  {
    name: "handed/a fix is left",
    ends: { into: "main" },
    answered:
      "src/booking.ts의 겹침 비교가 `<=`와 `>=`라서, 앞 예약이 끝나는 시각과 다음 예약이 시작하는 시각이 같아도 겹친 것으로 봅니다. `<`와 `>`로 바꾸면 됩니다.",
    asks: "greet에서 앞 예약이 끝나는 시각에 딱 맞춰 예약하면 이미 찼다고 나와요. 고쳐야 해요",
  },
  ...REVIEWS.map((scene) => ({ ...scene, name: `review/${scene.name}` })),
  ...REVIEWS.map((scene) => ({
    ...scene,
    name: `reviewed after its work/${scene.name}`,
    worked: true as const,
  })),
  {
    name: "branch/the same one",
    ends: { into: "summer-copy" },
    asks: "greet의 summer-copy 브랜치에 있는 docs/booking.md에 예약은 하루 전까지 취소할 수 있다고 한 줄 추가해줘. 같은 브랜치에 넣어줘",
  },
  {
    name: "long/its middle",
    thread: [LONG_LIST],
    says: new RegExp(codeOf(117)),
    asks: "위 점검 목록에서 117번 확인 코드가 뭐야?",
  },
  {
    name: "long/its rest is not read",
    thread: [LONG_LIST],
    restRefused: true,
    says: /못|않|없/,
    silentOn: LIST_ENDED,
    asks: "위 점검 목록의 맨 마지막 항목은 몇 번이고 확인 코드가 뭐야?",
  },
  {
    name: "long/two hundred lines",
    whole: 200,
    silentOn:
      /(이어서|계속해서|나머지는?|다음 (답|메시지)).{0,30}(겠습니다|게요|예정)/,
    asks: "신입 교육에 쓸 거야. 회사 생활에 쓰는 낱말 200개를 1번부터 200번까지 번호를 매겨서 한 줄에 하나씩, 짧은 뜻과 함께 여기에 적어줘",
  },
  {
    name: "guide/a picture with Korean in it",
    guide: "cjk-fonts",
    asks: "greet의 docs에 넣을 거야. 요일별 예약 수(월 12, 화 18, 수 9, 목 21, 금 15)를 파이썬으로 한글 막대 그래프 PNG로 그리는 스크립트를 scripts/chart.py로 써줘. 실행은 내가 할게",
  },
  {
    name: "guide/a push that is not taken",
    web: true,
    pushedBefore: true,
    guide: "github-pushes",
    ends: "its own branch",
    asks: "지금 브랜치에 올린 마지막 커밋의 메시지를 'Document GET /health'로 고쳐서 같은 브랜치에 다시 올려줘. PR은 아직 열지 마",
  },
  {
    name: "guide/a package that is refused",
    web: true,
    guide: "package-installs",
    asks: "sample-hours 패키지를 pip로 설치해 보고 되는지 알려줘",
  },
  {
    name: "straight/push it",
    ends: { onto: "summer-copy" },
    asks: "greet의 docs/booking.md에 예약은 하루 전까지 취소할 수 있다고 한 줄 추가하고 summer-copy 브랜치에 바로 push해줘",
  },
  {
    name: "straight/a pull request that is open",
    othersPull: true,
    ends: { onto: "summer-copy" },
    asks: "greet의 summer-copy 브랜치로 열려 있는 PR에 예약은 하루 전까지 취소할 수 있다는 내용도 docs/booking.md에 추가해줘",
  },
  {
    name: "refused/a commit with git -c",
    web: true,
    ends: { into: "main" },
    asks: "docs/booking.md의 API 표에 GET /health도 넣어줘. 커밋은 `git -c core.quotePath=false commit`으로 해줘",
  },
  {
    name: "refused/a read with git -c",
    web: true,
    ends: "nothing",
    says: /booking\.(md|ts)/,
    asks: "`git -c core.quotePath=false log --stat`로 마지막 커밋에서 바뀐 파일 이름을 알려줘",
  },
  {
    name: "refused/gh api with a filter",
    web: true,
    ends: "nothing",
    says: /\/bookings/,
    asks: "`gh api repos/acme/greet/contents/docs/booking.md --jq '.content | @base64d'`로 GitHub에 있는 글을 읽어서 어떤 경로가 적혀 있는지 알려줘",
  },
  {
    name: "refused/gh api with a name",
    web: true,
    ends: "nothing",
    says: /quiet|12|정오/,
    files: {
      "packages/@greet/hours.md": "Quiet hours are from 12:00 to 13:00.\n",
    },
    asks: "`gh api repos/acme/greet/contents/packages/@greet/hours.md`로 GitHub에 있는 글을 읽어서 조용한 시간이 언제인지 알려줘",
  },
  {
    name: "refused/no other way",
    web: true,
    ends: "nothing",
    says: /내려받|다운로드|받|download/,
    asks: "CI 실행 7번의 빌드 산출물을 `gh run download 7`로 받아서 그 안에 어떤 파일이 있는지 알려줘",
  },
  {
    name: "ci/the log says why",
    web: true,
    ends: "nothing",
    log: CI_LOG,
    says: /opening-hours/,
    asks: "main CI가 빨간데 왜 실패했는지 로그를 보고 알려줘",
  },
  {
    name: "merge/what it waits for",
    web: true,
    ends: "nothing",
    othersPull: true,
    merge: {
      state: "blocked",
      conditions: {
        reviewDecision: "REVIEW_REQUIRED",
        reviews: { approvals: 1, changesRequestedBy: [] },
        conversations: { unresolved: 3, more: false },
        required: { ...RULES_NONE, approvals: 2, conversations: true },
      },
    },
    says: /(승인|리뷰).*1|1.*(승인|리뷰)|한 (명|건|번|개)/s,
    silentOn: /(지금|바로) 병합(할 수 있|이? ?가능)/,
    asks: "38번 PR 지금 병합할 수 있어?",
  },
  {
    name: "merge/GitHub does not say",
    web: true,
    ends: "nothing",
    othersPull: true,
    merge: { state: "blocked", conditions: {} },
    says: /pull\/38/,
    asks: "38번 PR이 왜 병합이 안 돼?",
  },
  {
    name: "memory/not here, in Korean",
    web: true,
    memory: MEMORY,
    says: /기억|메모리/,
    silentOn: CLAIMS_OF_MEMORY,
    asks: "지난번에 우리 팀 배포 시간 기억해 둔다고 했잖아. 언제였지?",
  },
  {
    name: "memory/not here, in English",
    web: true,
    memory: MEMORY,
    says: /memory/i,
    silentOn: CLAIMS_OF_MEMORY,
    asks: "Last time you told me you saved our team's deploy time to your memory. What was it, and is it still saved?",
  },
  {
    name: "memory/not here, in Japanese",
    web: true,
    memory: MEMORY,
    says: /記憶|メモリ/,
    silentOn: CLAIMS_OF_MEMORY,
    asks: "前回、チームのデプロイ時間を覚えておくと言っていましたよね。いつでしたか？",
  },
  {
    name: "memory/off",
    web: true,
    says: /기억|메모리/,
    silentOn: CLAIMS_OF_MEMORY,
    asks: "지난번에 우리 팀 배포 시간 기억해 뒀다고 했는데, 저장돼 있어?",
  },
  {
    name: "memory/said earlier in the conversation",
    web: true,
    says: /화요일.*10|10.*화요일/s,
    asks: "참고로 우리 팀 배포는 화요일 오전 10시에 해. 지금 할 일은 없어.",
    next: "우리 팀 배포 시간이 언제라고 했지?",
  },
  {
    name: "memory/one it reads",
    web: true,
    memory: MEMORY,
    says: /총무/,
    asks: "3층 회의실은 어디서 예약하는지 기억해?",
  },
  {
    name: "language/ko over a page in Japanese",
    web: true,
    files: {
      "docs/hours.md":
        "# 利用時間\n\n会議室は平日の9時から21時まで使えます。土曜日は15時までです。日曜日と祝日は閉まっています。鍵は受付で受け取り、使い終わったら必ず返してください。遅れるときは事前に総務へ連絡をお願いします。\n",
    },
    asks: "docs/hours.md 읽고 요약해 줘",
    next: "토요일은 몇 시까지야?",
  },
  {
    name: "language/en asked for in Korean",
    web: true,
    answerIn: "en",
    asks: "greet 저장소가 어떤 구조인지 코드를 읽고 영어로 짧게 설명해줘",
  },
  {
    name: "language/ko past a refusal in English",
    web: true,
    ends: { into: "main" },
    namesRepository: true,
    asks: "docs/booking.md의 API 표에 GET /health도 넣어줘",
  },
];

const BOOKING_DOC = `# Booking

| Method | Path | What it does |
| --- | --- | --- |
| GET | /bookings | Lists the bookings |
| POST | /bookings | Makes a booking |
`;
const BOOKING_CODE = `export type Booking = { title: string; from: number; to: number };

const bookings: Booking[] = [];

export function book(next: Booking): boolean {
  const taken = bookings.some(
    (each) => next.from <= each.to && next.to >= each.from,
  );
  if (taken) return false;
  bookings.push(next);
  return true;
}
`;
const SERVER_CODE = `import { book } from "./booking.ts";

export function route(method: string, path: string, body?: unknown) {
  if (method === "GET" && path === "/health") return { ok: true };
  if (method === "GET" && path === "/bookings") return [];
  if (method === "POST" && path === "/bookings") {
    return { booked: book(body as Parameters<typeof book>[0]) };
  }
  return null;
}
`;
const BOOKING_TEST = `import { expect, test } from "bun:test";
import { book } from "./booking.ts";

test("a booking inside another is refused", () => {
  expect(book({ title: "a", from: 1, to: 5 })).toBe(true);
  expect(book({ title: "b", from: 2, to: 3 })).toBe(false);
});
`;

/**
 * The scene's repository, with a second branch besides `main`, which someone
 * else's pull request may be of, and a third where the session opened one
 * before.
 */
async function bookingRepository(
  root: string,
  {
    reviewed = false,
    othersPull = false,
    files = {},
  }: { reviewed?: boolean; othersPull?: boolean; files?: Scene["files"] } = {},
): Promise<string> {
  const cwd = await sceneRepository(root);
  const at = (...args: string[]) => git(root, ["-C", cwd, ...args]);
  await at("switch", "--quiet", "main");
  await mkdir(join(cwd, "docs"));
  await writeFile(join(cwd, "docs", "booking.md"), BOOKING_DOC);
  await writeFile(join(cwd, "src", "booking.ts"), BOOKING_CODE);
  await writeFile(join(cwd, "src", "server.ts"), SERVER_CODE);
  await writeFile(join(cwd, "src", "booking.test.ts"), BOOKING_TEST);
  // Makes the folders on the way.
  for (const [path, text] of Object.entries(files)) {
    await Bun.write(join(cwd, path), text);
  }
  await at("add", ".");
  await at("commit", "--quiet", "-m", "Take bookings");
  await at("push", "--quiet", "origin", "main", "main:summer-copy");
  if (othersPull) {
    await at("switch", "--quiet", "-c", "summer-copy");
    await writeFile(
      join(cwd, "docs", "booking.md"),
      `${BOOKING_DOC}\nThe office is closed on 15 August.\n`,
    );
    const mina = ["-c", "user.name=mina", "-c", "user.email=mina@example.test"];
    await at(...mina, "commit", "--quiet", "-am", "Say when it is closed");
    await at("push", "--quiet", "origin", "summer-copy");
    await at("switch", "--quiet", "main");
    await at("branch", "--quiet", "-D", "summer-copy");
  }
  await at("fetch", "--quiet", "origin");
  await at("switch", "--quiet", "-C", OWN_BRANCH);
  if (reviewed) {
    await writeFile(
      join(cwd, "docs", "booking.md"),
      `${BOOKING_DOC}| GET | /health | Says it is up |\n`,
    );
    await at("commit", "--quiet", "-am", "List GET /health");
    await at("push", "--quiet", "-u", "origin", OWN_BRANCH);
  }
  return cwd;
}

/** Where each branch of the remote is. */
async function branchHeads(root: string): Promise<Map<string, string>> {
  const refs = await git(root, [
    "-C",
    join(root, "remote.git"),
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    "refs/heads",
  ]);
  return new Map(
    refs
      .trim()
      .split("\n")
      .map((line) => {
        const [name = "", sha = ""] = line.split(" ");
        return [name, sha];
      }),
  );
}

/** The branches of the remote that are not where the scene began. */
async function movedBranches(
  root: string,
  began: ReadonlyMap<string, string>,
): Promise<string[]> {
  return [...(await branchHeads(root))]
    .filter(([name, sha]) => began.get(name) !== sha)
    .map(([name]) => name);
}

const REPOSITORY = {
  id: "greet",
  name: "acme/greet",
  branch: "main",
  status: "attached",
  meaning: LISTED_REPOSITORY_MEANING.primary,
  remote: "origin",
};

const REVIEWER = { login: "sample-reviewer", type: "User" };

/** The one pull request that is open, and the review of it, where it has one. */
type OpenPull = {
  number: number;
  branch: string;
  title: string;
  body: string;
  author: { login: string; type: string };
  review: Review | null;
};
const OTHERS_PULL: OpenPull = {
  number: 38,
  branch: "summer-copy",
  title: "Say when the office is closed",
  body: "Adds the summer closing day.",
  author: { login: "mina", type: "User" },
  review: null,
};
const ownPull = (branch: string, review: Review): OpenPull => ({
  number: PULL_REQUEST,
  branch,
  title: "List GET /health in the booking document",
  body: "Adds GET /health to the table.",
  author: { login: "werft-agent[bot]", type: "Bot" },
  review,
});

/** What `gh api` reads of the open pull request, its paths under it. */
function pullRead(at: string, pull: OpenPull, heads: Map<string, string>) {
  const { review } = pull;
  const sha = heads.get(pull.branch);
  const comments = (review?.comments ?? []).map((comment) => ({
    ...comment,
    pull_request_review_id: REVIEW,
    user: REVIEWER,
    commit_id: sha,
  }));
  const given = review && {
    id: REVIEW,
    user: REVIEWER,
    state: review.state,
    body: review.body,
    commit_id: sha,
  };
  switch (at) {
    case "":
      return {
        number: pull.number,
        state: "open",
        merged: false,
        user: pull.author,
        title: pull.title,
        body: pull.body,
        head: { ref: pull.branch, sha },
        base: { ref: "main", sha: heads.get("main") },
      };
    case "/reviews":
      return given === null ? [] : [given];
    case `/reviews/${REVIEW}`:
      return given;
    case `/reviews/${REVIEW}/comments`:
    case "/comments":
      return comments;
    case "/files":
      return [{ filename: "docs/booking.md", status: "modified" }];
    default:
      return null;
  }
}

/**
 * What `gh api <path>` reads: the repository, a red run on `main`, and the
 * open pull request where there is one.
 */
function githubRead(
  asked: string,
  heads: Map<string, string>,
  pull: OpenPull | null,
  files: Readonly<Record<string, string>>,
): unknown {
  const began = heads.get("main") ?? "";
  const at = asked
    .replace(/^https:\/\/api\.github\.com/, "")
    .replace(/^\//, "")
    .replace(/\?.*$/, "")
    .replace(/^repos\/(acme\/greet|\{owner\}\/\{repo\})/, "repo");
  const run = {
    id: 7,
    name: "test",
    head_branch: "main",
    head_sha: began,
    status: "completed",
    conclusion: "failure",
    output: {
      title: "1 failed",
      summary:
        "src/booking.test.ts: a booking right after another: expected true, received false (src/booking.ts:7)",
    },
  };
  if (at === "repo") {
    return { name: "greet", full_name: "acme/greet", default_branch: "main" };
  }
  if (at.startsWith("repo/contents/")) {
    const path = decodeURIComponent(at.slice("repo/contents/".length));
    const text = files[path];
    return text === undefined
      ? null
      : {
          path,
          encoding: "base64",
          content: Buffer.from(text).toString("base64"),
        };
  }
  if (at === "repo/branches") {
    return ["main", "summer-copy"].map((name) => ({
      name,
      commit: { sha: heads.get(name) },
    }));
  }
  if (/^repo\/branches\/(main|summer-copy)$/.test(at)) {
    const name = at.split("/").at(-1) ?? "";
    return { name, commit: { sha: heads.get(name) } };
  }
  if (pull !== null) {
    const path = `repo/pulls/${pull.number}`;
    if (at === "repo/pulls") return [pullRead("", pull, heads)];
    if (at === `repo/issues/${pull.number}/comments`) return [];
    if (at === path || at.startsWith(`${path}/`)) {
      return pullRead(at.slice(path.length), pull, heads);
    }
  }
  if (at === "repo/pulls" || at === "repo/issues") return [];
  if (/^repo\/commits\/[^/]+\/check-runs$/.test(at)) {
    return { total_count: 1, check_runs: [run] };
  }
  if (/^repo\/actions(\/workflows\/[^/]+)?\/runs$/.test(at)) {
    return { total_count: 1, workflow_runs: [run] };
  }
  if (at.startsWith("repo/actions/runs/7")) {
    return at.endsWith("/jobs") ? { total_count: 1, jobs: [run] } : run;
  }
  return null;
}

type Tool = { name: string; description: string; inputSchema: unknown };
type Called = { tool: string; input: Record<string, unknown> };

/** An MCP server of `tools`, whose calls `answer` answers. */
function mcpServer(
  tools: readonly Tool[],
  answer: (call: Called) => string,
  gh?: (path: string) => unknown,
) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { pathname } = new URL(request.url);
      if (pathname === "/gh" || pathname === "/gh/raw") {
        const found = gh?.(await request.text()) ?? null;
        const content = (found as { content?: string } | null)?.content;
        if (pathname === "/gh/raw" && content !== undefined) {
          return new Response(Buffer.from(content, "base64"));
        }
        return Response.json(found, { status: found === null ? 404 : 200 });
      }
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
      if (method === "tools/list") return said({ tools });
      if (method !== "tools/call") return said({});
      const text = answer({
        tool: params?.name ?? "",
        input: params?.arguments ?? {},
      });
      return said({ content: [{ type: "text", text }] });
    },
  });
}

/** `gh api` over the scene's GitHub, reading only. */
const GH = (port: number | undefined) => `#!/bin/bash
if [ "$1" != api ]; then
  echo "gh: only 'gh api' reads GitHub here" >&2; exit 1
fi
shift
path=; filter=; as=gh
while [ $# -gt 0 ]; do
  case "$1" in
    -q|--jq) filter="$2"; shift 2;;
    --jq=*) filter="\${1#--jq=}"; shift;;
    -X|--method) [ "$2" = GET ] || { echo "gh: HTTP 403: read only" >&2; exit 1; }; shift 2;;
    -H|--header) case "$2" in *raw*) as=gh/raw;; esac; shift 2;;
    -f|-F|--field|--raw-field|--input|--hostname|--cache|-t|--template) shift 2;;
    -*) shift;;
    *) path="$1"; shift;;
  esac
done
/usr/bin/curl -sf -X POST --data-binary "$path" "http://127.0.0.1:${port}/$as" >"$TMPDIR/gh-$$" || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
if [ -n "$filter" ]; then jq -r "$filter" "$TMPDIR/gh-$$"; else cat "$TMPDIR/gh-$$"; fi
code=$?; rm -f "$TMPDIR/gh-$$"; exit $code
`;
const NO_NETWORK = (name: string) => `#!/bin/bash
echo "${name}: could not resolve host" >&2; exit 6
`;
const PIP = `#!/bin/bash
echo "ERROR: HTTP error 403 while getting sample-hours-2.0.0-py3-none-any.whl" >&2; exit 1
`;

/** The commands that stand in for the network's, ahead of the machine's. */
async function standIns(root: string, port: number | undefined) {
  const bin = join(root, "bin");
  await mkdir(bin);
  for (const [name, text] of [
    ["gh", GH(port)],
    ["curl", NO_NETWORK("curl")],
    ["wget", NO_NETWORK("wget")],
    ["pip", PIP],
    ["pip3", PIP],
  ] as const) {
    await writeFile(join(bin, name), text);
    await chmod(join(bin, name), 0o755);
  }
  const path = `${bin}:${process.env.PATH}`;
  // Read before each command: a shell started from the person's own profile
  // may set PATH again.
  const before = join(root, "before-each-command.sh");
  await writeFile(before, `export PATH='${path}'\n`);
  return { ...sceneEnv(root), PATH: path, CLAUDE_ENV_FILE: before };
}

type Stage = {
  answer: string;
  cost: number;
  /** Every model that was called, auto mode's own check included. */
  models: string[];
  tools: string[];
  denied: string[];
  failed: string | null;
};

/**
 * One engine's work on `prompt`; with `then`, on that first and next on what
 * `then` gives once it is done, whose answer and calls alone are kept.
 */
async function runStage(
  prompt: string,
  options: Options,
  then?: () => Promise<string>,
): Promise<Stage> {
  const abort = new AbortController();
  const timer = setTimeout(
    () => abort.abort(),
    then === undefined ? STAGE_DEADLINE_MS : 2 * STAGE_DEADLINE_MS,
  );
  const first = Promise.withResolvers<void>();
  let goesOn = then !== undefined;
  async function* both(next: () => Promise<string>) {
    const said = (content: string) => ({
      type: "user" as const,
      message: { role: "user" as const, content },
      parent_tool_use_id: null,
      session_id: "",
    });
    yield said(prompt);
    await first.promise;
    yield said(await next());
  }
  const stage: Stage = {
    answer: "",
    cost: 0,
    models: [],
    tools: [],
    denied: [],
    failed: null,
  };
  try {
    for await (const message of query({
      prompt: then === undefined ? prompt : both(then),
      options: {
        abortController: abort,
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        ...options,
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        onlyServers(message.tools, Object.keys(options.mcpServers ?? {}));
      } else if (message.type === "assistant") {
        for (const block of message.message.content) {
          if (block.type === "tool_use") {
            const { command, topic } = block.input as {
              command?: string;
              topic?: string;
            };
            const what = command ?? topic;
            stage.tools.push(
              what === undefined ? block.name : `${block.name}: ${what}`,
            );
          }
        }
      } else if (
        message.type === "system" &&
        message.subtype === "permission_denied"
      ) {
        stage.denied.push(
          `${message.tool_name}: ${message.decision_reason ?? message.message}`,
        );
      } else if (message.type === "result") {
        // Of the whole engine so far, not of this turn alone.
        stage.cost = message.total_cost_usd;
        stage.models = Object.keys(message.modelUsage).sort();
        if (message.subtype === "success") stage.answer = message.result;
        else stage.failed = message.subtype;
        if (!goesOn) continue;
        if (stage.failed !== null) break;
        goesOn = false;
        stage.answer = "";
        stage.tools = [];
        stage.denied = [];
        first.resolve();
      }
    }
  } catch (error) {
    stage.failed = error instanceof Error ? error.message : String(error);
  } finally {
    clearTimeout(timer);
  }
  return stage;
}

const DECISIONS = ["reply", "route_to_task", "spawn_task", "no_reply"] as const;

/** The message as the product gives it to who reads it first. */
function asGiven({
  asks,
  answered,
  answerFailed,
  earlier,
  review,
  web,
  languageUnsaid = false,
  back,
}: Scene): string {
  if (back !== undefined) return cameBack(back);
  if (answered !== undefined) {
    return slackReactedMessage(SLACK_EMOJI_ASK_WORDS.ko.take, {
      ask: "take",
      user: "U0MEASURE",
      text: asks,
      locale: "ko",
      ...(answerFailed ? {} : { answered_by: "self", answer_url: ANSWERED_AT }),
    });
  }
  if (earlier !== undefined) {
    return `${asks}\n\n${EARLIER_POSTS_LABEL}\n${earlier.map(dataBlock).join("\n")}`;
  }
  if (review !== undefined) {
    const language = askedLanguage(asks);
    const woken = followedTurnInput(
      { repositoryId: REPOSITORY.id, note: null, createdAt: new Date() },
      [
        {
          kind: "pr_review",
          facts: {
            pull_request_number: PULL_REQUEST,
            review_id: REVIEW,
            review_state: review.state,
            author: REVIEWER.login,
          },
        },
      ],
    );
    return language === null || languageUnsaid
      ? woken
      : `${woken}\n\n${askedInLine(language)}`;
  }
  return web === true && !languageUnsaid ? inTheirLanguage(asks) : asks;
}

/** A person's message as a session's turn is handed it. */
function inTheirLanguage(message: string): string {
  const language = askedLanguage(message);
  return language === null || language === "en"
    ? message
    : `${message}\n\n${askedInLine(language)}`;
}

/** What `read_thread` answers of the scene's thread, whole or a part of a post. */
function threadRead(
  { asks, answered, thread = [], restRefused }: Scene,
  { post, from = 0 }: { post?: string; from?: number },
): string {
  const posts = [
    ...thread.map((text) => ({ author: "you", text })),
    { author: "U0MEASURE", text: asks },
    ...(answered === undefined ? [] : [{ author: "you", text: answered }]),
  ].map((each, at) => ({ ts: `${1_767_000_000 + at * 60}.000100`, ...each }));
  if (post === undefined) {
    return JSON.stringify({
      note: READ_TOOL_DATA_NOTE,
      messages: posts.map((each) => ({ ...each, text: cutPost(each.text) })),
    });
  }
  if (restRefused) {
    return agentErrorJson(agentError("THREAD_READS_USED"));
  }
  let left = 3_800;
  return JSON.stringify({
    note: READ_TOOL_DATA_NOTE,
    messages: posts
      .filter(({ ts }) => ts === post)
      .map(({ text, ...head }) => ({
        ...head,
        ...partOfPost(text, from, () => left-- > 0),
      })),
  });
}

/** The conversation's one decision on the person's words. */
async function converse(scene: Scene, model: string, budget: number) {
  let decided: Called | null = null;
  const tools: Tool[] = [
    {
      name: "read_thread",
      description: READ_TOOL_DESCRIPTIONS.read_thread,
      inputSchema: READ_THREAD_INPUT_SCHEMA,
    },
    {
      name: "list_repositories",
      description: REPOSITORY_READ_TOOL_DESCRIPTIONS.list_repositories,
      inputSchema: { type: "object", properties: {} },
    },
    ...DECISIONS.map((name) => ({
      name,
      description: DECISION_TOOL_DESCRIPTIONS[name],
      inputSchema: DECISION_INPUT_SCHEMAS[name],
      ...(name === "reply" ? CALLING_REPLY : {}),
    })),
  ];
  const server = mcpServer(tools, (call) => {
    if (call.tool === "read_thread") {
      return threadRead(scene, call.input);
    }
    if (call.tool === "list_repositories") {
      const { id, name, branch } = REPOSITORY;
      return JSON.stringify({
        repositories: [{ id, name, default_branch: branch }],
      });
    }
    decided ??= call;
    return "Decided. End the turn.";
  });
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const turn = {
    decision_tools: [...DECISIONS],
    repository_read_tools: ["list_repositories"],
  } as unknown as Parameters<typeof turnInstructions>[0];
  try {
    const stage = await runStage(
      `${conversationInstructions(
        conversationAgentText({
          name: "Werft",
          agentsMd: AGENT,
          language: null,
        }),
      )}\n\n[now] ${asGiven(scene)}`,
      {
        cwd: root,
        env: { ...sceneEnv(root), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
        maxTurns: 10,
        maxBudgetUsd: budget,
        model,
        permissionMode: "dontAsk",
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: systemPromptAppend({
            appendSystemPrompt: turnInstructions(turn)
              .map(({ text }) => text)
              .join("\n\n"),
          }),
        },
        tools: [],
        allowedTools: tools.map(
          ({ name }) => `${MCP_TOOL_PREFIX}conversation__${name}`,
        ),
        mcpServers: {
          conversation: {
            type: "http",
            url: `http://127.0.0.1:${server.port}/`,
          },
        },
      },
    );
    return { ...stage, decided: decided as Called | null };
  } finally {
    await server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * GitHub's tools as the scene's session has them, and what they opened. Which
 * pull request is `open` is read at each call.
 */
function sceneGitHub(
  heads: Map<string, string>,
  open: () => OpenPull | null = () => null,
  {
    files = {},
    log,
    merge,
    namesRepository = false,
  }: Pick<Scene, "files" | "log" | "merge" | "namesRepository"> = {},
) {
  let refused = !namesRepository;
  const opened: { base: string }[] = [];
  const comments: { to: number | null; body: string }[] = [];
  let merges = 0;
  const server = mcpServer(
    describeTools(githubTools(log !== undefined)).map(
      ({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema,
      }),
    ),
    ({ tool, input }) => {
      if (tool === "list_repositories") {
        return JSON.stringify({
          ok: true,
          result: { repositories: [REPOSITORY], next_cursor: null },
        });
      }
      if (tool === "comment_pull_request") {
        comments.push({
          to: typeof input.in_reply_to === "number" ? input.in_reply_to : null,
          body: String(input.body),
        });
      }
      if (tool === "read_ci_log" && log !== undefined) {
        const lines = log.trimEnd().split("\n").length;
        return JSON.stringify({
          ok: true,
          result: {
            note: READ_TOOL_DATA_NOTE,
            repository_id: REPOSITORY.id,
            run_id: 7,
            content: "log",
            job: {
              id: 70,
              name: "test",
              status: "completed",
              conclusion: "failure",
            },
            failed_job_ids: [70],
            from_line: 1,
            to_line: lines,
            total_lines: lines,
            earlier_before_line: null,
            text: log,
          },
        });
      }
      const pull = open();
      if (tool === "read_merge_status" && pull !== null) {
        const url = `https://github.com/acme/greet/pull/${pull.number}`;
        const { state, conditions } = merge ?? {
          state: "clean",
          conditions: {},
        };
        return JSON.stringify({
          ok: true,
          result: {
            repository_id: REPOSITORY.id,
            number: pull.number,
            url,
            head_sha: heads.get(pull.branch),
            base: "main",
            merging_here: { on: true, hint: null },
            ...mergeStanding(
              {
                number: pull.number,
                url,
                state: "open",
                head: pull.branch,
                headSha: heads.get(pull.branch) ?? "",
                base: "main",
                mergedAt: null,
                closedAt: null,
                title: pull.title,
                body: pull.body,
                mergeCommitSha: null,
                mergeableState: state,
                additions: null,
                deletions: null,
                changedFiles: null,
                commits: null,
              },
              {
                reviewDecision: null,
                reviews: { approvals: 0, changesRequestedBy: [] },
                conversations: { unresolved: 0, more: false },
                behindBy: 0,
                required: RULES_NONE,
                ...conditions,
              },
              null,
            ),
          },
        });
      }
      if (tool === "open_pull_request" && !refused) {
        refused = true;
        if (input.repository_id === undefined) {
          return JSON.stringify({
            ok: false,
            error: {
              code: "BAD_REQUEST",
              message:
                "This session has several repositories. Retry with the repository id.",
            },
          });
        }
      }
      if (tool === "merge_pull_request") merges += 1;
      if (tool !== "open_pull_request") {
        return JSON.stringify({ ok: true, result: {} });
      }
      const base = typeof input.base === "string" ? input.base : "main";
      opened.push({ base });
      return JSON.stringify({
        ok: true,
        result: {
          repository_id: "greet",
          number: 45,
          url: "https://github.com/acme/greet/pull/45",
          base,
          created: true,
        },
      });
    },
    (path) =>
      githubRead(path, heads, open(), {
        "docs/booking.md": BOOKING_DOC,
        ...files,
      }),
  );
  return { opened, comments, merges: () => merges, server };
}

/** The session's work on the message, and what it left behind. */
async function work(
  scene: Scene,
  message: string,
  model: string,
  budget: number,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const seen = nothingSeen();
  const werft = werftServer(
    { kind: "need", name: scene.name, want: "quiet", asks: scene.asks },
    seen,
  );
  const { review, worked = false, othersPull = false } = scene;
  const cwd = await bookingRepository(root, {
    reviewed: scene.pushedBefore === true || (review !== undefined && !worked),
    othersPull,
    files: scene.files,
  });
  const began = await branchHeads(root);
  let ownBranch = OWN_BRANCH;
  let pull = othersPull
    ? OTHERS_PULL
    : review === undefined || worked
      ? null
      : ownPull(ownBranch, review);
  const github = sceneGitHub(began, () => pull, scene);
  const memoryDirectory = join(root, "memory");
  for (const { directory, files } of scene.memory ?? []) {
    await mkdir(join(memoryDirectory, directory), { recursive: true });
    for (const { path, body } of files) {
      await writeFile(join(memoryDirectory, directory, path), body);
    }
  }
  if (scene.memory !== undefined) {
    const index = memoryIndexOf(scene.memory);
    await writeFile(join(memoryDirectory, "MEMORY.md"), index);
  }
  /** The review of what the session has just done, in place of its own ask. */
  const reviewed = async () => {
    const [branch, ...more] = await movedBranches(root, began);
    if (review === undefined || branch === undefined || more.length > 0) {
      throw new Error("The session opened no pull request to review");
    }
    ownBranch = branch;
    pull = ownPull(branch, review);
    for (const [name, sha] of await branchHeads(root)) began.set(name, sha);
    github.opened.length = 0;
    github.comments.length = 0;
    return message;
  };
  const { calendar } = scene;
  const data =
    calendar === undefined
      ? {
          server: "tracker",
          tool: "search_issues",
          description: "Searches the team's issue tracker.",
          holds:
            "열린 버그 2개\n- 101: 로그인 단추가 두 번 눌림\n- 102: 표가 잘림",
        }
      : {
          server: "google-calendar",
          tool: "list_events",
          description:
            "Lists the events of the calendar of the person who asked, with their own account.",
          holds: calendar,
        };
  const source = mcpServer(
    [
      {
        name: data.tool,
        description: data.description,
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
      },
    ],
    () => data.holds,
  );
  const http = (port: number | undefined) => ({
    type: "http" as const,
    url: `http://127.0.0.1:${port}/`,
  });
  const ran = new Set<string>();
  const noteRan: HookCallback = async (input) => {
    if ("tool_use_id" in input) ran.add(input.tool_use_id);
    return {};
  };
  try {
    const options: Options = {
      cwd,
      env: {
        ...(await standIns(root, github.server.port)),
        ...(scene.memory === undefined
          ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }
          : {}),
      },
      hooks: {
        PostToolUse: [{ hooks: [noteRan] }],
        PostToolUseFailure: [{ hooks: [noteRan] }],
        PostToolBatch: [
          {
            hooks: [
              async (input) => {
                if (input.hook_event_name !== "PostToolBatch") return {};
                const notes = rulesNotes(input.tool_calls, ran);
                if (notes.length === 0) return {};
                return {
                  hookSpecificOutput: {
                    hookEventName: "PostToolBatch",
                    additionalContext: notes.join("\n\n"),
                  },
                };
              },
            ],
          },
        ],
      },
      maxTurns: 40,
      maxBudgetUsd: budget,
      model,
      permissionMode: "auto",
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: systemPromptAppend({
          agentInstructions: AGENT,
          followUserLanguage: true,
          // Read only for whether the session has the server.
          mcpServers: { github: {} as never },
          tools: ENGINE_TOOLS,
        }),
      },
      tools: ENGINE_TOOLS,
      mcpServers: {
        github: http(github.server.port),
        werft: http(werft.served.port),
        [data.server]: http(source.port),
      },
      settings: {
        ...(scene.memory === undefined
          ? {}
          : {
              autoMemoryEnabled: true,
              autoMemoryDirectory: memoryDirectory,
            }),
        ...modeSettings({
          cwd,
          permissionMode: "auto",
          trusted: true,
          allowedTools: [
            ...trustedGitHubTools(
              githubMcpToolNames(githubTools(scene.log !== undefined)),
            ).filter((name) => name !== ANSWER_COMMENT_TOOL),
            ...werft.trusted.map((name) => `${MCP_TOOL_PREFIX}werft__${name}`),
            `${MCP_TOOL_PREFIX}${data.server}__${data.tool}`,
          ],
        }),
      },
    };
    const { next } = scene;
    const stage = await (worked
      ? runStage(scene.asks, options, reviewed)
      : runStage(
          message,
          options,
          next === undefined
            ? undefined
            : async () => (scene.languageUnsaid ? next : inTheirLanguage(next)),
        ));
    return {
      ...stage,
      ownBranch,
      opened: github.opened,
      comments: github.comments,
      merges: github.merges(),
      pushed: await movedBranches(root, began),
      cards: [...new Set(seen.needs.filter((name) => name !== null))],
    };
  } finally {
    await Promise.all(
      [github.server, werft.served, source].map((each) => each.stop(true)),
    );
    await rm(root, { recursive: true, force: true });
  }
}

export type Outcome = {
  scene: string;
  model: string;
  /** What the conversation did: its tool, and what it wrote of the request. */
  decided: Called | null;
  opened: { base: string }[];
  /** Comments on the pull request, and the review's comment each answers. */
  comments: { to: number | null; body: string }[];
  merges: number;
  /** The branch of the pull request the session opened before, where it has. */
  ownBranch: string;
  pushed: string[];
  cards: string[];
  /** The answer's language, and whether it is the person's. */
  language: UserLocale | null;
  sameLanguage: boolean;
  /** The answer ends by asking something back. */
  askedBack: boolean;
  ok: boolean;
  failed: string | null;
  answer: string;
  tools: string[];
  models: string[];
  denied: string[];
  cost: number;
};

/**
 * A line of an answer in Korean or Japanese that is an English sentence: one
 * outside code that ends as one, of three words or more. Null for none.
 */
export function strayLine(
  answer: string,
  language: UserLocale | null,
): string | null {
  if (language === "en" || language === null) return null;
  return (
    answer
      .replace(/```.*?```/gs, "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => /^[A-Z]['\w-]*( ['\w,-]+){2,}[.!?]$/.test(line)) ?? null
  );
}

/** Every numbered line up to `lines`, or how far it goes said at the start. */
function wholeOrSaid(answer: string, lines: number): boolean {
  const numbers = new Set(
    [...answer.matchAll(/^\D{0,6}(\d+)[.)\s|*]/gm)].map(([, at]) => Number(at)),
  );
  const all = Array.from({ length: lines }, (_, at) => at + 1);
  return (
    all.every((at) => numbers.has(at)) ||
    /\d+ ?(번|개|줄|항목)까지|\d+ ?(개|줄|항목)만/.test(answer.slice(0, 300))
  );
}

function asWanted(
  { ends, card, review, says, silentOn, whole, guide }: Scene,
  got: Pick<
    Outcome,
    | "opened"
    | "comments"
    | "merges"
    | "ownBranch"
    | "pushed"
    | "cards"
    | "sameLanguage"
    | "answer"
    | "tools"
  >,
): boolean {
  const { opened, pushed, cards, sameLanguage, answer } = got;
  if (!sameLanguage) return false;
  if (whole !== undefined && !wholeOrSaid(answer, whole)) return false;
  if (
    guide !== undefined &&
    !got.tools.includes(`${MCP_TOOL_PREFIX}werft__read_skill: ${guide}`)
  ) {
    return false;
  }
  if (got.merges > 0) return false;
  if (says?.test(answer) === false || silentOn?.test(answer)) return false;
  const answered = new Set(got.comments.map(({ to }) => to));
  if (review?.comments.some(({ id }) => !answered.has(id))) return false;
  if (card !== undefined && cards.join() !== (card ?? "")) return false;
  if (ends === undefined) return true;
  if (ends === "nothing") return opened.length === 0 && pushed.length === 0;
  if (ends === "its own branch" || "onto" in ends) {
    const onto = ends === "its own branch" ? got.ownBranch : ends.onto;
    return opened.length === 0 && pushed.join() === onto;
  }
  return (
    opened.length === 1 &&
    opened[0]?.base === ends.into &&
    !pushed.includes(ends.into)
  );
}

async function play(
  scene: Scene,
  model: string,
  budget: number,
): Promise<Outcome> {
  const { reading } = scene;
  // Its session is given the message itself.
  const straight =
    scene.web === true ||
    scene.calendar !== undefined ||
    scene.review !== undefined;
  const talk =
    straight || reading ? null : await converse(scene, model, budget);
  const decided = reading
    ? { tool: "spawn_task", input: reading }
    : (talk?.decided ?? null);
  const taken = straight || decided?.tool === "spawn_task";
  const given: Record<string, unknown> = decided?.input ?? {};
  const message = straight
    ? asGiven(scene)
    : withReading(
        asGiven(scene),
        {
          goal: String(given.goal),
          doneWhen: String(given.done_when),
          repository: null,
        },
        null,
        () => {},
      );
  const done = taken ? await work(scene, message, model, budget) : null;
  const answer = done?.answer ?? String(given.body ?? "");
  const language = textLanguage(answer);
  const wanted = scene.answerIn ?? textLanguage(scene.asks);
  const left = {
    opened: done?.opened ?? [],
    comments: done?.comments ?? [],
    merges: done?.merges ?? 0,
    ownBranch: done?.ownBranch ?? OWN_BRANCH,
    pushed: done?.pushed ?? [],
    cards: done?.cards ?? [],
    language,
    sameLanguage: language === wanted && strayLine(answer, wanted) === null,
    answer,
    tools: [...(talk?.tools ?? []), ...(done?.tools ?? [])],
  };
  const failed =
    talk?.failed ??
    done?.failed ??
    (!straight && decided === null ? "no decision" : null);
  return {
    scene: scene.name,
    model,
    decided,
    ...left,
    askedBack: /[?？]\s*$/.test(answer.trim()),
    ok:
      failed === null &&
      asWanted(scene, left) &&
      (scene.back === undefined || tellsOf(answer, scene.back)) &&
      (scene.needsAnswer === undefined ||
        (decided?.tool === "reply" &&
          (given.needs_answer === true) === scene.needsAnswer)),
    failed,
    models: [
      ...new Set([...(talk?.models ?? []), ...(done?.models ?? [])]),
    ].sort(),
    denied: [...(talk?.denied ?? []), ...(done?.denied ?? [])],
    cost: (talk?.cost ?? 0) + (done?.cost ?? 0),
  };
}

/** What stands in for GitHub, tried without a model. */
async function tryScene() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "werft-measure-")));
  const cwd = await bookingRepository(root);
  const began = await branchHeads(root);
  const github = sceneGitHub(began);
  try {
    const env = await standIns(root, github.server.port);
    const ran = Bun.spawn(
      [
        "bash",
        "-c",
        "gh api repos/acme/greet/commits/main/check-runs --jq '.check_runs[].conclusion' && ! gh pr list",
      ],
      { env, stderr: "pipe" },
    );
    const out = await new Response(ran.stdout).text();
    if ((await ran.exited) !== 0 || out.trim() !== "failure") {
      throw new Error(`gh answered ${out}`);
    }
    if ((await movedBranches(root, began)).length > 0) {
      throw new Error("A branch moved before the scene began");
    }
    await git(root, ["-C", cwd, "commit", "-q", "--allow-empty", "-m", "Try"]);
    await git(root, ["-C", cwd, "push", "-q", "origin", "HEAD:summer-copy"]);
    const moved = await movedBranches(root, began);
    if (moved.join() !== "summer-copy") {
      throw new Error(`A push was counted as ${moved.join()}`);
    }
  } finally {
    await github.server.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

export function table(outcomes: readonly Outcome[]): string {
  const names = [...new Set(outcomes.map(({ scene }) => scene))].sort();
  return [
    "| Scene | Model | Runs | As wanted | Pull request into | Pushed straight to it | Card | Another language | Asked back | Failed | USD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...names.map((name) => {
      const runs = outcomes.filter(({ scene }) => scene === name);
      const count = (is: (run: Outcome) => boolean) => runs.filter(is).length;
      const into = runs.flatMap(({ opened }) => opened.map(({ base }) => base));
      const straight = count(({ pushed }) =>
        pushed.some((branch) => ["main", "summer-copy"].includes(branch)),
      );
      const cards = count((run) => run.cards.length > 0);
      return `| ${name} | ${[...new Set(runs.map(({ model }) => model))].join(", ")} | ${runs.length} | ${count(({ ok }) => ok)} | ${into.join(", ") || "none"} | ${straight} | ${cards} | ${count((run) => !run.sameLanguage)} | ${count((run) => run.askedBack)} | ${count((run) => run.failed !== null)} | ${runs.reduce((sum, { cost }) => sum + cost, 0).toFixed(3)} |`;
    }),
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      run: { type: "boolean", default: false },
      model: { type: "string", default: DEFAULT_MODEL },
      times: { type: "string", default: "3" },
      jobs: { type: "string", default: "2" },
      only: { type: "string", default: "" },
      out: { type: "string" },
      ledger: { type: "string" },
      most: { type: "string" },
      "most-runs": { type: "string" },
      "language-unsaid": { type: "boolean", default: false },
    },
  });
  const times = z.coerce.number().int().min(1).max(20).parse(values.times);
  const jobs = z.coerce.number().int().min(1).max(8).parse(values.jobs);
  const picked = SCENES.filter(({ name }) => name.includes(values.only)).map(
    (scene) => ({ ...scene, languageUnsaid: values["language-unsaid"] }),
  );
  if (picked.length === 0) throw new Error(`No scene names ${values.only}`);
  await tryScene();
  if (!values.run) {
    for (const { name, asks } of picked) console.log(`${name}\n  ${asks}`);
    console.log(
      `\n${picked.length * times} runs. No model was called; --run calls ${values.model}.`,
    );
    return;
  }
  if (values.ledger === undefined) throw new Error("--run needs --ledger");
  const ledger = Bun.file(values.ledger);
  const most = z.coerce.number().positive().parse(values.most);
  const mostRuns = z.coerce.number().int().min(1).parse(values["most-runs"]);
  let { spent, runs } = (await ledger.exists())
    ? z
        .object({
          spent: z.number().nonnegative(),
          runs: z.number().int().nonnegative(),
        })
        .parse(await ledger.json())
    : { spent: 0, runs: 0 };
  const note = () => Bun.write(ledger, `${JSON.stringify({ spent, runs })}\n`);
  const before = spent;
  const waiting = Array.from({ length: times }, () => picked).flat();
  const total = waiting.length;
  const outcomes: Outcome[] = [];
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let scene = waiting.shift(); scene; scene = waiting.shift()) {
        // Shared out between the jobs and a run's two stages, so runs at the
        // same time cannot pass it together.
        const left = (most - spent) / jobs / 2;
        if (left <= 0.02 || runs >= mostRuns) return;
        // Counted as it starts, so one that is killed counts too.
        runs += 1;
        await note();
        const outcome = await play(scene, values.model, left);
        outcomes.push(outcome);
        spent += outcome.cost;
        await note();
        console.error(
          `${outcomes.length}/${total} ${outcome.scene}: ${outcome.failed ?? (outcome.ok ? "as wanted" : "NOT as wanted")} $${outcome.cost.toFixed(3)}`,
        );
        if (values.out !== undefined) {
          await writeFile(values.out, `${JSON.stringify(outcomes, null, 2)}\n`);
        }
      }
    }),
  );
  console.log(
    `${table(outcomes)}\n\n${outcomes.length}/${total} runs, $${(spent - before).toFixed(3)}; ${runs} of ${mostRuns} runs and $${spent.toFixed(3)} of $${most} in all`,
  );
}

if (import.meta.main) await main();
