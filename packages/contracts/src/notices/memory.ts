import type { MemoryFolderKind } from "../domain/memory.ts";
import {
  type NoticeAgent,
  type NoticeText,
  notice,
  say,
  typed,
} from "./definition.ts";

/** A memory file by where it is and which of its lines, never what is in them. */
export type NoticedMemoryFile = {
  agent: NoticeAgent;
  document: string;
  /** Null where the name or the description may be what was found. */
  name: string | null;
  folder: {
    /** Null for a file in no folder. */
    kind: MemoryFolderKind | null;
    /** The team's or the channel's. */
    name: string | null;
  };
  lines: number[];
};

const PRIVATE_CHANNEL = say(
  "비공개 채널",
  "Private channel",
  "非公開チャンネル",
);

function folderName({ kind, name }: NoticedMemoryFile["folder"]): NoticeText {
  switch (kind) {
    case "everyone":
      return say("모두", "Everyone", "全員");
    case "person":
      return say("나와의 개인 대화", "Our direct messages", "自分との個人会話");
    case "team":
      return typed(name ?? "");
    case "channel":
    case "shared_channel":
      return name === null ? PRIVATE_CHANNEL : typed(`#${name}`);
    case null:
      return say("미분류 기억", "Unsorted memory", "未分類のメモリ");
  }
}

/** Lines named of one file, as on its page; the rest are seen there. */
const LINES_NAMED = 5;

function linesOf({ lines }: NoticedMemoryFile): NoticeText {
  const named = lines.slice(0, LINES_NAMED);
  const rest = lines.length > LINES_NAMED ? " …" : "";
  return say(
    named.map((line) => `${line}번째 줄`).join(", ") + rest,
    `${named.length === 1 ? "Line" : "Lines"} ${named.join(", ")}${rest}`,
    named.map((line) => `${line}行目`).join("、") + rest,
  );
}

/** A person's own memory stands beside their conversation with the agent. */
const pathOf = ({ agent, document, folder }: NoticedMemoryFile) =>
  folder.kind === "person"
    ? `/dm/${agent.agent}?panel=1&file=${document}`
    : `/agents/${agent.agent}?tab=memory&file=${document}`;

const joined = (texts: readonly NoticeText[], by: string): NoticeText => {
  const said = (locale: keyof NoticeText) =>
    texts
      .map((text) => text[locale])
      .filter((text) => text !== "")
      .join(by);
  return say(said("ko"), said("en"), said("ja"));
};

export const MEMORY_NOTICES = {
  memory_secrets_found: notice<{
    files: NoticedMemoryFile[];
    /** How many files there are beside those. */
    more: number;
  }>()({
    // Which of the files they may change is asked of each file besides.
    to: "self",
    app: "werft",
    old: ["memory_secrets_found"],
    about: say(
      "내가 고칠 수 있는 기억에서 비밀 값처럼 보이는 줄이 발견됨",
      "Lines that look like a secret are found in memory you can edit",
      "自分が編集できるメモリにシークレットのように見える行が見つかった",
    ),
    web: "tab",
    view: ({ files, more }) => {
      const [first] = files;
      const count = files.length + more;
      return {
        icon: "key-round",
        title: say(
          "👉 기억에 비밀 값처럼 보이는 줄이 있습니다",
          "👉 Memory has lines that look like a secret",
          "👉 メモリにシークレットのように見える行があります",
        ),
        lines: [],
        note: joined(
          [
            say(
              "파일을 열어 확인해 주세요. 진짜 값이면 새로 발급받고 옛 값은 폐기한 뒤, “일부 삭제”로 그 줄을 삭제해 주세요.",
              "Open the file and check. If it is real, get a new one and revoke the old one, then delete the line with “Delete a part”.",
              "ファイルを開いて確認してください。本物の値なら、新しい値を発行して古い値を失効させてから、「一部を削除」でその行を削除してください。",
            ),
            ...(more > 0
              ? [
                  say(
                    `그 밖에 ${more}개 파일도 각 에이전트의 기억 화면에 표시되어 있습니다.`,
                    more === 1
                      ? "1 more file is marked on its agent’s memory page."
                      : `${more} more files are marked on their agents’ memory pages.`,
                    `ほか${more}件のファイルも、各エージェントのメモリ画面に表示されています。`,
                  ),
                ]
              : []),
          ],
          "\n",
        ),
        more: files.map((file) => ({
          title:
            file.name === null
              ? say(
                  "이름이나 설명에 있는 파일",
                  "A file with it in its name or description",
                  "名前か説明に含まれるファイル",
                )
              : typed(file.name),
          note: joined(
            [
              typed(file.agent.name ?? ""),
              folderName(file.folder),
              linesOf(file),
            ],
            " · ",
          ),
          open: {
            label: say("파일 열기", "Open file", "ファイルを開く"),
            path: pathOf(file),
          },
        })),
        // Each file has its own page.
        open: null,
        row: {
          short: say(
            "기억에 비밀 값처럼 보이는 줄",
            "Lines like a secret in memory",
            "メモリにシークレットらしい行",
          ),
          who:
            first &&
            more === 0 &&
            files.every(({ agent }) => agent.agent === first.agent.agent)
              ? first.agent
              : null,
          fact: say(
            `파일 ${count}개`,
            count === 1 ? "1 file" : `${count} files`,
            `ファイル ${count} 件`,
          ),
        },
      };
    },
  }),
} as const;
