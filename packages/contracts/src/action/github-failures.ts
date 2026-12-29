import type { UserLocale } from "../access-control/auth.ts";
import type {
  PushIntentRefusal,
  PushRefusal,
  RetiredPushRefusal,
  WorkflowsPushReason,
} from "../api/push-request.ts";

/*
 * Why a push or a pull request the platform makes after a turn did not
 * happen, in words for the person who asked for the change. The console's
 * conversation and outputs, and the Slack thread, all say these. They name no
 * repository, person or commit: what is told beside them is the platform's.
 *
 * Kept free of zod, as present-turn-event.ts.
 */

export type GitHubFailureWhy =
  | WorkflowsPushReason
  | Extract<
      PushRefusal | RetiredPushRefusal,
      | "default_branch"
      | "non_fast_forward"
      | "repository_not_allowed"
      | "attribution_mismatch"
      | "internal_registry_address"
      | "secret_found"
      | "secret_check_unfinished"
      | "unrelated_history"
      | "remote_rejected"
      | "github_refused"
    >
  | Extract<
      PushIntentRefusal,
      | "uncommitted_changes"
      | "github_disabled"
      | "over_workspace_ceiling"
      | "superseded_by_turn"
      | "session_closed"
      | "rejected_before"
      | "request_open"
    >
  | "agent_deleted"
  | "session_stopped"
  | "head_moved"
  | "closed_unrecorded"
  | "duplicate_pull_request"
  | "base_not_found"
  | "base_differs"
  | "not_saved"
  | "settings_changed"
  | "no_connection"
  | "not_confirmed"
  | "unknown";

/** Codes that say the same to a person as another. */
const SAME_WHY: Record<string, GitHubFailureWhy> = {
  turn_ended_without_checkpoint: "not_saved",
  turn_finalized_without_pin: "not_saved",
  checkpoint_unavailable: "not_saved",
  pinned_source_invalid: "not_saved",
  source_missing: "not_saved",
  catalog_changed: "settings_changed",
  no_push_credential: "no_connection",
  no_forge: "no_connection",
  github_settings_unsupported: "github_refused",
  lease_expired: "not_confirmed",
  lookup_failed: "not_confirmed",
};

const EN: Record<GitHubFailureWhy, string> = {
  workflows_off:
    'Pushing a workflow file needs "Edit workflow files and see CI results" turned on in Werft. Ask a workspace owner to turn it on in the agent\'s GitHub settings.',
  workflows_ceiling_off:
    'Pushing a workflow file needs "Edit workflow files and see CI results" turned on in the workspace GitHub ceiling. Only a workspace owner can change the ceiling, so ask one of them.',
  workflows_both_off:
    'Pushing a workflow file needs "Edit workflow files and see CI results" turned on in both the workspace GitHub ceiling and the agent\'s GitHub settings. Ask a workspace owner to turn the ceiling on first.',
  workflows_permission_missing:
    "Pushing a workflow file needs the Workflows permission on the GitHub App. Ask a workspace owner for it.",
  workflows_refused:
    "Pushing a workflow file needs the Workflows permission. Ask a workspace owner to check the agent's GitHub settings and the GitHub App's permissions.",
  default_branch:
    "Werft does not push straight to the default branch. Ask the agent to push a work branch and open a pull request.",
  non_fast_forward:
    "The remote branch is ahead, so it was not overwritten. Ask the agent to bring in the remote changes and push again.",
  repository_not_allowed:
    "This agent cannot push to this repository. Ask a person who manages the agent to check the repository and its push setting in the agent's GitHub settings.",
  attribution_mismatch:
    "A new commit does not carry the author this session's commits must have. Ask the agent to make its commits again with the right author and push again. Commits already on a branch of the repository are fine as they are.",
  uncommitted_changes:
    "There were changes that were not committed. Ask the agent to commit them and push again.",
  internal_registry_address:
    "A lockfile holds a package address that only works inside this installation. Ask the agent to put the public address back and push again.",
  secret_found:
    "A commit holds what looks like a secret, or a file agents may not read, so nothing was pushed. Ask the agent to take it out of the commits and push again. If it is only a placeholder, ask for it to be written as <your-token>. A file kept out by its name is kept out even when it was already in the repository and was only moved or had its permissions changed. If it is needed, a person can push it themselves.",
  secret_check_unfinished:
    "The check for secrets in the commits did not finish, so nothing was pushed. Ask the agent to push again.",
  unrelated_history:
    "The work shares no history with this repository, so it may belong to another one. Ask the agent to check which repository it is for.",
  remote_rejected:
    "GitHub did not take the push. Check that the repository is not archived, that its branch rules allow the push, and that the GitHub App may write to it.",
  github_refused:
    "The GitHub settings do not allow it. Ask a person who manages the agent to check the agent's GitHub settings and the GitHub App.",
  github_disabled:
    "GitHub is off in the agent's settings. Ask a person who manages the agent to turn it on.",
  over_workspace_ceiling:
    "The workspace GitHub ceiling does not allow it. Ask a workspace owner to check the ceiling.",
  superseded_by_turn:
    "Another request came in while this one waited for an answer, so it was cancelled to keep their changes apart. Ask again if you still need it.",
  session_closed:
    "The session was closed first. Ask again in a new session if you still need it.",
  rejected_before:
    "The same commit was already turned down for this branch. Ask the agent to change the commit or use another branch.",
  request_open:
    "An earlier request to the same branch has not ended yet. Ask again once it has.",
  agent_deleted: "The agent was deleted.",
  session_stopped:
    "The session is stopped, so nothing was written to GitHub. If you still need it once the session can be used again, ask again.",
  head_moved:
    "The branch no longer points at the pushed commit, so no pull request was recorded. Check the branch on GitHub.",
  closed_unrecorded:
    "The pull request was closed or merged before it could be recorded. Check it on GitHub.",
  duplicate_pull_request:
    "More than one pull request matches, so none was chosen. Check them on GitHub.",
  base_not_found:
    "The branch the pull request was to merge into is not in the repository, so it was not opened. Ask again with a branch that is there.",
  base_differs:
    "A pull request of this work is already open into another branch, so none was opened into the one asked for. Change where it merges on GitHub, or close it and ask again.",
  not_saved:
    "The state the work ended in was not saved, so there was nothing to send. Ask the agent to push again.",
  settings_changed:
    "The repository's settings changed after the request. Ask the agent to try again.",
  no_connection:
    "Werft has no working GitHub connection to this repository. Ask a workspace owner to check it.",
  not_confirmed:
    "It could not be confirmed whether it finished. Check GitHub, and ask again if it is not there.",
  unknown:
    "It failed on the way and the cause was not found. Ask the agent to try again, and tell a workspace owner if it keeps failing.",
};

