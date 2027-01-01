import {
  CHECK_ON_GITHUB,
  DEFAULT_USER_LOCALE,
  type LateWorkResult,
  SAVES_NEVER_MADE,
  type SaveBlock,
  type SaveBlockKind,
  saveTriedAgain,
  slackDateTime,
  slackEscaped,
  type UnconfirmedWork,
  type UnsavedLeftFor,
  type UserLocale,
  waitingMaySave,
} from "@werft-ai/contracts";
import {
  CONSOLE_NAMES,
  workspacePathOf,
} from "@werft-ai/contracts/console-menu";
import { saveBlockSaid } from "./save-block-notice.ts";

const LIMITS = CONSOLE_NAMES.limits;
const MODELS = workspacePathOf("models");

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

/**
 * Why saves fail and what to do about it, ` ` before it in languages that
 * space sentences. A cause nobody knows is said to be unknown.
 */
function causeSaid(
  locale: UserLocale | null | undefined,
  block: SaveBlock | null,
): string {
  const { why, todo } = saveBlockSaid(
    locale,
    block ?? { kind: "unknown", path: null },
  );
  return (locale ?? DEFAULT_USER_LOCALE) === "ja"
    ? `${why}${todo}`
    : ` ${why} ${todo}`;
}

/** Causes in what a push of the session's repository would not hold either. */
const NOT_BY_PUSH: ReadonlySet<SaveBlockKind> = new Set([
  "submodule_changed",
  "submodule_unpushed",
  "submodule_remote_silent",
  "submodule_remote_barred",
  "submodule_moved",
  "submodule_folder",
  "nested_repository",
  "merge_conflict",
  "git_setup",
  "too_large",
  "git_limit",
  "contents_missing",
  "repository_unreachable",
]);
const pushHelps = (pushable: boolean, block: SaveBlock | null): boolean =>
  pushable && (block === null || !NOT_BY_PUSH.has(block.kind));

const NOT_SAVED_COPY: Record<
  UserLocale,
  (pushable: boolean, cause: string) => string
> = {
  ko: (pushable, cause) =>
    `작업을 저장하지 못하고 있어요.${cause} 계속 다시 시도할게요. 그 전에 작업이 끊기면 저장하지 못한 변경은 사라질 수 있으니, 중요한 것은 지금 ${pushable ? "GitHub에 올리거나 " : ""}여기에 보내 달라고 말해 주세요.`,
  ja: (pushable, cause) =>
    `現在、作業を保存できていません。${cause}引き続き再試行します。その前に作業が中断されると、保存されていない変更が失われる可能性があります。大切なものは、今すぐ${pushable ? "GitHubにプッシュするか、" : ""}ここに投稿するよう伝えてください。`,
  en: (pushable, cause) =>
    `I can't save this work right now.${cause} I'll keep trying. If the work is interrupted before then, unsaved changes may be lost, so if anything is important, ask me to ${pushable ? "push it to GitHub or " : ""}post it here now.`,
};

/** What the thread hears while its worker stays and keeps trying to save. */
export function notSavedNoticeText(
  locale: UserLocale | null | undefined,
  pushable: boolean,
  block: SaveBlock | null,
): string {
  return NOT_SAVED_COPY[locale ?? DEFAULT_USER_LOCALE](
    pushHelps(pushable, block),
    causeSaid(locale, block),
  );
}

/** One post per cause in a stretch, for one found after its first line. */
export function saveCauseDedupeKey(
  workspaceId: string,
  sessionId: string,
  stretch: Stretch,
  { kind, path }: SaveBlock,
  sessionLinkId: string,
): string {
  return `checkpoint-cause:${workspaceId}:${sessionId}:${stretchOf(stretch)}:${kind}:${path ?? ""}:${sessionLinkId}`;
}

const CAUSE_COPY: Record<UserLocale, string> = {
  ko: "아직 저장하지 못하고 있는데, 이번에는 까닭이 달라요.",
  ja: "まだ保存できていませんが、今回は理由が違います。",
  en: "I still can't save this work, now for another reason.",
};

/** What the thread hears once something else keeps the work from being saved. */
export function saveCauseNoticeText(
  locale: UserLocale | null | undefined,
  block: SaveBlock,
): string {
  return `${CAUSE_COPY[locale ?? DEFAULT_USER_LOCALE]}${causeSaid(locale, block)}`;
}

