import type { UserLocale } from "../access-control/auth.ts";

type Moved = {
  /** Who moved them, by their Werft name. */
  person: string;
  /** Where they went; `other` is a folder the channel is not told of. */
  to: { kind: "everyone" } | { kind: "team"; name: string } | { kind: "other" };
  count: number;
};

type Words = {
  movedPlain: string;
  backPlain: string;
  everyone: string;
  moved: (person: string, count: number, folder: string) => string;
  back: (person: string, count: number, folder: string) => string;
  forAll: string;
  forTeam: string;
};

const WORDS: Record<UserLocale, Words> = {
  ko: {
    movedPlain: "관리자가 이 채널에서 배운 기억 일부를 다른 곳으로 옮겼습니다.",
    backPlain: "관리자가 옮겼던 기억을 되돌렸습니다.",
    everyone: "모두",
    moved: (person, count, folder) =>
      `${person} 님이 이 채널에서 배운 기억 ${count}개를 “${folder}” 폴더로 옮겼습니다.`,
    back: (person, count, folder) =>
      `${person} 님이 “${folder}” 폴더로 옮겼던 기억 ${count}개를 되돌렸습니다.`,
    forAll: "이제 멤버 모두에게 답할 때 씁니다.",
    forTeam: "이제 팀의 사람과 에이전트 관리자에게만 답할 때 씁니다.",
  },
  en: {
    movedPlain:
      "A manager moved some of the memory learned in this channel somewhere else.",
    backPlain: "A manager moved the memory back.",
    everyone: "Everyone",
    moved: (person, count, folder) =>
      `${person} moved ${count} ${count === 1 ? "file" : "files"} learned in this channel to the “${folder}” folder.`,
    back: (person, count, folder) =>
      `${person} moved ${count} ${count === 1 ? "file" : "files"} back from the “${folder}” folder.`,
    forAll: "It is now used when answering: All members.",
    forTeam:
      "It is now used only when answering: People in the team, and agent managers.",
  },
  ja: {
    movedPlain:
      "管理者が、このチャンネルで学んだメモリーの一部を別の場所へ移しました。",
    backPlain: "管理者が、移したメモリーを元に戻しました。",
    everyone: "全員",
    moved: (person, count, folder) =>
      `${person}さんが、このチャンネルで学んだメモリー${count}件を「${folder}」フォルダへ移しました。`,
    back: (person, count, folder) =>
      `${person}さんが、「${folder}」フォルダへ移したメモリー${count}件を元に戻しました。`,
    forAll: "これからは次の人への回答に使います: メンバー全員。",
    forTeam:
      "これからは次の人への回答にだけ使います: チームの人とエージェント管理者。",
  },
};

/**
 * What a private channel is told once memory learned in it was moved, or moved
 * back. `members` goes only where nobody from outside the company reads it;
 * null when there is nothing to add to `plain`. Neither ever says what a file
 * is called or which folder it was in.
 */
export function memoryMovedText(
  locale: UserLocale,
  { person, to, count }: Moved,
  back = false,
): { plain: string; members: string | null } {
  const words = WORDS[locale];
  const plain = back ? words.backPlain : words.movedPlain;
  if (to.kind === "other") return { plain, members: null };
  const folder = to.kind === "everyone" ? words.everyone : to.name;
  const members = back
    ? words.back(person, count, folder)
    : [
        words.moved(person, count, folder),
        to.kind === "everyone" ? words.forAll : words.forTeam,
      ].join(locale === "ja" ? "" : " ");
  return { plain, members };
}
