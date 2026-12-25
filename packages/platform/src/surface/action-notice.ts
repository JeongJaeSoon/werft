import {
  DEFAULT_USER_LOCALE,
  GITHUB_ACTION_FAILURE_VALUES,
  GITHUB_FAILURE_WORDS,
  type GitHubActionFailure,
  type GitHubFailureWhy,
  githubFailureWhy,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  ActionNotice,
  ActionNoticeResult,
} from "../ports/action-notice.ts";

export function actionNoticeDedupeKey(
  pushRequestId: string,
  result: ActionNoticeResult,
): string {
  return `action:${pushRequestId}:${result}`;
}

/** An intent ends once, so its notice is keyed by the intent alone. */
export function intentNoticeDedupeKey(pushIntentId: string): string {
  return `intent:${pushIntentId}:ended`;
}

type Copy = Record<ActionNoticeResult, (notice: ActionNotice) => string>;

const short = (notice: ActionNotice) => (notice.commit ?? "").slice(0, 7);

/**
 * Why, in 해요체, as the thread speaks; the console says the same in its own
 * (packages/react/src/messages/github-failures.ts).
 */
const WHY_KO: Record<GitHubFailureWhy, string> = {
  workflows_off:
    'workflow 파일을 push하려면 Werft에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 해요. 워크스페이스 어드민에게 에이전트 GitHub 설정에서 켜 달라고 요청하세요.',
  workflows_ceiling_off:
    'workflow 파일을 push하려면 워크스페이스 GitHub 상한에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 해요. 이 상한은 워크스페이스 어드민만 바꿀 수 있으니 그분들에게 요청하세요.',
  workflows_both_off:
    'workflow 파일을 push하려면 워크스페이스 GitHub 상한과 에이전트 GitHub 설정에서 "workflow 파일 수정과 CI 결과 보기"를 둘 다 켜야 해요. 워크스페이스 어드민에게 상한부터 켜 달라고 요청하세요.',
  workflows_permission_missing:
    "workflow 파일을 push하려면 GitHub App에 Workflows 권한이 필요해요. 워크스페이스 어드민에게 요청하세요.",
  workflows_refused:
    "workflow 파일을 push하려면 Workflows 권한이 필요해요. 워크스페이스 어드민에게 에이전트 GitHub 설정과 GitHub App 권한을 확인해 달라고 요청하세요.",
  default_branch:
    "기본 브랜치에는 바로 push하지 않아요. 에이전트에게 작업 브랜치로 push하고 PR을 열어 달라고 요청하세요.",
  non_fast_forward:
    "원격 브랜치가 앞서 있어서 덮어쓰지 않았어요. 에이전트에게 원격 변경을 받아 온 뒤 다시 push해 달라고 요청하세요.",
  repository_not_allowed:
    "이 에이전트는 이 저장소에 push할 수 없어요. 에이전트 관리자에게 에이전트 GitHub 설정에서 저장소와 push 허용을 확인해 달라고 요청하세요.",
  attribution_mismatch:
    "새 commit의 작성자가 이 세션의 commit에 있어야 할 표기와 달라요. 에이전트에게 작성자를 바로잡아 commit을 다시 만들고 push해 달라고 요청하세요. 저장소의 브랜치에 이미 있는 commit은 그대로 두어도 돼요.",
  uncommitted_changes:
    "commit하지 않은 변경이 남아 있었어요. 에이전트에게 commit한 뒤 다시 push해 달라고 요청하세요.",
  internal_registry_address:
    "lock 파일에 이 설치 안에서만 쓰는 패키지 주소가 들어 있어요. 에이전트에게 공개 주소로 되돌린 뒤 다시 push해 달라고 요청하세요.",
  secret_found:
    "commit에 비밀 값으로 보이는 것이나 에이전트가 읽을 수 없는 파일이 들어 있어 push하지 않았어요. 에이전트에게 commit에서 빼고 다시 push해 달라고 요청하세요. 이름 때문에 막은 파일은 저장소에 이미 있던 것을 옮기거나 권한만 바꿨어도 막아요. 필요하면 사람이 직접 push할 수 있어요.",
  secret_check_unfinished:
    "commit에 비밀 값이 있는지 확인을 끝내지 못해 push하지 않았어요. 에이전트에게 다시 push해 달라고 요청하세요.",
  unrelated_history:
    "작업의 이력이 이 저장소와 이어지지 않아 다른 저장소의 것일 수 있어요. 에이전트에게 어느 저장소의 작업인지 확인해 달라고 요청하세요.",
  remote_rejected:
    "GitHub가 push를 받지 않았어요. 저장소가 보관(archived) 상태가 아닌지, 브랜치 규칙이 push를 허용하는지, GitHub App에 쓰기 권한이 있는지 확인하세요.",
  github_refused:
    "GitHub 설정이 허용하지 않아요. 에이전트 관리자에게 에이전트 GitHub 설정과 GitHub App을 확인해 달라고 요청하세요.",
  github_disabled:
    "에이전트 설정에서 GitHub가 꺼져 있어요. 에이전트 관리자에게 켜 달라고 요청하세요.",
  over_workspace_ceiling:
    "워크스페이스 GitHub 상한이 허용하지 않아요. 워크스페이스 어드민에게 상한을 확인해 달라고 요청하세요.",
  superseded_by_turn:
    "답을 기다리는 사이 다른 요청이 들어와, 변경이 섞이지 않게 취소했어요. 아직 필요하면 다시 요청하세요.",
  session_closed: "세션이 먼저 닫혔어요. 아직 필요하면 새 세션에서 요청하세요.",
  rejected_before:
    "같은 commit을 이 브랜치로 보내는 요청은 이미 거절됐어요. 에이전트에게 commit을 바꾸거나 다른 브랜치를 써 달라고 요청하세요.",
  request_open:
    "같은 브랜치로 보내는 앞선 요청이 아직 끝나지 않았어요. 끝난 뒤 다시 요청하세요.",
  agent_deleted: "에이전트가 삭제됐어요.",
  head_moved:
    "브랜치가 push한 commit을 가리키지 않아 PR을 기록하지 않았어요. GitHub에서 브랜치를 확인하세요.",
  closed_unrecorded:
    "기록하기 전에 PR이 닫혔거나 머지됐어요. GitHub에서 확인하세요.",
  duplicate_pull_request:
    "맞는 PR이 둘 이상이라 고르지 않았어요. GitHub에서 확인하세요.",
  base_not_found:
    "PR을 합치라고 한 브랜치가 저장소에 없어 열지 않았어요. 저장소에 있는 브랜치로 다시 요청하세요.",
  base_differs:
    "이 작업의 PR이 이미 다른 브랜치로 열려 있어서, 말한 브랜치로는 열지 않았어요. GitHub에서 합칠 브랜치를 바꾸거나, 그 PR을 닫고 다시 요청하세요.",
  not_saved:
    "작업이 끝난 때의 상태가 저장되지 않아 보낼 것이 없었어요. 에이전트에게 다시 push해 달라고 요청하세요.",
  settings_changed:
    "요청한 뒤 저장소 설정이 바뀌었어요. 에이전트에게 다시 해 달라고 요청하세요.",
  no_connection:
    "이 저장소에 쓸 수 있는 GitHub 연결이 없어요. 워크스페이스 어드민에게 연결을 확인해 달라고 요청하세요.",
  not_confirmed:
    "끝났는지 확인하지 못했어요. GitHub에서 확인하고, 없으면 다시 요청하세요.",
  unknown:
    "진행하다 실패했고 원인은 확인하지 못했어요. 에이전트에게 다시 해 달라고 요청하고, 계속 실패하면 워크스페이스 어드민에게 알리세요.",
};

