import {
  DEFAULT_USER_LOCALE,
  slackDateTime,
  type UserLocale,
} from "@werft-ai/contracts";

/** A stretch of failing saves, as its one post is keyed. */
export type FailingSaves = {
  /** The pointer, which does not move while every save fails; null for none. */
  pointerRevision: number | null;
  /**
   * The last turn left unsaved before; null for none. A worker that failed
   * to save again after that is another stretch.
   */
  unsavedTurn: number | null;
};

export function savesFailingDedupeKey(
  workspaceId: string,
  sessionId: string,
  { pointerRevision, unsavedTurn }: FailingSaves,
  sessionLinkId: string,
): string {
  return `checkpoint-failing:${workspaceId}:${sessionId}:${pointerRevision ?? "none"}:${unsavedTurn ?? "none"}:${sessionLinkId}`;
}

const FAILING_COPY: Record<UserLocale, string> = {
  ko: "이 작업에서 바꾼 것을 저장하지 못하고 있어요. 계속 다시 저장해 볼게요. 끝내 저장하지 못하면 작업을 멈추고, 저장하지 못한 변경과 대화는 사라져요. 꼭 남겨야 하는 변경이 있으면 지금 GitHub에 올려 달라고 말해 주세요.",
  ja: "この作業で変更した内容を保存できていません。保存は引き続き試します。最後まで保存できないと作業を止め、保存できなかった変更と会話は失われます。残しておきたい変更があれば、今のうちに GitHub へ push するよう伝えてください。",
  en: "I can't save what changed in this work. I'll keep trying. If it still can't be saved, the work stops, and the changes and conversation that weren't saved are lost. If there are changes you need to keep, ask me to push them to GitHub now.",
};

/** What the thread hears before anything is lost. */
export function savesFailingNoticeText(
  locale: UserLocale | null | undefined,
): string {
  return FAILING_COPY[locale ?? DEFAULT_USER_LOCALE];
}

/** One post per turn the work was given up through. */
export function unsavedWorkDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `checkpoint-unsaved:${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

const DROPPED_COPY: Record<UserLocale, (savedAt: string) => string> = {
  ko: (savedAt) =>
    `저장이 계속 실패해서 이 작업을 멈춰 두었어요. 다시 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않아요. 이미 GitHub에 올린 것은 그대로 있어요.`,
  ja: (savedAt) =>
    `保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（${savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。すでに GitHub に push したものはそのまま残っています。`,
  en: (savedAt) =>
    `This work was stopped because it kept failing to save. Send a message and it goes on from the last save (${savedAt}). The agent no longer has the files and commits changed or the conversation held after that. What was already pushed to GitHub is still there.`,
};

const NEVER_SAVED_COPY: Record<UserLocale, string> = {
  ko: "저장이 계속 실패해서 이 작업을 멈춰 두었어요. 저장된 것이 없어서, 다시 말을 걸면 처음부터 시작해요. 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않아요. 이미 GitHub에 올린 것은 그대로 있어요.",
  ja: "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると最初から始めます。変更したファイルとコミット、やり取りした内容はエージェントに残っていません。すでに GitHub に push したものはそのまま残っています。",
  en: "This work was stopped because it kept failing to save. Nothing was saved, so your next message starts it from the beginning. The agent no longer has the files and commits it changed or the conversation. What was already pushed to GitHub is still there.",
};

/** What the thread hears once a worker went without what it could not save. */
export function unsavedWorkNoticeText(
  locale: UserLocale | null | undefined,
  savedAt: Date | null,
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  return savedAt === null
    ? NEVER_SAVED_COPY[lang]
    : DROPPED_COPY[lang](slackDateTime(savedAt));
}
