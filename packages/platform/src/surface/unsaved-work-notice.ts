import {
  CHECK_ON_GITHUB,
  type SaveBlock,
  slackDateTime,
  slackEscaped,
  slackLineText,
  UNCONFIRMED_TOOL,
  type UnconfirmedWork,
  type UserLocale,
} from "@werft-ai/contracts";
import { saveBlockNamed } from "./save-block-notice.ts";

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

/** One post per turn that waits. */
export function turnWaitsForSaveDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `checkpoint-turn-waits:${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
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

/**
 * What the thread hears before anything is lost. A cause nobody knows is said
 * to be unknown. A push is named only where one can keep the work
 * (`pushable`), and only for the causes that leave nothing else to ask for.
 */
export function savesFailingNoticeText(
  locale: UserLocale,
  pushable: boolean,
  block: SaveBlock | null,
): string {
  const cause = block ?? ({ kind: "unknown", path: null } as const);
  const { kind } = cause;
  return slackLineText(
    locale,
    "save.failing",
    { it: saveBlockNamed(locale, cause) },
    pushable && (kind === "storage" || kind === "unknown")
      ? `${kind}_push`
      : kind,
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

/** One post per time a session waits at its last save. */
export function waitsAtSaveDedupeKey(
  endingId: string,
  sessionLinkId: string,
): string {
  return `checkpoint-waits:${endingId}:${sessionLinkId}`;
}

const DOING: Record<
  UserLocale,
  { branch: (branch: string) => string; push: string; other: string }
> = {
  ko: {
    branch: (branch) => `${branch} 브랜치 올리기`,
    push: "GitHub에 올리기",
    other: "바깥에 보낸 요청",
  },
  ja: {
    branch: (branch) => `ブランチ ${branch} のプッシュ`,
    push: "GitHubへのプッシュ",
    other: "外部に送ったリクエスト",
  },
  en: {
    branch: (branch) => `pushing the branch ${branch}`,
    push: "pushing to GitHub",
    other: "a request sent outside",
  },
};

/**
 * What the thread hears of a session that waits at its last save over `work`
 * nobody could confirm. `named` is false where someone from outside may read
 * it: it then names no repository or branch, nor links to one.
 */
export function waitsAtSaveNoticeText(
  locale: UserLocale,
  {
    savedAt,
    work,
    named,
  }: { savedAt: Date; work: readonly UnconfirmedWork[]; named: boolean },
): string {
  const copy = DOING[locale];
  const doing = work.map((item) => {
    if (item.kind === "tool") return UNCONFIRMED_TOOL[locale];
    if (item.kind === "other") return copy.other;
    if (!named) return copy.push;
    const said = copy.branch(slackEscaped(item.branch));
    return item.url === null
      ? said
      : `${said} <${item.url}|${CHECK_ON_GITHUB[locale]}>`;
  });
  return slackLineText(locale, "save.waits", {
    doing: [...new Set(doing)].join(", "),
    time: slackDateTime(savedAt),
  });
}
