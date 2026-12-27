import {
  CHECK_ON_GITHUB,
  DEFAULT_USER_LOCALE,
  SAVES_FAILING_OUTCOME,
  slackDateTime,
  slackEscaped,
  type UnconfirmedWork,
  type UserLocale,
} from "@werft-ai/contracts";

type Stretch = { pointerRevision: number | null; unsavedTurn: number | null };

const stretchOf = ({ pointerRevision, unsavedTurn }: Stretch) =>
  `${pointerRevision ?? "none"}:${unsavedTurn ?? "none"}`;

/**
 * One post per stretch of failing saves (`FailingSaves`) for the line that
 * does not say work is given up. A key of its own, so a release that gives
 * work up never takes this line for its warning.
 */
export function notSavedDedupeKey(
  workspaceId: string,
  sessionId: string,
  stretch: Stretch,
  sessionLinkId: string,
): string {
  return `checkpoint-not-saved:${workspaceId}:${sessionId}:${stretchOf(stretch)}:${sessionLinkId}`;
}

const NOT_SAVED_COPY: Record<UserLocale, (repository: boolean) => string> = {
  ko: (repository) =>
    `작업을 저장하지 못하고 있어요. 계속 다시 시도할게요. 그 전에 작업이 끊기면 저장하지 못한 변경은 사라질 수 있으니, 중요한 것은 지금 ${repository ? "GitHub에 올리거나 " : ""}여기에 보내 달라고 말해 주세요.`,
  ja: (repository) =>
    `現在、作業を保存できていません。引き続き再試行します。その前に作業が中断されると、保存されていない変更が失われる可能性があります。大切なものは、今すぐ${repository ? "GitHubにプッシュするか、" : ""}ここに投稿するよう伝えてください。`,
  en: (repository) =>
    `I can't save this work right now. I'll keep trying. If the work is interrupted before then, unsaved changes may be lost, so if anything is important, ask me to ${repository ? "push it to GitHub or " : ""}post it here now.`,
};

/** What the thread hears while its worker stays and keeps trying to save. */
export function notSavedNoticeText(
  locale: UserLocale | null | undefined,
  repository: boolean,
): string {
  return NOT_SAVED_COPY[locale ?? DEFAULT_USER_LOCALE](repository);
}

/** One post per stretch of failing saves (`FailingSaves`). */
export function savesFailingDedupeKey(
  workspaceId: string,
  sessionId: string,
  stretch: Stretch,
  sessionLinkId: string,
): string {
  return `checkpoint-failing:${workspaceId}:${sessionId}:${stretchOf(stretch)}:${sessionLinkId}`;
}

const FAILING_COPY: Record<UserLocale, string> = {
  ko: `이 작업에서 바꾼 것을 저장하지 못하고 있어요. ${SAVES_FAILING_OUTCOME.ko} 꼭 남겨야 하는 변경이 있으면 지금 GitHub에 올려 달라고 말해 주세요.`,
  ja: `この作業で変更した内容を保存できていません。${SAVES_FAILING_OUTCOME.ja}残しておきたい変更があれば、今のうちに GitHub へ push するよう伝えてください。`,
  en: `I can't save what changed in this work. ${SAVES_FAILING_OUTCOME.en} If there are changes you need to keep, ask me to push them to GitHub now.`,
};

const FAILING_NO_REPOSITORY_COPY: Record<UserLocale, string> = {
  ko: "이 작업에서 바꾼 것을 저장하지 못하고 있어요. 계속 다시 저장해 볼게요. 끝내 저장하지 못하면 작업을 멈추고, 저장하지 못한 파일과 대화는 사라져요. 꼭 남겨야 하는 것이 있으면 지금 여기에 보내 달라고 말해 주세요.",
  ja: "この作業で変更した内容を保存できていません。保存は引き続き試します。最後まで保存できないと作業を止め、保存できなかったファイルと会話は失われます。残しておきたいものがあれば、今のうちにここに投稿するよう伝えてください。",
  en: "I can't save what changed in this work. I'll keep trying. If it still can't be saved, the work stops, and the files and conversation that weren't saved are lost. If there is anything you need to keep, ask me to post it here now.",
};

