// The agent detail's GitHub tab. Kept apart from
// github.ts, which the workspace connection screen owns.
export const agentGitHubKo = {
  "agentGitHub.turnOn": "GitHub 연결",
  "agentGitHub.disableRow": "연결 해제",
  "agentGitHub.addSubmit": "추가",
  "agentGitHub.table.repository": "저장소",
  "agentGitHub.table.use": "사용",
  "agentGitHub.table.workflow": "workflow",
  "agentGitHub.table.ref": "ref",
  "agentGitHub.table.remove": "빼기",
  "agentGitHub.table.did": "한 일",
  "agentGitHub.table.at": "시각",
  "agentGitHub.section.repositories": "저장소",
  "agentGitHub.section.allowlist": "실행 가능한 workflow",
  "agentGitHub.section.activity": "최근 기록",
  "agentGitHub.state.on": "연결됨",
  "agentGitHub.state.off": "연결 안 됨",
  "agentGitHub.status.app": "GitHub App {name}",
  "agentGitHub.status.repositories": "저장소 {count}개",
  "agentGitHub.status.repositoriesLegacy": "저장소: 지금 설정대로",
  "agentGitHub.on": "켬",
  "agentGitHub.off": "끔",
  "agentGitHub.enabledHint":
    "해제하면 하던 세션의 GitHub 요청도 바로 거절됩니다. 저장소와 기능 설정은 남습니다.",
  "agentGitHub.disableTitle": "GitHub 연결을 해제할까요?",
  "agentGitHub.disableBody":
    "끝나지 않은 세션도 다음 GitHub 요청부터 거절됩니다. clone, push, PR, 워크플로 실행이 모두 멈춥니다.",
  "agentGitHub.disableConfirm": "끄기",
  "agentGitHub.enabledOn": "GitHub를 연결했습니다.",
  "agentGitHub.enabledOff": "GitHub 연결을 해제했습니다.",
  "agentGitHub.offNote":
    "GitHub 연결이 해제되어 아래 설정은 읽기만 할 수 있습니다.",
  "agentGitHub.saved": "GitHub 설정을 저장했습니다.",
  "agentGitHub.legacy":
    "이 에이전트에는 저장한 GitHub 설정이 아직 없습니다. 그동안은 지금 설정의 GitHub 값(없으면 워크스페이스가 허용하는 저장소 전체)으로 동작하고, 아래에서 하나라도 바꾸면 이후 세션부터 아래 설정을 씁니다.",
  "agentGitHub.repositoriesHint":
    "끈 저장소는 하던 세션에서도 바로 쓸 수 없습니다.",
  "agentGitHub.repositoriesNone": "이 App이 닿는 저장소가 없습니다.",
  "agentGitHub.repositoriesNoneNext":
    "워크스페이스 GitHub 설정에서 App 설치를 확인하세요.",
  "agentGitHub.askAdmin": "오너에게 요청하세요.",
  "agentGitHub.unavailable.noApp":
    "GitHub가 아직 연결되지 않았습니다. 오너에게 요청하세요.",
  "agentGitHub.unavailable.noInstallation":
    "GitHub App이 아직 어디에도 설치되지 않았습니다. 오너에게 요청하세요.",
  "agentGitHub.unavailable.github":
    "GitHub에서 저장소를 받지 못했습니다. 잠시 뒤 다시 시도하고, 계속되면 오너에게 요청하세요.",
  "agentGitHub.unavailable.suspended":
    "GitHub App의 설치가 GitHub에서 중지됐습니다. 오너에게 요청하세요.",
  "agentGitHub.ceilingUnset":
    "이 워크스페이스에는 아직 저장소 범위가 정해지지 않았습니다. 저장하면 기본 허용 목록(GitHub App이 닿는 저장소)이 적용됩니다.",
  "agentGitHub.repositoryToggle": "{name} 사용",
  "agentGitHub.repositoryOpen": "GitHub에서 {name} 열기",
  "agentGitHub.private": "비공개",
  "agentGitHub.repositoryRefused": "저장소를 바꾸지 못했습니다: {reason}",
  "agentGitHub.repositoryReason.repository_not_allowed":
    "워크스페이스가 허용한 저장소 범위 밖입니다.",
  "agentGitHub.repositoryReason.app_required":
    "PAT로 연결된 저장소라 권한을 좁힐 수 없습니다. GitHub App으로 옮겨야 고를 수 있습니다.",
  "agentGitHub.repositoryNameTaken.before":
    "전에 쓰던 저장소입니다. GitHub에서 이 이름은 이제 다른 저장소가 씁니다.",
  "agentGitHub.repositoryNameTaken.now":
    "GitHub에서 지금 이 이름을 쓰는 저장소입니다. 켜면 전에 쓰던 저장소를 이 저장소로 바꿉니다.",
  "agentGitHub.replaceTitle": "이 저장소로 바꿔 쓸까요?",
  "agentGitHub.replaceBody":
    "GitHub에서 이 이름을 쓰는 저장소가 전과 다릅니다. 바꾸면 이 에이전트는 새 저장소에서 일합니다. GitHub App으로 전의 저장소를 볼 수 없으면 모든 에이전트에서 빠지고, 다시 필요하면 에이전트마다 GitHub 설정에서 켜야 합니다.",
  "agentGitHub.replaceConfirm": "바꿔 쓰기",
  "agentGitHub.repositoryRenamed":
    "GitHub에서 이 저장소의 지금 이름은 {name}입니다.",
  "agentGitHub.renameTitle": "GitHub의 지금 이름으로 바꿀까요?",
  "agentGitHub.renameBody":
    "저장소는 그대로이고 이름만 바뀝니다. 이 저장소를 쓰는 모든 에이전트에 적용됩니다.",
  "agentGitHub.renameTaken":
    "이 이름으로 등록된 다른 저장소도 GitHub의 지금 이름으로 바뀝니다. GitHub App으로 그 저장소를 볼 수 없으면 모든 에이전트에서 빠지고, 다시 필요하면 에이전트마다 GitHub 설정에서 켜야 합니다.",
  "agentGitHub.renameRemoves":
    "전의 저장소는 모든 에이전트에서 빠지고, 다시 필요하면 에이전트마다 GitHub 설정에서 켜야 합니다.",
  "agentGitHub.renameConfirm": "지금 이름으로 바꾸기",
  "agentGitHub.repositoriesFoot":
    "목록에 없으면 GitHub에서 App 설치에 더하세요.",
  "agentGitHub.permissionsHint":
    "켠 것은 다음 턴부터, 끈 것은 바로 적용됩니다.",
  "agentGitHub.base": "PR 작성·수정",
  "agentGitHub.baseHint": "브랜치를 push하고 PR을 열고 코멘트를 답니다.",
  "agentGitHub.baseState": "항상 켬",
  "agentGitHub.feature.review": "PR 리뷰 승인",
  "agentGitHub.feature.reviewHint":
    "리뷰용 App으로 사람 대신 PR을 승인합니다. 켤 때 한 번 더 묻습니다.",
  "agentGitHub.feature.merge": "PR 병합",
  "agentGitHub.feature.mergeHint":
    "사람이 부탁한 PR을 병합합니다. 다른 사람이나 다른 세션이 연 PR도 됩니다. 켤 때 한 번 더 묻습니다.",
  "agentGitHub.feature.actions": "workflow 실행",
  "agentGitHub.feature.actionsHint":
    "아래에 고른 workflow만 실행하고, 다시 돌리고, 취소합니다. push와 PR로 도는 CI는 이 스위치와 상관없이 GitHub가 돌립니다.",
  "agentGitHub.feature.workflows": "workflow 수정·CI 조회",
  "agentGitHub.feature.workflowsHint":
    ".github/workflows 아래 파일을 바꾼 commit도 push하고, 세션 저장소의 CI 결과를 읽습니다.",
  "agentGitHub.turnOnFeature": "켜기",
  "agentGitHub.confirm.review.title": "리뷰 승인을 켤까요?",
  "agentGitHub.confirm.review.body":
    "에이전트가 사람 대신 PR을 승인합니다. 저장소 규칙과 App 권한에 따라 이 승인이 병합에 필요한 승인으로 셀 수 있습니다.",
  "agentGitHub.confirm.merge.title": "PR 병합을 켤까요?",
  "agentGitHub.confirm.merge.body":
    "에이전트가 부탁받은 PR을 병합합니다. 누가 연 PR이든 됩니다. 필요한 검사와 리뷰는 저장소의 규칙이 정합니다. 규칙이 없는 저장소에서는 검사나 리뷰를 기다리지 않고 병합합니다.",
  "agentGitHub.confirm.actionsOff.title": "workflow 실행을 끌까요?",
  "agentGitHub.confirm.actionsOff.body":
    "실행 가능한 workflow {count}개도 목록에서 지워집니다. 다시 켜면 새로 골라야 합니다.",
  "agentGitHub.push.blocked":
    "이 에이전트의 push는 모든 저장소에서 막혀 있습니다.",
  "agentGitHub.push.reason.approval_retired":
    "push마다 사람의 승인을 받도록 설정했던 에이전트입니다. 이제 그 승인 절차가 없어 push가 막혔습니다.",
  "agentGitHub.push.reason.set_to_deny":
    "에이전트를 관리하던 사람이 push를 막도록 설정했습니다.",
  "agentGitHub.push.reason.unknown": "막힌 까닭은 확인할 수 없습니다.",
  "agentGitHub.push.who": "에이전트 관리자와 오너가 풀 수 있습니다.",
  "agentGitHub.push.turnOnFirst":
    "에이전트 관리자와 오너가 풀 수 있습니다. 먼저 이 에이전트의 GitHub를 켜세요.",
  "agentGitHub.push.ask":
    "에이전트 관리자와 오너만 풀 수 있습니다. 풀려면 에이전트 관리자에게 부탁하세요: {names}",
  "agentGitHub.push.askUnnamed":
    "에이전트 관리자와 오너만 풀 수 있습니다. 풀려면 이 사람들에게 부탁하세요.",
  "agentGitHub.push.blockedState": "push 막힘",
  "agentGitHub.push.unblock": "막음 풀기",
  "agentGitHub.push.unblockTitle": "push 막음을 풀까요?",
  "agentGitHub.push.unblockBody":
    "풀면 에이전트가 사람의 승인 없이 켜 둔 저장소의 어느 브랜치로든 push합니다. 이 화면에서는 다시 막을 수 없습니다. 막으려면 GitHub의 저장소 규칙이나 이 화면의 저장소 스위치를 쓰세요.",
  "agentGitHub.push.unblocked": "push 막음을 풀었습니다.",
  "agentGitHub.featureReason.app_permission_missing":
    "App에 이 권한이 없습니다.",
  "agentGitHub.appPermissionNext":
    "GitHub App 설정에서 더한 뒤 설치를 다시 승인하세요.",
  "agentGitHub.featureReason.over_workspace_ceiling":
    "워크스페이스에서 꺼 두었습니다.",
  "agentGitHub.featureReason.no_reviewer_app": "리뷰용 App이 없습니다.",
  "agentGitHub.featureReason.github_host_unsupported":
    "고른 저장소가 모두 GitHub Enterprise에 있어 기본 작업만 할 수 있습니다.",
  "agentGitHub.settingsLink": "워크스페이스의 {menu.github} 설정",
  "agentGitHub.appNotInstalled": "App 미설치",
  "agentGitHub.reviewerNotInstalled":
    "리뷰용 App이 설치되지 않은 저장소: {repositories}. 그 저장소의 리뷰는 GitHub가 거절합니다.",
  "agentGitHub.workflowsActions":
    "두 workflow 스위치를 같이 켜면, 에이전트가 실행할 수 있는 workflow의 파일을 자기 브랜치에서 고칠 수 있습니다. 그 브랜치가 병합되면 고친 파일이 실행 대상이 됩니다.",
  "agentGitHub.ceilingNote": "고를 수 있는 범위는 워크스페이스가 정합니다.",
  "agentGitHub.allowlistHint":
    "이 목록의 workflow만 실행하거나 다시 실행합니다. 목록 밖의 실행은 거절합니다.",
  "agentGitHub.allowlistEmpty": "목록에 없는 workflow는 실행하지 않습니다.",
  "agentGitHub.refDefault": "기본 브랜치만",
  "agentGitHub.refPattern": "ref 패턴 {ref}",
  "agentGitHub.remove": "빼기",
  "agentGitHub.removeLabel": "{workflow} 빼기",
  "agentGitHub.workflow": "workflow 파일",
  "agentGitHub.ref": "ref 패턴 (선택)",
  "agentGitHub.refHint": "비우면 기본 브랜치만. * 는 / 를 넘지 않습니다.",
  "agentGitHub.add": "workflow 추가",
  "agentGitHub.workflowInvalid":
    "release.yml처럼 .yml이나 .yaml로 끝나는 파일 이름만 넣으세요. 경로는 받지 않습니다.",
  "agentGitHub.refAgent":
    "agent/ 브랜치는 에이전트가 내용을 정하므로 실행 대상이 될 수 없습니다.",
  "agentGitHub.refInvalid": "ref 패턴은 255자 이하로 넣으세요.",
  "agentGitHub.duplicate": "이미 목록에 있는 항목입니다.",
  "agentGitHub.full": "목록은 32개까지입니다.",
  "agentGitHub.allowlistNote":
    "push나 pull_request로 자동 실행되는 workflow는 막지 않습니다. 저장소의 Actions 설정을 따릅니다. 목록에 넣는 workflow는 입력값으로 실행할 코드나 checkout ref를 고르지 않아야 합니다.",
  "agentGitHub.activityHint": "볼 수 있는 세션의 기록만 보입니다.",
  "agentGitHub.activityEmpty": "아직 GitHub 기록이 없습니다.",
  "agentGitHub.activity.set_agent_github.on": "GitHub 연결",
  "agentGitHub.activity.set_agent_github.off": "GitHub 연결 해제",
  "agentGitHub.activity.set_agent_github.settings": "GitHub 설정 저장",
  "agentGitHub.activity.set_agent_github.managing_team":
    "담당 팀이 바뀌어 저장소를 끊음",
  "agentGitHub.activity.save_agent_settings":
    "에이전트 설정 저장(GitHub 설정이 바뀜)",
  "agentGitHub.activity.create_agent_release":
    "에이전트 설정 저장(GitHub 설정이 바뀜)",
  "agentGitHub.activity.activate_agent": "저장한 설정 적용(GitHub 설정이 바뀜)",
  "agentGitHub.activity.mint_github_token": "토큰 발급",
  "agentGitHub.activity.mint_github_token.failed": "토큰 거절",
  "agentGitHub.activity.dispatch_workflow": "워크플로 실행",
  "agentGitHub.activity.dispatch_workflow.failed": "워크플로 실행 거절",
  "agentGitHub.activity.rerun_workflow": "워크플로 다시 실행",
  "agentGitHub.activity.rerun_workflow.failed": "다시 실행 거절",
  "agentGitHub.activity.review_pull_request": "리뷰",
  "agentGitHub.activity.review_pull_request.failed": "리뷰 거절",
  "agentGitHub.activity.session": "세션",
  "agentGitHub.activity.settings": "설정 {settings}",
  "agentGitHub.activity.byAdmin": "에이전트 관리자가 변경",
  "agentGitHub.purpose.clone": "clone",
  "agentGitHub.purpose.push": "push",
  "agentGitHub.purpose.pull_request": "PR",
  "agentGitHub.purpose.actions_read": "실행 조회",
  "agentGitHub.purpose.dispatch": "워크플로 실행",
  "agentGitHub.purpose.rerun": "다시 실행",
  "agentGitHub.purpose.review": "리뷰",
  "agentGitHub.purpose.outcome_refresh": "PR 상태 확인",
  "agentGitHub.purpose.merge": "PR 병합",
  "agentGitHub.purpose.pull_request_read": "PR 읽기",
  "agentGitHub.purpose.session": "세션의 GitHub 읽기",
  "agentGitHub.refusal.github_disabled": "GitHub 연결 안 됨",
  "agentGitHub.refusal.repository_not_allowed": "저장소 범위 밖",
  "agentGitHub.refusal.feature_off": "설정에서 꺼진 권한",
  "agentGitHub.refusal.over_workspace_ceiling": "워크스페이스 상한 밖",
  "agentGitHub.refusal.app_permission_missing": "App 권한 없음",
  "agentGitHub.refusal.no_reviewer_app": "리뷰용 App 없음",
  "agentGitHub.refusal.app_required": "GitHub App 필요",
  "agentGitHub.refusal.workflow_not_allowed": "허용 목록 밖",
  "agentGitHub.refusal.agent_ref_refused": "agent/ 브랜치 실행 거절",
  "agentGitHub.refusal.pushed_ref_refused":
    "에이전트가 push하거나 병합한 브랜치에서는 워크플로를 실행하지 않습니다. 실행이 필요하면 GitHub에서 직접 실행하세요.",
  "agentGitHub.refusal.run_ref_unprovable": "플랫폼이 실행하지 않은 run",
  "agentGitHub.refusal.actions_off":
    "이 에이전트는 workflow 직접 실행이 꺼져 있습니다. 에이전트 관리자나 오너가 에이전트 GitHub 설정에서 켤 수 있습니다.",
  "agentGitHub.refusal.github_settings_unsupported": "이 서버가 모르는 설정",
  "agentGitHub.refusal.github_host_unsupported": "GitHub Enterprise",
  "agentGitHub.refusal.repository_none": "저장소 없음",
  "agentGitHub.refusal.workflow_review_need_session_repository":
    "세션에 저장소가 없어 워크플로·리뷰 불가",
  "agentGitHub.refusal.ambiguous_app": "App 선택 필요",
  "agentGitHub.refusal.pinned_app_removed": "고정된 App 삭제됨",
  "agentGitHub.refusal.merge_off":
    "이 에이전트는 PR 병합이 꺼져 있습니다. 에이전트의 GitHub 설정과 {menu.workspaceSettings} > {menu.group.connections} > {menu.github}에서 모두 켜져 있어야 합니다.",
  "agentGitHub.refusal.review_off":
    "이 에이전트는 리뷰 승인이 꺼져 있습니다. 에이전트 관리자나 오너가 에이전트 GitHub 설정에서 켤 수 있습니다.",
  "agentGitHub.refusal.not_own_pull_request": "이 세션이 열지 않은 PR",
  "agentGitHub.refusal.agent_deleted": "삭제된 에이전트",
  "agentGitHub.refusal.mention_not_permitted":
    "GitHub 댓글을 쓴 사람에게 권한이 없음",
  "agentGitHub.refusal.mention_late":
    "GitHub 댓글로 병합을 부탁한 지 한 시간이 넘었고, 그 부탁으로 올린 것이 아닌 새 commit이 있거나 확인할 수 없음",
  "agentGitHub.refusal.mention_base_changed":
    "병합을 부탁한 GitHub 댓글을 읽었을 때와 PR의 대상 브랜치가 다르거나, 그때의 대상 브랜치를 알 수 없음",
  "agentGitHub.refusal.answers_comment_only":
    "GitHub에서 불려 일할 때는 부른 댓글에만 답함",
  "agentGitHub.refusal.session_stopped": "정지된 세션",
  "agentGitHub.refusalNext.ambiguous_app":
    "{menu.workspaceSettings} > {menu.group.connections} > {menu.github} > 저장소 관리에서 이 저장소를 맡을 App을 고르세요",
  "agentGitHub.refusalNext.pinned_app_removed":
    "{menu.workspaceSettings} > {menu.group.connections} > {menu.github} > 저장소 관리에서 이 저장소를 맡을 다른 App을 고르세요",
  "agentGitHub.saveRefused": "저장하지 못했습니다: {reason}",
  "agentGitHub.refused": "거절",
};