/** One post per turn that waits. */
export function turnWaitsForSaveDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `checkpoint-turn-waits:${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

/** `saves`: waiting may save it. Where it does not, no one is told to wait. */
const TURN_WAITS_COPY: Record<
  UserLocale,
  Record<"saves" | "stuck", (why: string) => string>
> = {
  ko: {
    saves: (why) =>
      `말은 잘 받았어요. 앞서 한 작업을 아직 저장하지 못해서 기다리고 있고, 저장되면 바로 시작할게요. ${why} 기다리지 않으려면 저를 멘션하고 \`!restart\`를 써서 새로 시작할 수 있어요.`,
    stuck: (why) =>
      `말은 잘 받았지만, 앞서 한 작업을 저장하지 못해서 시작하지 못하고 있어요. ${why} 기다려도 저장되지 않으니, 계속하려면 저를 멘션하고 \`!restart\`를 써서 새로 시작해 주세요.`,
  },
  ja: {
    saves: (why) =>
      `メッセージは受け取りました。これまでの作業をまだ保存できていないため待っています。保存でき次第、すぐに始めます。${why}待たずに進めるには、私をメンションして \`!restart\` と書くと、最初からやり直せます。`,
    stuck: (why) =>
      `メッセージは受け取りましたが、これまでの作業を保存できないため、始められていません。${why}待っても保存されないため、続けるには、私をメンションして \`!restart\` と書いて、最初からやり直してください。`,
  },
  en: {
    saves: (why) =>
      `I got your message. It's waiting because the work before it isn't saved yet, and I'll start as soon as it is. ${why} If you don't want to wait, mention me with \`!restart\` to start over.`,
    stuck: (why) =>
      `I got your message, but I can't start on it because the work before it can't be saved. ${why} Waiting won't get it saved, so to go on, mention me with \`!restart\` to start over.`,
  },
};

/** What starting over leaves, by whether the folder outlives the worker. */
const RESTART_LEAVES: Record<UserLocale, Record<"kept" | "lost", string>> = {
  ko: {
    kept: " 작업 폴더의 파일은 그대로 남아요. 앞 대화와 기다리던 말은 이어받지 않으니 할 일을 다시 보내 주세요.",
    lost: " 그러면 마지막으로 저장한 뒤에 한 일은 사라질 수 있고, 앞 대화와 기다리던 말도 이어받지 않으니 할 일을 다시 보내 주세요.",
  },
  ja: {
    kept: "作業フォルダーのファイルはそのまま残ります。これまでの会話と待っていたメッセージは引き継がないため、やりたいことをもう一度送ってください。",
    lost: "その場合、最後に保存した後の作業は失われる可能性があり、これまでの会話と待っていたメッセージも引き継がないため、やりたいことをもう一度送ってください。",
  },
  en: {
    kept: " The files in the workspace stay as they are. Neither the conversation so far nor waiting messages are carried over, so send what you want done again.",
    lost: " What was done after the last save may then be lost, and neither the conversation so far nor waiting messages are carried over, so send what you want done again.",
  },
};

const RESTART_WHO: Record<UserLocale, string> = {
  ko: " `!restart`는 이 작업을 멈출 수 있는 사람만 쓸 수 있어요.",
  ja: "`!restart` を使えるのは、この作業を止められる人だけです。",
  en: " Only someone who can stop this work can use `!restart`.",
};

/**
 * What the thread hears while its next turn waits for a save that failed.
 * Only why: until then the agent takes no request to put it right.
 */
export function turnWaitsForSaveText(
  locale: UserLocale | null | undefined,
  block: SaveBlock | null,
  files: "kept" | "lost",
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const { why } = saveBlockSaid(lang, block ?? { kind: "unknown", path: null });
  const waits =
    TURN_WAITS_COPY[lang][waitingMaySave(block) ? "saves" : "stuck"];
  return `${waits(why)}${RESTART_LEAVES[lang][files]}${RESTART_WHO[lang]}`;
}