const JA: Record<GitHubFailureWhy, string> = {
  workflows_off:
    "workflowファイルをpushするには、Werftで「ワークフローファイルの変更と CI 結果の確認」をオンにする必要があります。ワークスペースオーナーに、エージェントのGitHub設定でオンにするよう依頼してください。",
  workflows_ceiling_off:
    "workflowファイルをpushするには、ワークスペースのGitHub上限で「ワークフローファイルの変更と CI 結果の確認」をオンにする必要があります。この上限を変えられるのはワークスペースオーナーだけなので、依頼してください。",
  workflows_both_off:
    "workflowファイルをpushするには、ワークスペースのGitHub上限とエージェントのGitHub設定の両方で「ワークフローファイルの変更と CI 結果の確認」をオンにする必要があります。ワークスペースオーナーに、まず上限をオンにするよう依頼してください。",
  workflows_permission_missing:
    "workflowファイルをpushするには、GitHub AppにWorkflows権限が必要です。ワークスペースオーナーに依頼してください。",
  workflows_refused:
    "workflowファイルをpushするには、Workflows権限が必要です。ワークスペースオーナーに、エージェントのGitHub設定とGitHub Appの権限を確認するよう依頼してください。",
  default_branch:
    "デフォルトブランチには直接pushしません。エージェントに、作業ブランチへpushしてPRを作成するよう依頼してください。",
  non_fast_forward:
    "リモートブランチが先に進んでいるため、上書きしませんでした。エージェントに、リモートの変更を取り込んでからもう一度pushするよう依頼してください。",
  repository_not_allowed:
    "このエージェントはこのリポジトリにpushできません。エージェントの管理者に、エージェントのGitHub設定でリポジトリとpushの許可を確認するよう依頼してください。",
  attribution_mismatch:
    "新しいcommitの作成者が、このセッションのcommitに必要な表記と違います。エージェントに、正しい作成者でcommitを作り直してもう一度pushするよう依頼してください。リポジトリのブランチにすでにあるcommitはそのままで問題ありません。",
  uncommitted_changes:
    "commitしていない変更が残っていました。エージェントに、commitしてからもう一度pushするよう依頼してください。",
  internal_registry_address:
    "lockファイルに、この環境の中でしか使えないパッケージのアドレスが入っています。エージェントに、公開アドレスへ戻してもう一度pushするよう依頼してください。",
  secret_found:
    "commitにシークレットと思われる値、またはエージェントが読めないファイルが入っているため、pushしませんでした。エージェントに、commitから取り除いてもう一度pushするよう依頼してください。見本の値なら、<your-token>のように書くよう依頼してください。名前が理由で止めたファイルは、すでにリポジトリにあったものを移動したり権限を変えたりしただけでも止めます。必要な場合は、人が直接pushできます。",
  secret_check_unfinished:
    "commitにシークレットがないかの確認が終わらなかったため、pushしませんでした。エージェントに、もう一度pushするよう依頼してください。",
  unrelated_history:
    "作業内容の履歴がこのリポジトリとつながっていないため、別のリポジトリのものかもしれません。エージェントに、どのリポジトリの作業か確認するよう依頼してください。",
  remote_rejected:
    "GitHubがpushを受け付けませんでした。リポジトリがアーカイブされていないか、ブランチのルールがpushを許可しているか、GitHub Appに書き込み権限があるかを確認してください。",
  github_refused:
    "GitHubの設定で許可されていません。エージェントの管理者に、エージェントのGitHub設定とGitHub Appを確認するよう依頼してください。",
  github_disabled:
    "エージェントの設定でGitHubがオフになっています。エージェントの管理者に、オンにするよう依頼してください。",
  over_workspace_ceiling:
    "ワークスペースのGitHub上限で許可されていません。ワークスペースオーナーに、上限を確認するよう依頼してください。",
  superseded_by_turn:
    "回答を待つ間に別の依頼が入ったため、変更が混ざらないように取り消しました。まだ必要な場合は、もう一度依頼してください。",
  session_closed:
    "先にセッションが閉じられました。まだ必要な場合は、新しいセッションで依頼してください。",
  rejected_before:
    "同じcommitをこのブランチへ送る依頼は、すでに却下されています。エージェントに、commitを変えるか別のブランチを使うよう依頼してください。",
  request_open:
    "同じブランチへの前の依頼がまだ終わっていません。終わってからもう一度依頼してください。",
  agent_deleted: "エージェントが削除されました。",
  session_stopped:
    "セッションが停止しているため、GitHub には書き込みませんでした。セッションを再び使えるようになったあとも必要なら、もう一度依頼してください。",
  head_moved:
    "ブランチがpushしたcommitを指していないため、PRを記録しませんでした。GitHubでブランチを確認してください。",
  closed_unrecorded:
    "記録する前にPRがクローズまたはマージされました。GitHubで確認してください。",
  duplicate_pull_request:
    "当てはまるPRが複数あるため、選びませんでした。GitHubで確認してください。",
  base_not_found:
    "PRのマージ先に指定されたブランチがリポジトリにないため、PRを作成しませんでした。リポジトリにあるブランチを指定して、もう一度依頼してください。",
  base_differs:
    "この作業のPRがすでに別のブランチ向けに開いているため、指定されたブランチ向けには作成しませんでした。GitHubでマージ先を変えるか、そのPRを閉じてからもう一度依頼してください。",
  not_saved:
    "作業が終わった時点の状態が保存されず、送るものがありませんでした。エージェントに、もう一度pushするよう依頼してください。",
  settings_changed:
    "依頼の後にリポジトリの設定が変わりました。エージェントに、もう一度試すよう依頼してください。",
  no_connection:
    "このリポジトリに使えるGitHub接続がありません。ワークスペースオーナーに、接続を確認するよう依頼してください。",
  not_confirmed:
    "終わったかどうかを確認できませんでした。GitHubを確認し、なければもう一度依頼してください。",
  unknown:
    "途中で失敗し、原因は分かっていません。エージェントにもう一度試すよう依頼し、続く場合はワークスペースオーナーに知らせてください。",
};

/** Korean is each surface's own: the console and Slack end sentences apart. */
export const GITHUB_FAILURE_WORDS: Record<
  Exclude<UserLocale, "ko">,
  Record<GitHubFailureWhy, string>
> = { en: EN, ja: JA };

/**
 * What a refusal, or a pull request stage's error, tells a person. A code
 * with no words of its own is `unknown`: a cause nobody checked is not named.
 */
export function githubFailureWhy(
  code: string | null | undefined,
): GitHubFailureWhy {
  if (code == null) return "unknown";
  if (Object.hasOwn(EN, code)) return code as GitHubFailureWhy;
  return Object.hasOwn(SAME_WHY, code)
    ? (SAME_WHY[code] as GitHubFailureWhy)
    : "unknown";
}