export const agentGitHubEn: Record<keyof typeof agentGitHubKo, string> = {
  "agentGitHub.turnOn": "Connect GitHub",
  "agentGitHub.disableRow": "Disconnect",
  "agentGitHub.addSubmit": "Add",
  "agentGitHub.table.repository": "Repository",
  "agentGitHub.table.use": "Use",
  "agentGitHub.table.workflow": "Workflow",
  "agentGitHub.table.ref": "Ref",
  "agentGitHub.table.remove": "Remove",
  "agentGitHub.table.did": "Action",
  "agentGitHub.table.at": "When",
  "agentGitHub.section.repositories": "Repositories",
  "agentGitHub.section.allowlist": "Allowed workflows",
  "agentGitHub.section.activity": "Recent activity",
  "agentGitHub.state.on": "Connected",
  "agentGitHub.state.off": "Not connected",
  "agentGitHub.status.app": "GitHub App {name}",
  "agentGitHub.status.repositories": "{count} repositories",
  "agentGitHub.status.repositoriesLegacy":
    "Repositories: as the current settings set",
  "agentGitHub.on": "On",
  "agentGitHub.off": "Off",
  "agentGitHub.enabledHint":
    "GitHub requests from running sessions are refused at once. The repository and feature settings stay.",
  "agentGitHub.disableTitle": "Disconnect GitHub?",
  "agentGitHub.disableBody":
    "Running sessions are refused from their next GitHub request. Clone, push, pull requests and workflow runs all stop.",
  "agentGitHub.disableConfirm": "Turn off",
  "agentGitHub.enabledOn": "GitHub is connected.",
  "agentGitHub.enabledOff": "GitHub is disconnected.",
  "agentGitHub.offNote":
    "GitHub is disconnected, so the settings below are read-only.",
  "agentGitHub.saved": "GitHub settings saved.",
  "agentGitHub.legacy":
    "This agent has no saved GitHub settings yet. It runs on the current settings' GitHub values (every repository the workspace allows, if none). Changing any of the settings below makes later sessions use them.",
  "agentGitHub.repositoriesHint":
    "One you turn off is refused in running sessions at once too.",
  "agentGitHub.repositoriesNone": "The App reaches no repositories.",
  "agentGitHub.repositoriesNoneNext":
    "Check its installation in the workspace GitHub settings.",
  "agentGitHub.askAdmin": "Ask an owner.",
  "agentGitHub.unavailable.noApp": "GitHub isn't connected yet. Ask an owner.",
  "agentGitHub.unavailable.noInstallation":
    "The GitHub App is not installed anywhere yet. Ask an owner.",
  "agentGitHub.unavailable.github":
    "Couldn't get the repositories from GitHub. Try again shortly, and ask an owner if it keeps happening.",
  "agentGitHub.unavailable.suspended":
    "The GitHub App's installation is suspended on GitHub. Ask an owner.",
  "agentGitHub.ceilingUnset":
    "This workspace has no repository scope yet. Saving applies the default allow list (the repositories the GitHub App reaches).",
  "agentGitHub.repositoryToggle": "Use {name}",
  "agentGitHub.repositoryOpen": "Open {name} on GitHub",
  "agentGitHub.private": "Private",
  "agentGitHub.repositoryRefused":
    "The repository could not be changed: {reason}",
  "agentGitHub.repositoryReason.repository_not_allowed":
    "Outside the repositories the workspace allows.",
  "agentGitHub.repositoryReason.app_required":
    "It connects with a PAT, which cannot be narrowed. Move it to a GitHub App to pick it.",
  "agentGitHub.repositoryNameTaken.before":
    "The repository used before. Another repository has this name on GitHub now.",
  "agentGitHub.repositoryNameTaken.now":
    "The repository that has this name on GitHub now. Turning it on replaces the one used before.",
  "agentGitHub.replaceTitle": "Use this repository instead?",
  "agentGitHub.replaceBody":
    "The repository with this name on GitHub is not the one used before. Once replaced, this agent works in the new one. If the GitHub App cannot see the earlier repository, it is removed from every agent, and each agent that needs it again turns it on in its own GitHub settings.",
  "agentGitHub.replaceConfirm": "Replace",
  "agentGitHub.repositoryRenamed":
    "This repository is named {name} on GitHub now.",
  "agentGitHub.renameTitle": "Use its current name on GitHub?",
  "agentGitHub.renameBody":
    "The repository stays the same and only its name changes, for every agent that uses it.",
  "agentGitHub.renameTaken":
    "Another repository registered under this name takes its current name on GitHub too. If the GitHub App cannot see that one, it is removed from every agent, and each agent that needs it again turns it on in its own GitHub settings.",
  "agentGitHub.renameRemoves":
    "The earlier repository is removed from every agent, and each agent that needs it again turns it on in its own GitHub settings.",
  "agentGitHub.renameConfirm": "Use current name",
  "agentGitHub.repositoriesFoot":
    "Missing one? Add it to the App's installation on GitHub.",
  "agentGitHub.permissionsHint":
    "What you turn on applies from the next turn, what you turn off at once.",
  "agentGitHub.base": "Create and update PRs",
  "agentGitHub.baseHint": "Pushes branches, opens PRs and comments.",
  "agentGitHub.baseState": "Always on",
  "agentGitHub.feature.review": "Approve PRs",
  "agentGitHub.feature.reviewHint":
    "Approves PRs in place of a person, with the reviewer App. Asks once more when turned on.",
  "agentGitHub.feature.merge": "Merge PRs",
  "agentGitHub.feature.mergeHint":
    "Merges a PR when a person asks for it, including one that another person or session opened. Asks once more when turned on.",
  "agentGitHub.feature.actions": "Run workflows",
  "agentGitHub.feature.actionsHint":
    "Runs, reruns and cancels only the workflows chosen below. GitHub runs CI on pushes and PRs whatever this switch says.",
  "agentGitHub.feature.workflows": "Edit workflows and read CI results",
  "agentGitHub.feature.workflowsHint":
    "Also pushes commits that change files under .github/workflows, and reads CI results of the session's repository.",
  "agentGitHub.turnOnFeature": "Turn on",
  "agentGitHub.confirm.review.title": "Turn on review approval?",
  "agentGitHub.confirm.review.body":
    "The agent approves PRs in place of a person. Depending on the repository's rules and the App's permissions, it may count as the approval a merge needs.",
  "agentGitHub.confirm.merge.title": "Turn on merging PRs?",
  "agentGitHub.confirm.merge.body":
    "The agent merges the PRs it is asked to merge, whoever opened them. The repository's rules decide on required checks and reviews. In a repository with no such rules it merges without waiting for a check or a review.",
  "agentGitHub.confirm.actionsOff.title": "Turn off running workflows?",
  "agentGitHub.confirm.actionsOff.body":
    "The list of workflows it can run ({count}) is cleared too. After turning it on again you choose them anew.",
  "agentGitHub.push.blocked":
    "This agent's pushes are blocked in every repository.",
  "agentGitHub.push.reason.approval_retired":
    "It was set to ask a person to approve every push. That approval no longer exists, so its pushes are blocked.",
  "agentGitHub.push.reason.set_to_deny":
    "Someone who managed the agent set its pushes to be blocked.",
  "agentGitHub.push.reason.unknown": "The reason for the block is not known.",
  "agentGitHub.push.who": "The agent's managers and owners can unblock them.",
  "agentGitHub.push.turnOnFirst":
    "The agent's managers and owners can unblock them. Turn on GitHub for this agent first.",
  "agentGitHub.push.ask":
    "Only the agent's managers and owners can unblock them. To unblock them, ask the agent's managers: {names}",
  "agentGitHub.push.askUnnamed":
    "Only the agent's managers and owners can unblock them. Ask one of them to do it.",
  "agentGitHub.push.blockedState": "Pushes blocked",
  "agentGitHub.push.unblock": "Unblock",
  "agentGitHub.push.unblockTitle": "Unblock pushes?",
  "agentGitHub.push.unblockBody":
    "The agent then pushes to any branch of the repositories turned on for it, without a person's approval. This screen cannot block it again. To block pushes, use the repository's rules on GitHub or the repository switches on this page.",
  "agentGitHub.push.unblocked": "Pushes are unblocked.",
  "agentGitHub.featureReason.app_permission_missing":
    "The App lacks this permission.",
  "agentGitHub.appPermissionNext":
    "Add it in the GitHub App's settings, then approve the installation again.",
  "agentGitHub.featureReason.over_workspace_ceiling":
    "Turned off for the workspace.",
  "agentGitHub.featureReason.no_reviewer_app": "There is no reviewer App.",
  "agentGitHub.featureReason.github_host_unsupported":
    "Every chosen repository is on GitHub Enterprise, which takes the default work only.",
  "agentGitHub.settingsLink": "Workspace {menu.github} settings",
  "agentGitHub.appNotInstalled": "App not installed",
  "agentGitHub.reviewerNotInstalled":
    "The reviewer App is not installed on: {repositories}. GitHub refuses reviews there.",
  "agentGitHub.workflowsActions":
    "With both workflow switches on, the agent can change the file of a workflow it can run on its own branch. Once that branch is merged, the changed file is what runs.",
  "agentGitHub.ceilingNote": "The workspace sets what can be chosen here.",
  "agentGitHub.allowlistHint":
    "Only workflows on this list run or rerun. Any other is refused.",
  "agentGitHub.allowlistEmpty": "No workflow outside the list runs.",
  "agentGitHub.refDefault": "Default branch only",
  "agentGitHub.refPattern": "ref pattern {ref}",
  "agentGitHub.remove": "Remove",
  "agentGitHub.removeLabel": "Remove {workflow}",
  "agentGitHub.workflow": "Workflow file",
  "agentGitHub.ref": "ref pattern (optional)",
  "agentGitHub.refHint": "Empty: the default branch only. * does not cross /.",
  "agentGitHub.add": "Add workflow",
  "agentGitHub.workflowInvalid":
    "Enter a file name ending in .yml or .yaml, such as release.yml. Paths are not taken.",
  "agentGitHub.refAgent":
    "agent/ branches hold what the agent wrote, so they never run.",
  "agentGitHub.refInvalid": "Keep the ref pattern to 255 characters.",
  "agentGitHub.duplicate": "That entry is already on the list.",
  "agentGitHub.full": "The list holds up to 32 entries.",
  "agentGitHub.allowlistNote":
    "Workflows that run on push or pull_request are not blocked; the repository's Actions settings decide. A workflow on this list must not let its inputs choose the code it runs or the ref it checks out.",
  "agentGitHub.activityHint": "Only records of sessions you can see are shown.",
  "agentGitHub.activityEmpty": "No GitHub activity yet.",
  "agentGitHub.activity.set_agent_github.on": "GitHub connected",
  "agentGitHub.activity.set_agent_github.off": "GitHub disconnected",
  "agentGitHub.activity.set_agent_github.settings": "GitHub settings saved",
  "agentGitHub.activity.set_agent_github.managing_team":
    "Repositories cut as the responsible team changed",
  "agentGitHub.activity.save_agent_settings":
    "Agent settings saved (GitHub settings changed)",
  "agentGitHub.activity.create_agent_release":
    "Agent settings saved (GitHub settings changed)",
  "agentGitHub.activity.activate_agent":
    "Saved settings applied (GitHub settings changed)",
  "agentGitHub.activity.mint_github_token": "Token issued",
  "agentGitHub.activity.mint_github_token.failed": "Token refused",
  "agentGitHub.activity.dispatch_workflow": "Workflow run",
  "agentGitHub.activity.dispatch_workflow.failed": "Workflow run refused",
  "agentGitHub.activity.rerun_workflow": "Workflow rerun",
  "agentGitHub.activity.rerun_workflow.failed": "Rerun refused",
  "agentGitHub.activity.review_pull_request": "Review",
  "agentGitHub.activity.review_pull_request.failed": "Review refused",
  "agentGitHub.activity.session": "Session",
  "agentGitHub.activity.settings": "Settings {settings}",
  "agentGitHub.activity.byAdmin": "Changed by an agent manager",
  "agentGitHub.purpose.clone": "clone",
  "agentGitHub.purpose.push": "push",
  "agentGitHub.purpose.pull_request": "pull request",
  "agentGitHub.purpose.actions_read": "run lookup",
  "agentGitHub.purpose.dispatch": "workflow run",
  "agentGitHub.purpose.rerun": "rerun",
  "agentGitHub.purpose.review": "review",
  "agentGitHub.purpose.outcome_refresh": "pull request check",
  "agentGitHub.purpose.merge": "merge",
  "agentGitHub.purpose.pull_request_read": "pull request read",
  "agentGitHub.purpose.session": "GitHub read by the session",
  "agentGitHub.refusal.github_disabled": "GitHub not connected",
  "agentGitHub.refusal.repository_not_allowed": "Repository out of scope",
  "agentGitHub.refusal.feature_off": "Permission off in the settings",
  "agentGitHub.refusal.over_workspace_ceiling": "Over the workspace ceiling",
  "agentGitHub.refusal.app_permission_missing": "App lacks the permission",
  "agentGitHub.refusal.no_reviewer_app": "No reviewer App",
  "agentGitHub.refusal.app_required": "Needs a GitHub App",
  "agentGitHub.refusal.workflow_not_allowed": "Not on the allow list",
  "agentGitHub.refusal.agent_ref_refused": "agent/ branch refused",
  "agentGitHub.refusal.pushed_ref_refused":
    "Agents run no workflow on a branch an agent has pushed to or merged into. If you need the run, start it on GitHub.",
  "agentGitHub.refusal.run_ref_unprovable": "A run the platform did not start",
  "agentGitHub.refusal.actions_off":
    "Direct workflow runs are off for this agent. An agent manager or an owner can turn them on in the agent's GitHub settings.",
  "agentGitHub.refusal.github_settings_unsupported":
    "Settings this server does not know",
  "agentGitHub.refusal.github_host_unsupported": "GitHub Enterprise",
  "agentGitHub.refusal.repository_none": "No repository",
  "agentGitHub.refusal.workflow_review_need_session_repository":
    "No session repository for workflows or reviews",
  "agentGitHub.refusal.ambiguous_app": "App choice needed",
  "agentGitHub.refusal.pinned_app_removed": "Pinned App removed",
  "agentGitHub.refusal.merge_off":
    "Merging PRs is off for this agent. It must be on both in the agent's GitHub settings and in {menu.workspaceSettings} > {menu.group.connections} > {menu.github}.",
  "agentGitHub.refusal.review_off":
    "Approving reviews is off for this agent. An agent manager or an owner can turn it on in the agent's GitHub settings.",
  "agentGitHub.refusal.not_own_pull_request":
    "A pull request this session did not open",
  "agentGitHub.refusal.agent_deleted": "Agent deleted",
  "agentGitHub.refusal.mention_not_permitted":
    "The GitHub commenter does not have permission",
  "agentGitHub.refusal.mention_late":
    "The GitHub comment asked for the merge over an hour before, and the pull request has new commits not pushed for it, or may have",
  "agentGitHub.refusal.mention_base_changed":
    "The pull request's base branch is not the one it had when the GitHub comment asking for the merge was read, or that one is not known",
  "agentGitHub.refusal.answers_comment_only":
    "Called on GitHub, the agent answers only the comment that called it",
  "agentGitHub.refusal.session_stopped": "Session stopped",
  "agentGitHub.refusalNext.ambiguous_app":
    "Choose the App that handles this repository under {menu.workspaceSettings} > {menu.group.connections} > {menu.github} > Manage repositories",
  "agentGitHub.refusalNext.pinned_app_removed":
    "Choose another App to handle this repository under {menu.workspaceSettings} > {menu.group.connections} > {menu.github} > Manage repositories",
  "agentGitHub.saveRefused": "Not saved: {reason}",
  "agentGitHub.refused": "Refused",
};

