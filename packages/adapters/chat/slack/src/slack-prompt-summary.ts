import {
  presentPendingRequest,
  type ToolDetailName,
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
    useTool: "Use the {tool} tool",
    useMcpTool: "Use the {tool} tool of {server}",
  },
};

const SLACK_DETAIL_LABELS: Readonly<
  Record<UserLocale, Record<ToolDetailName, string>>
> = {
  ko: {
    change: "바뀌는 것",
    reason: "이유",
    title: "제목",
    openedBy: "연 사람",
  },
  ja: {
    change: "変わるもの",
    reason: "理由",
    title: "タイトル",
    openedBy: "作成者",
  },
  en: {
    change: "Change",
    reason: "Why",
    title: "Title",
    openedBy: "Opened by",
  },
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
  /** The other named values with their labels, in the view model's order. */
  details?: { label: string; value: string }[];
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

/**
 * The card's sections for a request: `line`, then one row per named value.
 * A row that repeats the target says it, so the line keeps the verb alone.
 */
export function summaryRows(
  summary: ToolSummary,
  line: string,
  text: (value: string) => unknown,
): unknown[] {
  const repeated = summary.details?.some((d) => d.value === summary.target);
  const rows = [
    ...(summary.folder === undefined ? [] : [summary.folder]),
    ...(summary.details ?? []),
  ].map(namedValue);
  return [
    repeated ? summary.verb : line,
    ...(rows.length > 0 ? [rows.join("\n")] : []),
  ].map((value) => ({ type: "section", text: text(value) }));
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
  const details = (presented.details ?? []).map(({ name, value }) => ({
    label: SLACK_DETAIL_LABELS[locale][name],
    value,
  }));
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
    ...(details.length === 0 ? {} : { details }),
  };
}
