import {
  type ConnectedToolCall,
  presentPendingRequest,
  type ToolVerb,
  type UserLocale,
  WORKSPACE_ROOT,
} from "@werft-ai/contracts";
import type { ToolSummaryContext } from "@werft-ai/platform";

// Product copy: plain words, no internal module names. One entry per ToolVerb;
// `useTool` takes `{tool}`, `useMcpTool` takes `{server}` and `{tool}`.
export const SLACK_SUMMARY_MESSAGES: Readonly<
  Record<UserLocale, Record<ToolVerb, string>>
> = {
  ko: {
    runCommand: "명령 실행",
    editFile: "파일 수정",
    writeFile: "파일 쓰기",
    readFile: "파일 읽기",
    findFiles: "파일 찾기",
    searchContents: "내용 찾기",
    readWebPage: "웹 페이지 읽기",
    searchWeb: "웹 검색",
    openPullRequest: "PR 열기",
    updatePullRequest: "PR 고치기",
    commentPullRequest: "PR에 댓글",
    closePullRequest: "PR 닫기",
    reopenPullRequest: "PR 다시 열기",
    mergePullRequest: "PR 병합",
    attachRepository: "저장소 붙이기",
    postToThread: "스레드에 올리기",
    handOffWork: "다른 에이전트에게 맡기기",
    answerAgent: "에이전트의 질문에 답하기",
    writeToSession: "세션에 글 보내기",
    askNewSession: "새 세션 부탁하기",
    useTool: "{tool} 도구 사용",
    useMcpTool: "{server}의 {tool} 도구 사용",
  },
  ja: {
    runCommand: "コマンド実行",
    editFile: "ファイル編集",
    writeFile: "ファイル作成",
    readFile: "ファイル読み取り",
    findFiles: "ファイル検索",
    searchContents: "内容検索",
    readWebPage: "Webページ読み取り",
    searchWeb: "Web検索",
    openPullRequest: "PR作成",
    updatePullRequest: "PR更新",
    commentPullRequest: "PRにコメント",
    closePullRequest: "PRをクローズ",
    reopenPullRequest: "PRを再オープン",
    mergePullRequest: "PRをマージ",
    attachRepository: "リポジトリ追加",
    postToThread: "スレッドに投稿",
    handOffWork: "別のエージェントへの依頼",
    answerAgent: "エージェントの質問への回答",
    writeToSession: "セッションへのメッセージ送信",
    askNewSession: "新しいセッションの依頼",
    useTool: "{tool}ツールの使用",
    useMcpTool: "{server}の{tool}ツールの使用",
  },
  en: {
    runCommand: "Run a command",
    editFile: "Edit a file",
    writeFile: "Write a file",
    readFile: "Read a file",
    findFiles: "Find files",
    searchContents: "Search contents",
    readWebPage: "Read a web page",
    searchWeb: "Search the web",
    openPullRequest: "Open a PR",
    updatePullRequest: "Update a PR",
    commentPullRequest: "Comment on a PR",
    closePullRequest: "Close a PR",
    reopenPullRequest: "Reopen a PR",
    mergePullRequest: "Merge a PR",
    attachRepository: "Attach a repository",
    postToThread: "Post to thread",
    handOffWork: "Hand work to another agent",
    answerAgent: "Answer an agent's question",
    writeToSession: "Send a message to a session",
    askNewSession: "Ask for a new session",
    useTool: "Use the {tool} tool",
    useMcpTool: "Use the {tool} tool of {server}",
  },
};

const SLACK_REASON_LABEL: Readonly<Record<UserLocale, string>> = {
  ko: "이유",
  ja: "理由",
  en: "Why",
};

const SLACK_FOLDER_COPY: Readonly<
  Record<UserLocale, { label: string; root: string; outside: string }>
> = {
  ko: {
    label: "작업 폴더",
    root: "작업 공간의 맨 위 폴더",
    outside: "작업 공간 밖",
  },
  ja: {
    label: "作業フォルダ",
    root: "作業スペースの一番上のフォルダ",
    outside: "作業スペースの外",
  },
  en: {
    label: "Folder",
    root: "Top folder of the workspace",
    outside: "Outside the workspace",
  },
};

