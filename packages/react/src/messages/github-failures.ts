import {
  GITHUB_FAILURE_WORDS,
  type GitHubActionFailure,
  type GitHubFailureWhy,
  githubFailureWhy,
} from "@werft-ai/contracts";

type WhyKey = `session.githubFailure.${GitHubFailureWhy}`;

/** The message that says why a push or a pull request ended with `code`. */
export const githubFailureKey = (code: string | null): WhyKey =>
  `session.githubFailure.${githubFailureWhy(code)}`;
type Messages = Record<
  | WhyKey
  | "session.githubFailure.files"
  | `session.event.githubFailed.${GitHubActionFailure}`,
  string
>;

const keyed = (words: Record<GitHubFailureWhy, string>) =>
  Object.fromEntries(
    Object.entries(words).map(([why, text]) => [
      `session.githubFailure.${why}`,
      text,
    ]),
  ) as Record<WhyKey, string>;

/** Why a push or a pull request the platform makes after a turn failed. */
export const githubFailuresKo: Messages = {
  "session.event.githubFailed.push_failed":
    "push하지 못했습니다: {repository} {branch}",
  "session.event.githubFailed.push_cancelled":
    "push하지 않고 끝냈습니다: {repository} {branch}",
  "session.event.githubFailed.pr_failed":
    "PR을 열지 못했습니다: {repository} {branch}",
  "session.event.githubFailed.pr_closed":
    "PR이 이미 닫혔습니다: {repository} {branch}",
  "session.event.githubFailed.pr_uncertain":
    "PR이 열렸는지 확인하지 못했습니다: {repository} {branch}",
  "session.githubFailure.files": "막은 파일: {files}",
  ...keyed({
    workflows_off:
      'workflow 파일을 push하려면 Werft에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 합니다. 워크스페이스 어드민에게 에이전트 GitHub 설정에서 켜 달라고 요청하세요.',
    workflows_ceiling_off:
      'workflow 파일을 push하려면 워크스페이스 GitHub 상한에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 합니다. 이 상한은 워크스페이스 어드민만 바꿀 수 있으니 그분들에게 요청하세요.',
    workflows_both_off:
      'workflow 파일을 push하려면 워크스페이스 GitHub 상한과 에이전트 GitHub 설정에서 "workflow 파일 수정과 CI 결과 보기"를 둘 다 켜야 합니다. 워크스페이스 어드민에게 상한부터 켜 달라고 요청하세요.',
    workflows_permission_missing:
      "workflow 파일을 push하려면 GitHub App에 Workflows 권한이 필요합니다. 워크스페이스 어드민에게 요청하세요.",
    workflows_refused:
      "workflow 파일을 push하려면 Workflows 권한이 필요합니다. 워크스페이스 어드민에게 에이전트 GitHub 설정과 GitHub App 권한을 확인해 달라고 요청하세요.",
    default_branch:
      "기본 브랜치에는 바로 push하지 않습니다. 에이전트에게 작업 브랜치로 push하고 PR을 열어 달라고 요청하세요.",
    non_fast_forward:
      "원격 브랜치가 앞서 있어서 덮어쓰지 않았습니다. 에이전트에게 원격 변경을 받아 온 뒤 다시 push해 달라고 요청하세요.",
    repository_not_allowed:
      "이 에이전트는 이 저장소에 push할 수 없습니다. 에이전트 관리자에게 에이전트 GitHub 설정에서 저장소와 push 허용을 확인해 달라고 요청하세요.",
    attribution_mismatch:
      "새 commit의 작성자가 이 세션의 commit에 있어야 할 표기와 다릅니다. 에이전트에게 작성자를 바로잡아 commit을 다시 만들고 push해 달라고 요청하세요. 저장소의 브랜치에 이미 있는 commit은 그대로 두어도 됩니다.",
    uncommitted_changes:
      "commit하지 않은 변경이 남아 있었습니다. 에이전트에게 commit한 뒤 다시 push해 달라고 요청하세요.",
    internal_registry_address:
      "lock 파일에 이 설치 안에서만 쓰는 패키지 주소가 들어 있습니다. 에이전트에게 공개 주소로 되돌린 뒤 다시 push해 달라고 요청하세요.",
    secret_found:
      "commit에 비밀 값으로 보이는 것이나 에이전트가 읽을 수 없는 파일이 들어 있어 push하지 않았습니다. 에이전트에게 commit에서 빼고 다시 push해 달라고 요청하세요. 이름 때문에 막은 파일은 저장소에 이미 있던 것을 옮기거나 권한만 바꿨어도 막습니다. 필요하면 사람이 직접 push할 수 있습니다.",
    secret_check_unfinished:
      "commit에 비밀 값이 있는지 확인을 끝내지 못해 push하지 않았습니다. 에이전트에게 다시 push해 달라고 요청하세요.",
    unrelated_history:
      "작업의 이력이 이 저장소와 이어지지 않아 다른 저장소의 것일 수 있습니다. 에이전트에게 어느 저장소의 작업인지 확인해 달라고 요청하세요.",
    remote_rejected:
      "GitHub가 push를 받지 않았습니다. 저장소가 보관(archived) 상태가 아닌지, 브랜치 규칙이 push를 허용하는지, GitHub App에 쓰기 권한이 있는지 확인하세요.",
    github_refused:
      "GitHub 설정이 허용하지 않습니다. 에이전트 관리자에게 에이전트 GitHub 설정과 GitHub App을 확인해 달라고 요청하세요.",
    github_disabled:
      "에이전트 설정에서 GitHub가 꺼져 있습니다. 에이전트 관리자에게 켜 달라고 요청하세요.",
    over_workspace_ceiling:
      "워크스페이스 GitHub 상한이 허용하지 않습니다. 워크스페이스 어드민에게 상한을 확인해 달라고 요청하세요.",
    superseded_by_turn:
      "답을 기다리는 사이 다른 요청이 들어와, 변경이 섞이지 않게 취소했습니다. 아직 필요하면 다시 요청하세요.",
    session_closed:
      "세션이 먼저 닫혔습니다. 아직 필요하면 새 세션에서 요청하세요.",
    rejected_before:
      "같은 commit을 이 브랜치로 보내는 요청은 이미 거절됐습니다. 에이전트에게 commit을 바꾸거나 다른 브랜치를 써 달라고 요청하세요.",
    request_open:
      "같은 브랜치로 보내는 앞선 요청이 아직 끝나지 않았습니다. 끝난 뒤 다시 요청하세요.",
    agent_deleted: "에이전트가 삭제됐습니다.",
    head_moved:
      "브랜치가 push한 commit을 가리키지 않아 PR을 기록하지 않았습니다. GitHub에서 브랜치를 확인하세요.",
    closed_unrecorded:
      "기록하기 전에 PR이 닫혔거나 머지됐습니다. GitHub에서 확인하세요.",
    duplicate_pull_request:
      "맞는 PR이 둘 이상이라 고르지 않았습니다. GitHub에서 확인하세요.",
    base_not_found:
      "PR을 합치라고 한 브랜치가 저장소에 없어 열지 않았습니다. 저장소에 있는 브랜치로 다시 요청하세요.",
    base_differs:
      "이 작업의 PR이 이미 다른 브랜치로 열려 있어, 말한 브랜치로는 열지 않았습니다. GitHub에서 합칠 브랜치를 바꾸거나, 그 PR을 닫고 다시 요청하세요.",
    not_saved:
      "작업이 끝난 때의 상태가 저장되지 않아 보낼 것이 없었습니다. 에이전트에게 다시 push해 달라고 요청하세요.",
    settings_changed:
      "요청한 뒤 저장소 설정이 바뀌었습니다. 에이전트에게 다시 해 달라고 요청하세요.",
    no_connection:
      "이 저장소에 쓸 수 있는 GitHub 연결이 없습니다. 워크스페이스 어드민에게 연결을 확인해 달라고 요청하세요.",
    not_confirmed:
      "끝났는지 확인하지 못했습니다. GitHub에서 확인하고, 없으면 다시 요청하세요.",
    unknown:
      "진행하다 실패했고 원인은 확인하지 못했습니다. 에이전트에게 다시 해 달라고 요청하고, 계속 실패하면 워크스페이스 어드민에게 알리세요.",
  }),
};