export const agentGitHubJa: Record<keyof typeof agentGitHubKo, string> = {
  "agentGitHub.turnOn": "GitHub を接続",
  "agentGitHub.disableRow": "接続を解除",
  "agentGitHub.addSubmit": "追加",
  "agentGitHub.table.repository": "リポジトリ",
  "agentGitHub.table.use": "使用",
  "agentGitHub.table.workflow": "ワークフロー",
  "agentGitHub.table.ref": "ref",
  "agentGitHub.table.remove": "外す",
  "agentGitHub.table.did": "したこと",
  "agentGitHub.table.at": "日時",
  "agentGitHub.section.repositories": "リポジトリ",
  "agentGitHub.section.allowlist": "実行できるワークフロー",
  "agentGitHub.section.activity": "最近の記録",
  "agentGitHub.state.on": "接続済み",
  "agentGitHub.state.off": "未接続",
  "agentGitHub.status.app": "GitHub App {name}",
  "agentGitHub.status.repositories": "リポジトリ {count} 件",
  "agentGitHub.status.repositoriesLegacy": "リポジトリ: 現在の設定どおり",
  "agentGitHub.on": "オン",
  "agentGitHub.off": "オフ",
  "agentGitHub.enabledHint":
    "実行中のセッションの GitHub リクエストもすぐに拒否されます。リポジトリと機能の設定は残ります。",
  "agentGitHub.disableTitle": "GitHub の接続を解除しますか？",
  "agentGitHub.disableBody":
    "実行中のセッションも次の GitHub リクエストから拒否されます。clone、push、PR、ワークフロー実行がすべて止まります。",
  "agentGitHub.disableConfirm": "オフにする",
  "agentGitHub.enabledOn": "GitHub を接続しました。",
  "agentGitHub.enabledOff": "GitHub の接続を解除しました。",
  "agentGitHub.offNote":
    "GitHub の接続が解除されているため、以下の設定は閲覧のみです。",
  "agentGitHub.saved": "GitHub の設定を保存しました。",
  "agentGitHub.legacy":
    "このエージェントにはまだ保存された GitHub の設定がありません。現在の設定の GitHub の値(なければワークスペースが許可するすべてのリポジトリ)で動きます。以下のどれかを変えると、以降のセッションは以下の設定を使います。",
  "agentGitHub.repositoriesHint":
    "オフにしたリポジトリは、実行中のセッションでもすぐ使えなくなります。",
  "agentGitHub.repositoriesNone": "この App が届くリポジトリがありません。",
  "agentGitHub.repositoriesNoneNext":
    "ワークスペースの GitHub 設定で App のインストールを確認してください。",
  "agentGitHub.askAdmin": "オーナーに依頼してください。",
  "agentGitHub.unavailable.noApp":
    "GitHub がまだ接続されていません。オーナーに依頼してください。",
  "agentGitHub.unavailable.noInstallation":
    "GitHub App はまだどこにもインストールされていません。オーナーに依頼してください。",
  "agentGitHub.unavailable.github":
    "GitHub からリポジトリを取得できませんでした。しばらくしてからもう一度試し、続く場合はオーナーに依頼してください。",
  "agentGitHub.unavailable.suspended":
    "GitHub App のインストールが GitHub で停止されています。オーナーに依頼してください。",
  "agentGitHub.ceilingUnset":
    "このワークスペースにはリポジトリの範囲がまだありません。保存すると既定の許可リスト（GitHub App が届くリポジトリ）が適用されます。",
  "agentGitHub.repositoryToggle": "{name} を使う",
  "agentGitHub.repositoryOpen": "GitHub で {name} を開く",
  "agentGitHub.private": "非公開",
  "agentGitHub.repositoryRefused": "リポジトリを変更できませんでした: {reason}",
  "agentGitHub.repositoryReason.repository_not_allowed":
    "ワークスペースが許可するリポジトリの範囲外です。",
  "agentGitHub.repositoryReason.app_required":
    "PAT で接続されたリポジトリのため権限を絞れません。GitHub App に移すと選べます。",
  "agentGitHub.repositoryNameTaken.before":
    "以前使っていたリポジトリです。GitHub では、この名前を今は別のリポジトリが使っています。",
  "agentGitHub.repositoryNameTaken.now":
    "GitHub で今この名前を使っているリポジトリです。オンにすると、以前のリポジトリをこのリポジトリに切り替えます。",
  "agentGitHub.replaceTitle": "このリポジトリに切り替えますか？",
  "agentGitHub.replaceBody":
    "GitHub でこの名前を使っているリポジトリが以前と異なります。切り替えると、このエージェントは新しいリポジトリで作業します。GitHub App から以前のリポジトリが見えない場合はすべてのエージェントから外れ、再び必要になったらエージェントごとに GitHub 設定でオンにする必要があります。",
  "agentGitHub.replaceConfirm": "切り替える",
  "agentGitHub.repositoryRenamed":
    "GitHub でのこのリポジトリの現在の名前は {name} です。",
  "agentGitHub.renameTitle": "GitHub の現在の名前に変更しますか？",
  "agentGitHub.renameBody":
    "リポジトリはそのままで、名前だけが変わります。このリポジトリを使うすべてのエージェントに適用されます。",
  "agentGitHub.renameTaken":
    "この名前で登録されている別のリポジトリも、GitHub の現在の名前に変わります。GitHub App からそのリポジトリが見えない場合はすべてのエージェントから外れ、再び必要になったらエージェントごとに GitHub 設定でオンにする必要があります。",
  "agentGitHub.renameRemoves":
    "以前のリポジトリはすべてのエージェントから外れ、再び必要になったらエージェントごとに GitHub 設定でオンにする必要があります。",
  "agentGitHub.renameConfirm": "現在の名前に変更",
  "agentGitHub.repositoriesFoot":
    "一覧にない場合は、GitHub で App のインストールに加えてください。",
  "agentGitHub.permissionsHint":
    "オンにしたものは次のターンから、オフにしたものはすぐに適用されます。",
  "agentGitHub.base": "PR の作成・更新",
  "agentGitHub.baseHint": "ブランチを push し、PR を開き、コメントします。",
  "agentGitHub.baseState": "常にオン",
  "agentGitHub.feature.review": "PR のレビュー承認",
  "agentGitHub.feature.reviewHint":
    "レビュー用 App で、人の代わりに PR を承認します。オンにするとき再確認します。",
  "agentGitHub.feature.merge": "PR のマージ",
  "agentGitHub.feature.mergeHint":
    "人が依頼した PR をマージします。ほかの人やほかのセッションが開いた PR も対象です。オンにするとき再確認します。",
  "agentGitHub.feature.actions": "ワークフローの実行",
  "agentGitHub.feature.actionsHint":
    "下で選んだワークフローだけを実行・再実行・キャンセルします。push と PR で動く CI は、このスイッチに関係なく GitHub が実行します。",
  "agentGitHub.feature.workflows": "ワークフローの編集と CI 結果の確認",
  "agentGitHub.feature.workflowsHint":
    ".github/workflows 以下のファイルを変えた commit も push し、セッションのリポジトリの CI 結果を読みます。",
  "agentGitHub.turnOnFeature": "オンにする",
  "agentGitHub.confirm.review.title": "レビューの承認をオンにしますか?",
  "agentGitHub.confirm.review.body":
    "エージェントが人の代わりに PR を承認します。リポジトリのルールと App の権限によっては、マージに必要な承認として数えられます。",
  "agentGitHub.confirm.merge.title": "PR のマージをオンにしますか?",
  "agentGitHub.confirm.merge.body":
    "エージェントが、依頼された PR をマージします。だれが開いた PR でも対象です。必須チェックとレビューはリポジトリのルールが決めます。ルールのないリポジトリでは、チェックやレビューを待たずにマージします。",
  "agentGitHub.confirm.actionsOff.title": "ワークフローの実行をオフにしますか?",
  "agentGitHub.confirm.actionsOff.body":
    "実行できるワークフロー {count} 件もリストから消えます。もう一度オンにしたら選び直す必要があります。",
  "agentGitHub.push.blocked":
    "このエージェントの push はすべてのリポジトリで止められています。",
  "agentGitHub.push.reason.approval_retired":
    "push のたびに人の承認を受ける設定だったエージェントです。その承認がなくなったため、push が止まっています。",
  "agentGitHub.push.reason.set_to_deny":
    "エージェントを管理していた人が、push を止める設定にしました。",
  "agentGitHub.push.reason.unknown": "止まっている理由は確認できません。",
  "agentGitHub.push.who": "エージェント管理者とオーナーが解除できます。",
  "agentGitHub.push.turnOnFirst":
    "エージェント管理者とオーナーが解除できます。先にこのエージェントの GitHub をオンにしてください。",
  "agentGitHub.push.ask":
    "解除できるのはエージェント管理者とオーナーだけです。解除はエージェント管理者に依頼してください: {names}",
  "agentGitHub.push.askUnnamed":
    "解除できるのはエージェント管理者とオーナーだけです。どちらかに依頼してください。",
  "agentGitHub.push.blockedState": "push 停止中",
  "agentGitHub.push.unblock": "停止を解除",
  "agentGitHub.push.unblockTitle": "push の停止を解除しますか?",
  "agentGitHub.push.unblockBody":
    "解除すると、エージェントは人の承認なしで、オンにしたリポジトリのどのブランチにも push します。この画面では再び止められません。止めるには、GitHub のリポジトリルールか、この画面のリポジトリのスイッチを使ってください。",
  "agentGitHub.push.unblocked": "push の停止を解除しました。",
  "agentGitHub.featureReason.app_permission_missing":
    "App にこの権限がありません。",
  "agentGitHub.appPermissionNext":
    "GitHub App の設定で加えてから、インストールを承認し直してください。",
  "agentGitHub.featureReason.over_workspace_ceiling":
    "ワークスペースでオフになっています。",
  "agentGitHub.featureReason.no_reviewer_app": "レビュー用 App がありません。",
  "agentGitHub.featureReason.github_host_unsupported":
    "選んだリポジトリがすべて GitHub Enterprise にあるため、基本の作業だけができます。",
  "agentGitHub.settingsLink": "ワークスペースの {menu.github} 設定",
  "agentGitHub.appNotInstalled": "App 未インストール",
  "agentGitHub.reviewerNotInstalled":
    "レビュー用 App がインストールされていないリポジトリ: {repositories}。そこでのレビューは GitHub が拒否します。",
  "agentGitHub.workflowsActions":
    "2 つのワークフローのスイッチを両方オンにすると、エージェントが実行できるワークフローのファイルを自分のブランチで変えられます。そのブランチがマージされると、変えたファイルが実行対象になります。",
  "agentGitHub.ceilingNote": "選べる範囲はワークスペースが決めます。",
  "agentGitHub.allowlistHint":
    "このリストのワークフローだけを実行・再実行します。リスト外の実行は拒否します。",
  "agentGitHub.allowlistEmpty": "リストにないワークフローは実行しません。",
  "agentGitHub.refDefault": "既定のブランチのみ",
  "agentGitHub.refPattern": "ref パターン {ref}",
  "agentGitHub.remove": "外す",
  "agentGitHub.removeLabel": "{workflow} を外す",
  "agentGitHub.workflow": "ワークフローファイル",
  "agentGitHub.ref": "ref パターン(任意)",
  "agentGitHub.refHint": "空なら既定のブランチのみ。* は / をまたぎません。",
  "agentGitHub.add": "ワークフローを追加",
  "agentGitHub.workflowInvalid":
    "release.yml のように .yml か .yaml で終わるファイル名だけを入れてください。パスは受け付けません。",
  "agentGitHub.refAgent":
    "agent/ ブランチはエージェントが中身を決めるため、実行対象にできません。",
  "agentGitHub.refInvalid": "ref パターンは 255 文字以下にしてください。",
  "agentGitHub.duplicate": "すでにリストにある項目です。",
  "agentGitHub.full": "リストは 32 件までです。",
  "agentGitHub.allowlistNote":
    "push や pull_request で自動実行されるワークフローは止めません。リポジトリの Actions 設定に従います。リストに入れるワークフローは、入力値で実行するコードや checkout する ref を選ばないものにしてください。",
  "agentGitHub.activityHint": "見られるセッションの記録だけを表示します。",
  "agentGitHub.activityEmpty": "まだ GitHub の記録がありません。",
  "agentGitHub.activity.set_agent_github.on": "GitHub を接続",
  "agentGitHub.activity.set_agent_github.off": "GitHub の接続を解除",
  "agentGitHub.activity.set_agent_github.settings": "GitHub 設定を保存",
  "agentGitHub.activity.set_agent_github.managing_team":
    "担当チームの変更でリポジトリを切断",
  "agentGitHub.activity.save_agent_settings":
    "エージェントの設定を保存（GitHub の設定を変更）",
  "agentGitHub.activity.create_agent_release":
    "エージェントの設定を保存（GitHub の設定を変更）",
  "agentGitHub.activity.activate_agent":
    "保存した設定を適用（GitHub の設定を変更）",
  "agentGitHub.activity.mint_github_token": "トークン発行",
  "agentGitHub.activity.mint_github_token.failed": "トークン拒否",
  "agentGitHub.activity.dispatch_workflow": "ワークフロー実行",
  "agentGitHub.activity.dispatch_workflow.failed": "ワークフロー実行の拒否",
  "agentGitHub.activity.rerun_workflow": "ワークフロー再実行",
  "agentGitHub.activity.rerun_workflow.failed": "再実行の拒否",
  "agentGitHub.activity.review_pull_request": "レビュー",
  "agentGitHub.activity.review_pull_request.failed": "レビューの拒否",
  "agentGitHub.activity.session": "セッション",
  "agentGitHub.activity.settings": "設定 {settings}",
  "agentGitHub.activity.byAdmin": "エージェント管理者が変更",
  "agentGitHub.purpose.clone": "clone",
  "agentGitHub.purpose.push": "push",
  "agentGitHub.purpose.pull_request": "PR",
  "agentGitHub.purpose.actions_read": "実行の照会",
  "agentGitHub.purpose.dispatch": "ワークフロー実行",
  "agentGitHub.purpose.rerun": "再実行",
  "agentGitHub.purpose.review": "レビュー",
  "agentGitHub.purpose.outcome_refresh": "PR の状態確認",
  "agentGitHub.purpose.merge": "PR のマージ",
  "agentGitHub.purpose.pull_request_read": "PR の読み取り",
  "agentGitHub.purpose.session": "セッションの GitHub 読み取り",
  "agentGitHub.refusal.github_disabled": "GitHub 未接続",
  "agentGitHub.refusal.repository_not_allowed": "リポジトリの範囲外",
  "agentGitHub.refusal.feature_off": "設定でオフの権限",
  "agentGitHub.refusal.over_workspace_ceiling": "ワークスペースの上限外",
  "agentGitHub.refusal.app_permission_missing": "App の権限なし",
  "agentGitHub.refusal.no_reviewer_app": "レビュー用 App なし",
  "agentGitHub.refusal.app_required": "GitHub App が必要",
  "agentGitHub.refusal.workflow_not_allowed": "許可リスト外",
  "agentGitHub.refusal.agent_ref_refused": "agent/ ブランチの実行拒否",
  "agentGitHub.refusal.pushed_ref_refused":
    "エージェントが push またはマージしたブランチではワークフローを実行しません。必要な場合は GitHub で直接実行してください。",
  "agentGitHub.refusal.run_ref_unprovable":
    "プラットフォームが始めていない run",
  "agentGitHub.refusal.actions_off":
    "このエージェントはワークフローの直接実行がオフです。エージェント管理者かオーナーがエージェントの GitHub 設定でオンにできます。",
  "agentGitHub.refusal.github_settings_unsupported":
    "このサーバーが知らない設定",
  "agentGitHub.refusal.github_host_unsupported": "GitHub Enterprise",
  "agentGitHub.refusal.repository_none": "リポジトリなし",
  "agentGitHub.refusal.workflow_review_need_session_repository":
    "セッションにリポジトリがないためワークフロー・レビュー不可",
  "agentGitHub.refusal.ambiguous_app": "App の選択が必要",
  "agentGitHub.refusal.pinned_app_removed": "固定した App は削除済み",
  "agentGitHub.refusal.merge_off":
    "このエージェントは PR のマージがオフです。エージェントの GitHub 設定と{menu.workspaceSettings} > {menu.group.connections} > {menu.github} の両方でオンにする必要があります。",
  "agentGitHub.refusal.review_off":
    "このエージェントはレビュー承認がオフです。エージェント管理者かオーナーがエージェントの GitHub 設定でオンにできます。",
  "agentGitHub.refusal.not_own_pull_request": "このセッションが開いていない PR",
  "agentGitHub.refusal.agent_deleted": "削除されたエージェント",
  "agentGitHub.refusal.mention_not_permitted":
    "GitHub のコメントを書いた人に権限がありません",
  "agentGitHub.refusal.mention_late":
    "GitHub のコメントでマージを頼まれてから 1 時間を過ぎ、その依頼で push したものではない新しい commit があるか、確認できません",
  "agentGitHub.refusal.mention_base_changed":
    "マージを頼んだ GitHub のコメントを読んだ時と PR のマージ先ブランチが違うか、その時のマージ先ブランチが分かりません",
  "agentGitHub.refusal.answers_comment_only":
    "GitHub で呼ばれて作業するときは、呼んだコメントにだけ答えます",
  "agentGitHub.refusal.session_stopped": "停止中のセッション",
  "agentGitHub.refusalNext.ambiguous_app":
    "{menu.workspaceSettings} > {menu.group.connections} > {menu.github} > リポジトリを管理 で、このリポジトリを担当する App を選んでください",
  "agentGitHub.refusalNext.pinned_app_removed":
    "{menu.workspaceSettings} > {menu.group.connections} > {menu.github} > リポジトリを管理 で、このリポジトリを担当する別の App を選んでください",
  "agentGitHub.saveRefused": "保存できませんでした: {reason}",
  "agentGitHub.refused": "拒否",
};