/** What a card says of a connected tool, and whose connection it goes by. */
const SLACK_CONNECTED_COPY: Readonly<
  Record<
    UserLocale,
    {
      does: string;
      account: string;
      of: Record<ConnectedToolCall["account"]["owner"], string>;
    }
  >
> = {
  ko: {
    does: "하는 일",
    account: "계정",
    of: {
      workspace: "워크스페이스 연결",
      agent: "에이전트 연결",
      user: "개인 연결",
    },
  },
  en: {
    does: "What it does",
    account: "Account",
    of: {
      workspace: "Workspace connection",
      agent: "Agent connection",
      user: "Personal connection",
    },
  },
  ja: {
    does: "すること",
    account: "アカウント",
    of: {
      workspace: "ワークスペースの接続",
      agent: "エージェントの接続",
      user: "個人の接続",
    },
  },
};

const VERB_MAX = 100;

/**
 * `excerpt`: the first lines of what a file tool writes, so a person sees
 * the content without opening the raw input; null for other tools.
 */
export type ToolSummary = {
  verb: string;
  target: string | null;
  excerpt: string | null;
  /** The folder the call was made in, with its label, when it depends on it. */
  folder?: { label: string; value: string };
  /** Why the agent runs a command, in its own words. */
  reason?: { label: string; value: string };
  /** What a connected tool does, and whom its server knows the call by. */
  connected?: { label: string; value: string }[];
};

const clip = (value: string, max: number) => {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};

export const namedValue = ({
  label,
  value,
}: {
  label: string;
  value: string;
}) => `${label} · ${value}`;

/** The card's sections for a request: `line`, then one row per named value. */
export function summaryRows(
  { folder, reason, connected = [] }: ToolSummary,
  line: string,
  text: (value: string) => unknown,
): unknown[] {
  const rows = [folder, reason, ...connected].flatMap((named) =>
    named === undefined ? [] : [namedValue(named)],
  );
  return [line, ...(rows.length > 0 ? [rows.join("\n")] : [])].map((value) => ({
    type: "section",
    text: text(value),
  }));
}

/**
 * Slack's wording of `presentPendingRequest`: the plain-words line a card
 * shows over a tool's raw input.
 */
export function summarizeToolRequest(
  tool: string,
  input: unknown,
  context: ToolSummaryContext,
  locale: UserLocale,
): ToolSummary {
  const presented = presentPendingRequest(tool, input, context);
  const name = presented.verb.key.slice("action.tool.".length) as ToolVerb;
  let verb = SLACK_SUMMARY_MESSAGES[locale][name];
  for (const [key, value] of Object.entries(presented.verb.params ?? {})) {
    // A replacer function: a tool name holding "$&" must stay literal.
    verb = verb.replace(`{${key}}`, () => value);
  }
  const { folder } = presented;
  const copy = SLACK_FOLDER_COPY[locale];
  // The other details are what decides a call, which the card lists itself.
  const reason = presented.details?.find(({ name }) => name === "reason");
  return {
    verb: clip(verb, VERB_MAX),
    target: presented.target,
    excerpt: presented.excerpt,
    ...(folder === undefined
      ? {}
      : {
          folder: {
            label: copy.label,
            value:
              folder === null
                ? copy.outside
                : folder === WORKSPACE_ROOT
                  ? copy.root
                  : folder,
          },
        }),
    ...(reason === undefined
      ? {}
      : { reason: { label: SLACK_REASON_LABEL[locale], value: reason.value } }),
    ...(context.connected === undefined
      ? {}
      : { connected: connectedRows(context.connected, locale) }),
  };
}

function connectedRows(
  { does, account: { owner, name } }: ConnectedToolCall,
  locale: UserLocale,
) {
  const copy = SLACK_CONNECTED_COPY[locale];
  const whose = copy.of[owner];
  return [
    ...(does === null ? [] : [{ label: copy.does, value: does }]),
    {
      label: copy.account,
      value: name === null ? whose : `${name} · ${whose}`,
    },
  ];
}