export const githubFailuresEn: Messages = {
  "session.event.githubFailed.push_failed":
    "Could not push {repository} {branch}",
  "session.event.githubFailed.push_cancelled":
    "Ended without a push: {repository} {branch}",
  "session.event.githubFailed.pr_failed":
    "Could not open a PR: {repository} {branch}",
  "session.event.githubFailed.pr_closed":
    "The PR was already closed: {repository} {branch}",
  "session.event.githubFailed.pr_uncertain":
    "Could not confirm whether a PR was opened: {repository} {branch}",
  "session.githubFailure.files": "Files: {files}",
  ...keyed(GITHUB_FAILURE_WORDS.en),
};

export const githubFailuresJa: Messages = {
  "session.event.githubFailed.push_failed":
    "pushできませんでした: {repository} {branch}",
  "session.event.githubFailed.push_cancelled":
    "pushせずに終了しました: {repository} {branch}",
  "session.event.githubFailed.pr_failed":
    "PRを作成できませんでした: {repository} {branch}",
  "session.event.githubFailed.pr_closed":
    "PRはすでにクローズされています: {repository} {branch}",
  "session.event.githubFailed.pr_uncertain":
    "PRが作成されたか確認できませんでした: {repository} {branch}",
  "session.githubFailure.files": "止めたファイル: {files}",
  ...keyed(GITHUB_FAILURE_WORDS.ja),
};