/** One post per turn that starts once the work before it is saved. */
export function turnAfterSaveDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `checkpoint-turn-after:${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

const TURN_AFTER_SAVE_COPY: Record<UserLocale, string> = {
  ko: "말은 잘 받았어요. 앞서 한 작업을 저장한 뒤 시작할게요.",
  ja: "メッセージは受け取りました。これまでの作業を保存してから始めます。",
  en: "I got your message. I'll start on it once the work before it is saved.",
};

/** What the thread hears while the work before its next turn is being saved. */
export const turnAfterSaveText = (
  locale: UserLocale | null | undefined,
): string => TURN_AFTER_SAVE_COPY[locale ?? DEFAULT_USER_LOCALE];

/** One post per stretch of failing saves (`FailingSaves`). */
export function savesFailingDedupeKey(
  workspaceId: string,
  sessionId: string,
  stretch: Stretch,
  sessionLinkId: string,
): string {
  return `checkpoint-failing:${workspaceId}:${sessionId}:${stretchOf(stretch)}:${sessionLinkId}`;
}

const FAILING_COPY: Record<
  UserLocale,
  (pushable: boolean, cause: string, outcome: string) => string
> = {
  ko: (pushable, cause, outcome) =>
    `이 작업에서 바꾼 것을 저장하지 못하고 있어요.${cause} ${outcome} ${pushable ? "꼭 남겨야 하는 변경이 있으면 지금 GitHub에 올려" : "꼭 남겨야 하는 것이 있으면 지금 여기에 보내"} 달라고 말해 주세요.`,
  ja: (pushable, cause, outcome) =>
    `この作業で変更した内容を保存できていません。${cause}${outcome}${pushable ? "残しておきたい変更があれば、今のうちに GitHub へ push する" : "残しておきたいものがあれば、今のうちにここに投稿する"}よう伝えてください。`,
  en: (pushable, cause, outcome) =>
    `I can't save what changed in this work.${cause} ${outcome} ${pushable ? "If there are changes you need to keep, ask me to push them to GitHub now." : "If there is anything you need to keep, ask me to post it here now."}`,
};

const TRIED_AGAIN: Record<UserLocale, string> = {
  ko: "계속 다시 저장해 볼게요. ",
  ja: "保存は引き続き試します。",
  en: "I'll keep trying. ",
};

/**
 * What the thread hears before anything is lost. A push is named only where
 * one can keep the work: `pushable`.
 */