/** What the thread hears before anything is lost. */
export function savesFailingNoticeText(
  locale: UserLocale | null | undefined,
  repository: boolean,
): string {
  const copy = repository ? FAILING_COPY : FAILING_NO_REPOSITORY_COPY;
  return copy[locale ?? DEFAULT_USER_LOCALE];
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

/** What ends the line of a session with a repository. */
const PUSHED_COPY: Record<UserLocale, string> = {
  ko: " 이미 GitHub에 올린 것은 그대로 있어요.",
  ja: "すでに GitHub に push したものはそのまま残っています。",
  en: " What was already pushed to GitHub is still there.",
};

const DROPPED_COPY: Record<
  UserLocale,
  (savedAt: string, repository: boolean) => string
> = {
  ko: (savedAt, repository) =>
    `저장이 계속 실패해서 이 작업을 멈춰 두었어요. 다시 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요. 그 뒤에 바꾼 파일${repository ? "과 커밋" : ""}, 나눈 이야기는 에이전트에게 남아 있지 않아요.`,
  ja: (savedAt, repository) =>
    `保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（${savedAt}）から続けます。その後に変更したファイル${repository ? "とコミット" : ""}、やり取りした内容はエージェントに残っていません。`,
  en: (savedAt, repository) =>
    `This work was stopped because it kept failing to save. Send a message and it goes on from the last save (${savedAt}). The agent no longer has the files ${repository ? "and commits " : ""}changed or the conversation held after that.`,
};

/** The files "may": the next worker takes a folder that is still there as is. */
const NEVER_SAVED_COPY: Record<UserLocale, string> = {
  ko: "저장이 계속 실패해서 이 작업을 멈춰 두었어요. 저장된 것이 없어서, 다시 말을 걸면 새로 시작해요. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있어요.",
  ja: "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  en: "This work was stopped because it kept failing to save. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
};

/** What the thread hears once a worker went without what it could not save. */
export function unsavedWorkNoticeText(
  locale: UserLocale | null | undefined,
  savedAt: Date | null,
  repository: boolean,
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const lost =
    savedAt === null
      ? NEVER_SAVED_COPY[lang]
      : DROPPED_COPY[lang](slackDateTime(savedAt), repository);
  return repository ? `${lost}${PUSHED_COPY[lang]}` : lost;
}

const WENT_ON_COPY: Record<UserLocale, (savedAt: string) => string> = {
  ko: (savedAt) =>
    `마지막으로 저장한 때(${savedAt})부터 이어서 했어요. 그 뒤에 바꾼 파일은 남아 있지 않아요.`,
  ja: (savedAt) =>
    `最後に保存した時点（${savedAt}）から続けました。その後に変更したファイルは残っていません。`,
  en: (savedAt) =>
    `I went on from the last save (${savedAt}). The files changed after that are gone.`,
};

/** What the first answer after a session went on from its last save opens with. */
export function wentOnFromSaveText(locale: UserLocale, savedAt: Date): string {
  return WENT_ON_COPY[locale](slackDateTime(savedAt));
}

/** One post per time a session waits at its last save. */
export function waitsAtSaveDedupeKey(
  endingId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-waits:${endingId}:${sessionLinkId}`;
}

const WAITS_COPY: Record<
  UserLocale,
  {
    branch: (branch: string) => string;
    push: string;
    tool: string;
    other: string;
    goesOn: (savedAt: string) => string;
  }
> = {
  ko: {
    branch: (branch) =>
      `${branch} 브랜치를 올리던 중에 끊겼어요. 올라갔는지는 확인하지 못했어요.`,
    push: "GitHub에 올리던 중에 끊겼어요. 올라갔는지는 확인하지 못했어요.",
    tool: "바깥 도구를 쓰던 중에 끊겼어요. 그 일이 됐는지는 확인하지 못했어요.",
    other:
      "바깥에 요청을 보내던 중에 끊겼어요. 그 요청이 반영됐는지는 확인하지 못했어요.",
    goesOn: (savedAt) =>
      `이 스레드에 이어서 말하면 마지막으로 저장한 때(${savedAt})부터 이어 가요. 그 뒤에 바꾼 파일은 남아 있지 않아요.`,
  },
  ja: {
    branch: (branch) =>
      `ブランチ ${branch} をプッシュしている途中で途切れました。プッシュできたかどうかは確認できませんでした。`,
    push: "GitHub へプッシュしている途中で途切れました。プッシュできたかどうかは確認できませんでした。",
    tool: "外部ツールを使っている途中で途切れました。その作業が終わったかどうかは確認できませんでした。",
    other:
      "外部にリクエストを送っている途中で途切れました。そのリクエストが反映されたかどうかは確認できませんでした。",
    goesOn: (savedAt) =>
      `このスレッドに続けて書き込むと、最後に保存した時点（${savedAt}）から続けます。その後に変更したファイルは残っていません。`,
  },
  en: {
    branch: (branch) =>
      `I was cut off while pushing the branch ${branch}. I couldn't confirm whether the push went through.`,
    push: "I was cut off while pushing to GitHub. I couldn't confirm whether the push went through.",
    tool: "I was cut off while using an outside tool. I couldn't confirm whether that work was done.",
    other:
      "I was cut off while sending a request outside. I couldn't confirm whether it took effect.",
    goesOn: (savedAt) =>
      `Reply in this thread and I go on from the last save (${savedAt}). The files changed after that are gone.`,
  },
};

/**
 * What the thread hears of a session that waits at its last save over `work`
 * nobody could confirm. `named` is false where someone from outside may read
 * it: it then names no repository or branch, nor links to one.
 */
export function waitsAtSaveNoticeText(
  locale: UserLocale | null | undefined,
  {
    savedAt,
    work,
    named,
  }: { savedAt: Date; work: readonly UnconfirmedWork[]; named: boolean },
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const copy = WAITS_COPY[lang];
  const lines = work.map((item) => {
    if (item.kind !== "push") return copy[item.kind];
    if (!named) return copy.push;
    const said = copy.branch(slackEscaped(item.branch));
    return item.url === null
      ? said
      : `${said} <${item.url}|${CHECK_ON_GITHUB[lang]}>`;
  });
  return [...new Set(lines), copy.goesOn(slackDateTime(savedAt))].join("\n");
}