const WHY: Record<UserLocale, Record<GitHubFailureWhy, string>> = {
  ko: WHY_KO,
  ...GITHUB_FAILURE_WORDS,
};

const FILES: Record<UserLocale, string> = {
  ko: "막은 파일",
  ja: "止めたファイル",
  en: "Files",
};

const PUSH_FAILED: Record<UserLocale, (notice: ActionNotice) => string> = {
  ko: (n) => `push하지 못했어요: ${n.repository} ${n.branch}`,
  ja: (n) => `pushできませんでした: ${n.repository} ${n.branch}`,
  en: (n) => `Could not push ${n.repository} ${n.branch}`,
};

const COPY: Record<UserLocale, Copy> = {
  ko: {
    pushed: (n) => `push했어요: ${n.repository} ${n.branch} (${short(n)})`,
    push_failed: PUSH_FAILED.ko,
    opened: (n) => `PR #${n.number}을 열었어요: ${n.repository}`,
    pr_updated: (n) =>
      `열려 있던 PR #${n.number}에 새 push(${short(n)})를 반영했어요: ${n.repository}`,
    pr_failed: (n) => `PR을 열지 못했어요: ${n.repository} ${n.branch}`,
    pr_closed: (n) =>
      `이 push의 PR #${n.number}이 이미 닫혔어요: ${n.repository}`,
    pr_uncertain: (n) =>
      `PR이 열렸는지 확인하지 못했어요: ${n.repository} ${n.branch}`,
    push_cancelled: PUSH_FAILED.ko,
  },
  ja: {
    pushed: (n) => `pushしました: ${n.repository} ${n.branch} (${short(n)})`,
    push_failed: PUSH_FAILED.ja,
    opened: (n) => `PR #${n.number} を作成しました: ${n.repository}`,
    pr_updated: (n) =>
      `作成済みの PR #${n.number} に新しい push (${short(n)}) を反映しました: ${n.repository}`,
    pr_failed: (n) => `PRを作成できませんでした: ${n.repository} ${n.branch}`,
    pr_closed: (n) =>
      `このpushのPR #${n.number} はすでにクローズされています: ${n.repository}`,
    pr_uncertain: (n) =>
      `PRが作成されたか確認できませんでした: ${n.repository} ${n.branch}`,
    push_cancelled: PUSH_FAILED.ja,
  },
  en: {
    pushed: (n) => `Pushed ${n.repository} ${n.branch} (${short(n)})`,
    push_failed: PUSH_FAILED.en,
    opened: (n) => `Opened PR #${n.number} in ${n.repository}`,
    pr_updated: (n) =>
      `Updated the open PR #${n.number} in ${n.repository} with the new push (${short(n)})`,
    pr_failed: (n) => `Could not open a PR for ${n.repository} ${n.branch}`,
    pr_closed: (n) =>
      `PR #${n.number} for this push was already closed in ${n.repository}`,
    pr_uncertain: (n) =>
      `Could not confirm whether a PR was opened for ${n.repository} ${n.branch}`,
    push_cancelled: PUSH_FAILED.en,
  },
};

/** The result as a failure, or null for one that went through. */
export const actionFailureOf = (
  notice: ActionNotice,
): GitHubActionFailure | null =>
  GITHUB_ACTION_FAILURE_VALUES.find((result) => result === notice.result) ??
  null;

/**
 * The notice's words in the reader's language (English when unknown): what
 * happened and, when it did not go through, why and what to do, never the
 * code. The link goes in the row's `link_url`, which the outbox labels itself.
 */
export function actionNoticeText(
  locale: UserLocale | null | undefined,
  notice: ActionNotice,
): string {
  const language = locale ?? DEFAULT_USER_LOCALE;
  const text = COPY[language][notice.result](notice);
  if (actionFailureOf(notice) === null) return text;
  const why = `${text}\n${WHY[language][githubFailureWhy(notice.reason)]}`;
  if (notice.files === undefined || notice.files.length === 0) return why;
  // As code, so that no name reads as a link or a style.
  const names = notice.files.map((file) => `\`${file.replaceAll("`", "?")}\``);
  return `${why}\n${FILES[language]}: ${names.join(", ")}`;
}
