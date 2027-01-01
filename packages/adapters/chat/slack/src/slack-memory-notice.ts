import type { UserLocale } from "@werft-ai/contracts";
import type { MemberNotice, MemorySecretFile } from "@werft-ai/platform";
import type { NoticeWords } from "./slack-member-notice.ts";

// Product copy of the notice about memory files with lines that look like a
// secret. It says which file and which lines, never what stands in them.

export type MemoryNotice = Extract<
  MemberNotice,
  { kind: "memory_secrets_found" }
>;

type Words = Pick<NoticeWords, "title" | "body"> & {
  open: string;
  unnamed: string;
  folder: Readonly<
    Record<"everyone" | "person" | "channel" | "unplaced", string>
  >;
  lines: (lines: readonly number[]) => string;
  more: (count: number) => string;
};

const WORDS: Readonly<Record<UserLocale, Words>> = {
  ko: {
    title: "👉 기억에 비밀 값처럼 보이는 줄이 있어요",
    body: "파일을 열어 확인해 주세요. 진짜 값이면 새로 발급받고 옛 값은 폐기한 뒤, “일부 삭제”로 그 줄을 삭제해 주세요.",
    open: "파일 열기",
    unnamed: "이름이나 설명에 있는 파일",
    folder: {
      everyone: "모두",
      person: "나와의 개인 대화",
      channel: "비공개 채널",
      unplaced: "미분류 기억",
    },
    lines: (lines) => lines.map((line) => `${line}번째 줄`).join(", "),
    more: (count) =>
      `그 밖에 ${count}개 파일도 각 에이전트의 기억 화면에 표시되어 있어요.`,
  },
  en: {
    title: "👉 Memory has lines that look like a secret",
    body: "Open the file and check. If it is real, get a new one and revoke the old one, then delete the line with “Delete a part”.",
    open: "Open file",
    unnamed: "A file with it in its name or description",
    folder: {
      everyone: "Everyone",
      person: "Our direct messages",
      channel: "Private channel",
      unplaced: "Unsorted memory",
    },
    lines: (lines) =>
      `${lines.length === 1 ? "Line" : "Lines"} ${lines.join(", ")}`,
    more: (count) =>
      count === 1
        ? "1 more file is marked on its agent’s memory page."
        : `${count} more files are marked on their agents’ memory pages.`,
  },
  ja: {
    title: "👉 メモリにシークレットのように見える行があります",
    body: "ファイルを開いて確認してください。本物の値なら、新しい値を発行して古い値を失効させてから、「一部を削除」でその行を削除してください。",
    open: "ファイルを開く",
    unnamed: "名前か説明に含まれるファイル",
    folder: {
      everyone: "全員",
      person: "自分との個人会話",
      channel: "非公開チャンネル",
      unplaced: "未分類のメモリ",
    },
    lines: (lines) => lines.map((line) => `${line}行目`).join("、"),
    more: (count) =>
      `ほか${count}件のファイルも、各エージェントのメモリ画面に表示されています。`,
  },
};

/** Lines named of one file, as on its page; the rest are seen there. */
const LINES_NAMED = 5;

function folderName({ folder }: MemorySecretFile, words: Words): string {
  switch (folder.kind) {
    case "everyone":
    case "person":
      return words.folder[folder.kind];
    case "team":
      return folder.name ?? "";
    case "channel":
    case "shared_channel":
      return folder.name === null ? words.folder.channel : `#${folder.name}`;
    case null:
      return words.folder.unplaced;
  }
}

/** A person's own memory stands beside their conversation with the agent. */
const pathOf = ({ agent_id, document_id, folder }: MemorySecretFile) =>
  folder.kind === "person"
    ? `/dm/${agent_id}?panel=1&file=${document_id}`
    : `/agents/${agent_id}?tab=memory&file=${document_id}`;

export const memoryWords = (
  locale: UserLocale,
  { facts }: MemoryNotice,
): NoticeWords => {
  const words = WORDS[locale];
  return {
    title: words.title,
    body: words.body,
    items: facts.files.map((file) => ({
      name: file.name ?? words.unnamed,
      about: [
        file.agent_name,
        folderName(file, words),
        words.lines(file.lines.slice(0, LINES_NAMED)) +
          (file.lines.length > LINES_NAMED ? " …" : ""),
      ].join(" · "),
      link: words.open,
      path: pathOf(file),
    })),
    ...(facts.more > 0 && { last: words.more(facts.more) }),
  };
};