export function savesFailingNoticeText(
  locale: UserLocale | null | undefined,
  pushable: boolean,
  block: SaveBlock | null,
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const again = saveTriedAgain(block) ? TRIED_AGAIN[lang] : "";
  return FAILING_COPY[lang](
    pushHelps(pushable, block),
    causeSaid(lang, block),
    `${again}${SAVES_NEVER_MADE[lang]}`,
  );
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

/** Why the work stopped and where it goes on from, by why its worker went. */
const DROPPED_COPY: Record<
  UserLocale,
  Record<UnsavedLeftFor, (savedAt: string) => string>
> = {
  ko: {
    saves_failing: (savedAt) =>
      `저장이 계속 실패해서 이 작업을 멈춰 두었어요. 다시 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요.`,
    session_limit: (savedAt) =>
      `이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었어요. 마지막에 한 일은 저장하지 못했어요. 워크스페이스 오너가 ${LIMITS.ko}에서 닿은 한도를 올린 뒤 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요.`,
    model_removed: (savedAt) =>
      `이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었어요. 마지막에 한 일은 저장하지 못했어요. 워크스페이스 오너가 ${MODELS.ko}에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요.`,
    worker_replaced: (savedAt) =>
      `서버를 교체하느라 이 작업을 멈춰 두었어요. 마지막에 한 일은 저장하지 못했어요. 다시 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요.`,
    server_stopped: (savedAt) =>
      `서버가 내려가면서 이 작업이 멈췄어요. 마지막에 한 일은 저장하지 못했어요. 다시 말을 걸면 마지막으로 저장한 때(${savedAt})부터 이어 가요.`,
  },
  ja: {
    saves_failing: (savedAt) =>
      `保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（${savedAt}）から続けます。`,
    session_limit: (savedAt) =>
      `このセッションが費用またはトークンの上限に達したため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが${LIMITS.ja}で達した上限を上げたあとに話しかけると、最後に保存した時点（${savedAt}）から続けます。`,
    model_removed: (savedAt) =>
      `このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが「${MODELS.ja}」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、最後に保存した時点（${savedAt}）から続けます。`,
    worker_replaced: (savedAt) =>
      `サーバーを入れ替えるため、この作業を止めました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（${savedAt}）から続けます。`,
    server_stopped: (savedAt) =>
      `サーバーの停止にともない、この作業は止まりました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（${savedAt}）から続けます。`,
  },
  en: {
    saves_failing: (savedAt) =>
      `This work was stopped because it kept failing to save. Send a message and it goes on from the last save (${savedAt}).`,
    session_limit: (savedAt) =>
      `This work was stopped because the session reached its cost or token limit, and the last of it could not be saved. Once a workspace owner raises the limit it reached under ${LIMITS.en}, send a message and it goes on from the last save (${savedAt}).`,
    model_removed: (savedAt) =>
      `This work was stopped because the model this session used was taken off its model connection, and the last of it could not be saved. Once a workspace owner turns that model back on or the agent's model is changed, send a message and it goes on from the last save (${savedAt}).`,
    worker_replaced: (savedAt) =>
      `This work was stopped because its server was being replaced, and the last of it could not be saved. Send a message and it goes on from the last save (${savedAt}).`,
    server_stopped: (savedAt) =>
      `This work stopped because its server shut down, and the last of it could not be saved. Send a message and it goes on from the last save (${savedAt}).`,
  },
};

const DROPPED_LOSS: Record<UserLocale, (repository: boolean) => string> = {
  ko: (repository) =>
    ` 그 뒤에 바꾼 파일${repository ? "과 커밋" : ""}, 나눈 이야기는 에이전트에게 남아 있지 않아요.`,
  ja: (repository) =>
    `その後に変更したファイル${repository ? "とコミット" : ""}、やり取りした内容はエージェントに残っていません。`,
  en: (repository) =>
    ` The agent no longer has the files ${repository ? "and commits " : ""}changed or the conversation held after that.`,
};

/** What ends the line of a session with a repository. */
const PUSHED_COPY: Record<UserLocale, string> = {
  ko: " GitHub에 올려 둔 것이 있으면 그대로 있어요.",
  ja: "GitHub に push 済みのものがあれば、そのまま残っています。",
  en: " Anything already pushed to GitHub is still there.",
};

const NEVER_SAVED_COPY: Record<UserLocale, Record<UnsavedLeftFor, string>> = {
  ko: {
    saves_failing:
      "저장이 계속 실패해서 이 작업을 멈춰 두었어요. 저장된 것이 없어서, 다시 말을 걸면 새로 시작해요.",
    session_limit:
      "이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었어요. 저장된 것이 없어서, 워크스페이스 오너가 " +
      LIMITS.ko +
      "에서 닿은 한도를 올린 뒤 말을 걸면 새로 시작해요.",
    model_removed: `이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었어요. 저장된 것이 없어서, 워크스페이스 오너가 ${MODELS.ko}에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 새로 시작해요.`,
    worker_replaced:
      "서버를 교체하느라 이 작업을 멈춰 두었어요. 저장된 것이 없어서, 다시 말을 걸면 새로 시작해요.",
    server_stopped:
      "서버가 내려가면서 이 작업이 멈췄어요. 저장된 것이 없어서, 다시 말을 걸면 새로 시작해요.",
  },
  ja: {
    saves_failing:
      "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。",
    session_limit:
      "このセッションが費用またはトークンの上限に達したため、作業を止めました。保存されたものがないため、ワークスペースオーナーが" +
      LIMITS.ja +
      "で達した上限を上げたあとに話しかけると、新しく始めます。",
    model_removed: `このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。保存されたものがないため、ワークスペースオーナーが「${MODELS.ja}」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、新しく始めます。`,
    worker_replaced:
      "サーバーを入れ替えるため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。",
    server_stopped:
      "サーバーの停止にともない、この作業は止まりました。保存されたものがないため、もう一度話しかけると新しく始めます。",
  },
  en: {
    saves_failing:
      "This work was stopped because it kept failing to save. Nothing was saved, so your next message makes a new start.",
    session_limit:
      "This work was stopped because the session reached its cost or token limit. Nothing was saved, so once a workspace owner raises the limit it reached under " +
      LIMITS.en +
      ", your next message makes a new start.",
    model_removed:
      "This work was stopped because the model this session used was taken off its model connection. Nothing was saved, so once a workspace owner turns that model back on or the agent's model is changed, your next message makes a new start.",
    worker_replaced:
      "This work was stopped because its server was being replaced. Nothing was saved, so your next message makes a new start.",
    server_stopped:
      "This work stopped because its server shut down. Nothing was saved, so your next message makes a new start.",
  },
};

/** The files "may": the next worker takes a folder that is still there as is. */
const NEVER_SAVED_LOSS: Record<UserLocale, string> = {
  ko: " 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있어요.",
  ja: "これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  en: " The agent won't remember what it was doing, and the files it changed may be gone.",
};

/** What the thread hears once a worker went without what it could not save. */
export function unsavedWorkNoticeText(
  locale: UserLocale | null | undefined,
  savedAt: Date | null,
  leftFor: UnsavedLeftFor,
  repository: boolean,
): string {
  const lang = locale ?? DEFAULT_USER_LOCALE;
  const lost =
    savedAt === null
      ? NEVER_SAVED_COPY[lang][leftFor] + NEVER_SAVED_LOSS[lang]
      : DROPPED_COPY[lang][leftFor](slackDateTime(savedAt)) +
        DROPPED_LOSS[lang](repository);
  return repository ? lost + PUSHED_COPY[lang] : lost;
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

const STOPPED_UNSAVED_COPY: Record<
  UserLocale,
  { saved: (savedAt: string) => string; never: string }
> = {
  ko: {
    saved: (savedAt) =>
      `긴급 정지로 끊겨 마지막에 한 일은 저장하지 못했어요. 마지막으로 저장한 때(${savedAt})부터 이어서 했고, 그 뒤에 바꾼 파일은 남아 있지 않아요.`,
    never:
      "긴급 정지로 끊겼을 때 저장된 것이 없어서 새로 시작했어요. 그 전에 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있어요.",
  },
  ja: {
    saved: (savedAt) =>
      `緊急停止で中断されたため、最後に行った作業は保存できませんでした。最後に保存した時点（${savedAt}）から続けました。その後に変更したファイルは残っていません。`,
    never:
      "緊急停止で中断されたとき、保存されたものがなかったため、新しく始めました。それまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  },
  en: {
    saved: (savedAt) =>
      `An emergency stop cut me off before the last of the work was saved. I went on from the last save (${savedAt}), and the files changed after that are gone.`,
    never:
      "An emergency stop cut me off before anything was saved, so I made a new start. I don't remember the work before it, and the files I changed may be gone.",
  },
};

/** The same after an emergency stop, which waits for no save; `savedAt` is
 * null for a session that had none. */
export function stoppedUnsavedText(
  locale: UserLocale,
  savedAt: Date | null,
): string {
  const { saved, never } = STOPPED_UNSAVED_COPY[locale];
  return savedAt === null ? never : saved(slackDateTime(savedAt));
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
    toolResult: Record<LateWorkResult, string>;
    other: string;
    goesOn: (savedAt: string) => string;
  }
> = {
  ko: {
    branch: (branch) =>
      `${branch} 브랜치를 올리던 중에 끊겼어요. 올라갔는지는 확인하지 못했어요.`,
    push: "GitHub에 올리던 중에 끊겼어요. 올라갔는지는 확인하지 못했어요.",
    tool: "바깥 도구를 쓰던 중에 끊겼어요. 그 일이 됐는지는 확인하지 못했어요.",
    toolResult: {
      done: "바깥 도구를 쓰던 중에 끊겼어요. 그 일은 처리됐어요.",
      not_done: "바깥 도구를 쓰던 중에 끊겼어요. 그 일은 처리되지 않았어요.",
    },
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
    toolResult: {
      done: "外部ツールを使っている途中で途切れました。その作業は完了しました。",
      not_done:
        "外部ツールを使っている途中で途切れました。その作業は完了しませんでした。",
    },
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
    toolResult: {
      done: "I was cut off while using an outside tool. That work was done.",
      not_done:
        "I was cut off while using an outside tool. That work was not done.",
    },
    other:
      "I was cut off while sending a request outside. I couldn't confirm whether it took effect.",
    goesOn: (savedAt) =>
      `Reply in this thread and I go on from the last save (${savedAt}). The files changed after that are gone.`,
  },
};

/**
 * That notice once every outside tool it told of has come out, `results` being
 * each way one did.
 */
export const waitsAtSaveWithResults = (
  locale: UserLocale,
  text: string,
  results: readonly LateWorkResult[],
): string =>
  text.replace(WAITS_COPY[locale].tool, () =>
    results.map((result) => WAITS_COPY[locale].toolResult[result]).join("\n"),
  );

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
