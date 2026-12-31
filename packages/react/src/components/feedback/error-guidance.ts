import type { ApiErrorCode } from "@werft-ai/contracts";
import {
  CONSOLE_NAMES,
  workspacePathOf,
} from "@werft-ai/contracts/console-menu";

import type { Locale } from "../../messages/index.ts";

const {
  account: ACCOUNT,
  achievementRules: RULES,
  loginMethods: LOGIN_METHODS,
} = CONSOLE_NAMES;
const GITHUB = workspacePathOf("github");
const SLACK = workspacePathOf("slack");

/**
 * 오류는 원문 대신 "할 일"을 먼저 말한다. The server message is
 * kept as the secondary line; this is what the reader acts on.
 */
export const ERROR_GUIDANCE: Record<ApiErrorCode, string> = {
  BAD_REQUEST: "입력을 확인하고 다시 보내세요.",
  UNAUTHORIZED: "로그인이 만료됐습니다 — 다시 로그인하세요.",
  FORBIDDEN: "권한이 없습니다 — 오너에게 요청하세요.",
  BOOTSTRAP_DONE: "이미 첫 오너가 만들어져 있습니다 — 로그인 화면으로 가세요.",
  NOT_FOUND: "대상을 찾을 수 없습니다 — 목록에서 다시 여세요.",
  PAYLOAD_TOO_LARGE: "입력이 너무 깁니다 — 줄여서 다시 보내세요.",
  REQUEST_TIMEOUT:
    "전송이 제때 끝나지 않았습니다 — 연결을 확인하고 다시 보내세요.",
  UNSUPPORTED_CAPABILITY:
    "허용되지 않은 연결·모델·저장소이거나 이 세션에서는 할 수 없는 작업입니다 — 목록에서 다시 고르거나 새 세션을 만드세요.",
  RATE_LIMITED: "요청이 몰렸습니다 — 잠시 뒤 다시 시도하세요.",
  STORAGE_LIMIT_EXCEEDED:
    "저장 한도를 다 썼습니다 — 오너에게 ‘받은 메시지 보관 용량’을 늘려 달라고 요청하세요.",
  BUDGET_EXCEEDED:
    "세션 비용 또는 토큰 한도를 다 썼습니다 — 운영자에게 한도를 늘려 달라고 요청하세요.",
  WORKSPACE_QUOTA_EXCEEDED:
    "작업 공간 한도를 넘었습니다 — 파일을 정리해 사용량을 줄인 뒤 다시 시도하세요.",
  TOOL_CALL_LIMIT:
    "한 턴에 부를 수 있는 도구 호출을 다 써서 멈췄습니다 — 그때까지 한 일을 확인한 뒤 새 메시지로 이어 가세요.",
  INTERNAL_ERROR: "서버에서 처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
  REVISION_CONFLICT: "다른 곳에서 먼저 바꿨습니다 — 다시 불러온 뒤 시도하세요.",
  IDEMPOTENCY_CONFLICT:
    "같은 요청이 이미 접수됐습니다 — 접수 결과를 확인하세요.",
  REQUEST_EXPIRED: "요청이 만료됐습니다 — 다시 요청하세요.",
  REQUEST_STALE: "화면이 오래됐습니다 — 새로 고친 뒤 다시 시도하세요.",
  NO_APPROVER: "이 요청에 답할 수 있는 사람이 없어 기다리지 않고 거절했습니다.",
  SESSION_PAUSED: "세션이 일시 정지 상태입니다 — 재개한 뒤 보내세요.",
  SESSION_RESUMING: "세션을 복원하는 중입니다 — 잠시 뒤 다시 시도하세요.",
  SESSION_CLOSED: "보관된 세션입니다 — 새 세션으로 이어가세요.",
  SESSION_CLOSING: "세션을 보관하는 중입니다 — 끝날 때까지 기다리세요.",
  SESSION_STOPPED: "종료된 세션입니다 — 재개한 뒤 보내세요.",
  RECOVERY_REQUIRED: "결과를 확인해야 합니다 — 복구 결정을 내리세요.",
  CHECKPOINT_UNAVAILABLE:
    "이어갈 저장 지점이 없거나 저장이 멈춰 처리하지 못했습니다 — 세션 상세의 안내를 확인하세요.",
  PAUSE_COMMITTING:
    "일시 정지를 마무리하는 중입니다 — 잠시 뒤 다시 시도하세요.",
  PAUSE_CANCELLED: "일시 정지가 취소됐습니다 — 현재 상태를 확인하세요.",
  CONTROL_SUPERSEDED:
    "더 최근 제어가 먼저 적용됐습니다 — 현재 상태를 확인하세요.",
  TURN_NOT_STARTED:
    "아직 시작하지 않은 턴은 중단할 수 없습니다 — 실행이 시작된 뒤 다시 시도하세요.",
  BACKEND_UNAVAILABLE: "서버가 응답하지 않습니다 — 잠시 뒤 다시 시도하세요.",
  LAUNCH_FAILED:
    "작업 환경을 여러 번 띄우지 못해 입력이 처리되지 않았습니다. 이유는 서버 로그에 있습니다 — 오너에게 확인을 요청한 뒤 다시 보내세요.",
  NO_CAPACITY:
    "지금 자리가 없어 시작하지 못했습니다 — 잠시 뒤 다시 요청해 주세요.",
  WORKER_OWNERSHIP_LOST:
    "작업이 중간에 끊겼습니다 — 마지막 저장 지점 뒤에 한 일을 확인한 뒤 새 메시지로 이어 가세요.",
  LOGIN_LINK_REQUIRED: `이 공급자 계정을 같은 이메일의 콘솔 계정에 자동으로 연결할 수 없습니다 — 그 계정에 쓰던 방법으로 로그인한 뒤 ${ACCOUNT.ko} > ${LOGIN_METHODS.ko}에서 연결하세요. 그 방법으로 로그인할 수 없으면 오너에게 요청하세요.`,
  SOURCE_DELETED:
    "이 세션이 참고한 Slack 글이 삭제되어 세션이 멈췄습니다. 메시지를 보내거나 다시 시작할 수 없고 닫기만 할 수 있습니다.",
  MEMORY_REVISION_CURRENT:
    "지금 버전은 지울 수 없습니다 — 지금 버전이 아닌 옛 버전만 내용을 지울 수 있습니다.",
  INVITE_EXPIRED:
    "초대가 회수됐거나 새 초대로 바뀌었거나 만료됐습니다 — 오너에게 새 초대를 요청하세요.",
  INVITE_USED: "이미 사용한 초대입니다 — 로그인 화면으로 가세요.",
  LAST_OWNER:
    "워크스페이스에는 오너가 한 명 이상 있어야 합니다 — 다른 사람을 먼저 오너로 바꾸세요.",
  LAST_AGENT_MANAGER:
    "이 변경으로 관리자가 없는 에이전트가 생깁니다 — 담당 팀에 활성 팀 관리자를 먼저 두세요.",
  LAST_TEAM_MANAGER:
    "팀 관리자는 한 명 이상 있어야 합니다 — 먼저 다른 사람을 팀 관리자로 정하세요.",
  MANAGER_SUBJECT_INACTIVE:
    "비활성 사람이나 활성 팀 관리자가 없는 팀은 관리자로 정할 수 없습니다 — 활성인 사람이나 팀 관리자가 있는 팀을 고르세요.",
  AGENT_HAS_MANAGER:
    "이 에이전트는 이미 관리자가 있거나 보관됐습니다 — 목록을 다시 확인하세요.",
  SCOPE_NOT_GRANTABLE:
    "발급하는 사람이 지금 가진 권한보다 넓은 key는 만들 수 없고, 에이전트 key는 승인 권한을 갖지 못합니다 — scope를 줄여 다시 발급하세요.",
  CREDENTIAL_UNBOUND:
    "연결 설정이 바뀌어 시작하지 못했습니다 — 에이전트 관리자에게 문의하세요.",
  AGENT_NOT_RUNNABLE:
    "이 에이전트는 지금 쓸 수 없습니다(일시 정지·보관됐거나, 설정이 승인되지 않았거나, 월 예산이 없습니다) — 에이전트 관리자나 워크스페이스 오너에게 문의하세요.",
  CREDENTIAL_REF_IN_USE:
    "이 자격 이름은 이미 다른 에이전트의 Slack 앱 연결이 쓰고 있습니다 — 다른 이름을 고르세요.",
  SELF_PROTECTED:
    "자기 역할이나 접근은 직접 바꿀 수 없습니다 — 다른 오너에게 요청하세요.",
  MEMBER_DISABLED:
    "비활성화된 멤버의 역할은 바꿀 수 없습니다 — 먼저 다시 활성화하세요.",
  ACCOUNT_DISABLED:
    "계정이 정지된 사람입니다 — 계정 정지를 먼저 풀어야 역할을 바꾸거나 다시 활성화할 수 있습니다.",
  AGENT_SETTINGS_UNAVAILABLE:
    "지금 설정의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠졌습니다. 상세 설정에서 쓸 수 있는 연결과 모델을 골라 저장한 뒤 그 설정을 쓰세요.",
  ALREADY_EXISTS: "같은 이름이 이미 있습니다 — 다른 slug를 고르세요.",
  CATALOG_MISMATCH:
    "이 세션이 쓰던 모델 연결, 모델, 저장소 등에 이제 쓸 수 없는 것이 있어 입력이 처리되지 않았습니다 — 오너에게 설정을 확인해 달라고 요청한 뒤 다시 보내세요.",
  SLACK_NOT_INSTALLED:
    "Slack이 아직 설치되지 않았습니다 — 오너에게 Slack 설치를 요청하세요.",
  LINK_TEAM_MISMATCH:
    "연결된 Slack 워크스페이스가 아닙니다 — 안내된 워크스페이스 계정으로 다시 시도하세요.",
  LINK_TAKEN:
    "이 Slack 계정은 다른 사용자에게 연결돼 있습니다 — 오너에게 문의하세요.",
  LINK_EXISTS: "이미 연결된 Slack 계정이 있습니다 — 해제한 뒤 다시 연결하세요.",
  AGENT_IDENTITY_TAKEN:
    "이 Slack 앱은 다른 에이전트에 연결돼 있습니다 — 그 연결을 회수한 뒤 다시 연결하세요.",
  NOT_READY: "아직 준비되지 않았습니다 — 잠시 뒤 다시 시도하세요.",
  CURSOR_EXPIRED: "이어보기 위치가 만료됐습니다 — 처음부터 다시 불러오세요.",
  LEASE_EXPIRED: "실행 점유가 만료됐습니다 — 현재 상태를 확인하세요.",
  STALE_EPOCH: "오래된 실행에서 온 응답입니다 — 현재 상태를 확인하세요.",
  PUSH_SOURCE_MISSING:
    "push할 저장소나 저장 지점이 없습니다 — 세션이 한 번 이상 저장된 뒤 다시 요청하세요.",
  PUSH_REQUEST_OPEN:
    "이미 열린 push 요청이 있습니다 — 그 요청을 먼저 결정하세요.",
  PUSH_REQUEST_DECIDED: "이미 결정된 push 요청입니다 — 목록을 새로 고치세요.",
  PUSH_REQUEST_RESOLVED: "이미 결정된 push 요청입니다 — 목록을 새로 고치세요.",
  CHECKPOINT_MOVED:
    "요청 뒤에 세션이 다시 저장됐습니다 — 요청을 거부하고 새로 요청하세요.",
  PUSH_NOT_PUSHED:
    "이 세션이 이 브랜치를 push하지 않았습니다 — 먼저 git push로 올리세요.",
  PULL_REQUEST_MISSING:
    "이 세션이 연 PR 중에 그 번호가 없습니다 — PR을 먼저 여세요.",
  PULL_REQUEST_MERGED: "병합된 PR은 닫거나 다시 열 수 없습니다.",
  PULL_REQUEST_MERGE_BLOCKED:
    "이 PR은 지금 병합할 수 없습니다 — 필요한 검사와 리뷰, 해결되지 않은 대화가 남아 있는지 GitHub에서 확인하세요.",
  PULL_REQUEST_CLOSED: "닫힌 PR은 병합할 수 없습니다 — 먼저 다시 여세요.",
  GITHUB_REFUSED:
    "플랫폼이 이 GitHub 작업을 막았습니다 — 에이전트의 GitHub 설정을 확인하세요.",
  GITHUB_APP_CONFLICT:
    "다른 역할의 GitHub App과 겹칩니다 — 작성용 App을 먼저 등록하고, 리뷰용 App은 다른 App으로 고르세요.",
  GITHUB_UNAVAILABLE:
    "GitHub에서 App의 설치나 저장소를 받지 못했습니다 — 잠시 뒤 다시 시도하세요. 계속되면 App 키를 확인하세요.",
  INSTALLATION_SUSPENDED:
    "이 설치가 GitHub에서 중지됐습니다 — 그 계정의 GitHub 설치 설정에서 다시 켜세요.",
  PENDING_REQUESTS_OPEN:
    "아직 답하지 않은 승인·질문이 있습니다 — 모두 답하거나 만료된 뒤 재개하세요.",
  MEMORY_ACCESS_ABOVE_CEILING:
    "워크스페이스 기억 상한보다 높은 설정입니다 — 상한 이하를 고르거나 워크스페이스 오너에게 상한을 올려 달라고 하세요.",
  TEAM_MANAGES_AGENTS:
    "이 팀이 담당 팀인 에이전트가 있습니다 — 그 에이전트들의 담당 팀을 먼저 옮기세요.",
  MCP_SERVER_QUOTA_EXCEEDED:
    "MCP 설정이 세션 하나가 실어 갈 수 있는 크기를 넘습니다 — 쓰지 않는 서버를 지운 뒤 다시 시도하세요.",
  DECISION_MODEL_REQUIRED: `판정 모델이 없어 ${RULES.ko}을 바꿀 수 없습니다 — 워크스페이스 오너가 ${RULES.ko} 화면에서 판정 모델을 설정하세요.`,
  VARIABLE_UNRESOLVED:
    "이 에이전트가 쓰는 변수를 지금 받을 수 없습니다 — 워크스페이스 오너에게 문의하세요.",
  VERSION_MISMATCH:
    "다른 사람이 먼저 바꿨습니다 — 새로 고쳐 최신 내용을 확인한 뒤 다시 저장하세요.",
  PRECONDITION_REQUIRED:
    "저장하려면 읽은 버전이 필요합니다 — 새로 고친 뒤 다시 시도하세요.",
  CONFIG_TOKEN_INVALID:
    "Slack App Configuration Token을 쓸 수 없습니다 — 오너가 새 token을 붙여 넣으세요.",
  SLACK_APP_CREATING: "Slack 앱을 만드는 중입니다 — 잠시 뒤 다시 시도하세요.",
  SLACK_APP_GONE:
    "Slack에 이 앱이 없습니다 — Slack 화면에서 앱을 삭제하고 다시 설치하세요.",
  SLACK_LINK_NOT_CONFIGURED: `Slack 계정 연결을 아직 쓸 수 없습니다 — 워크스페이스 오너에게 ${SLACK.ko} 설정을 요청하세요.`,
  GITHUB_LINK_NOT_CONFIGURED: `GitHub 계정 연결을 아직 쓸 수 없습니다 — 워크스페이스 오너에게 ${GITHUB.ko}의 사용자 연결 설정을 요청하세요.`,
  AGENT_NOT_ACTIVE:
    "지금 설정이 없는 에이전트입니다 — 변경 이력에서 설정을 쓴 뒤 다시 시도하세요.",
  SLACK_INSTALL_STATE_INVALID:
    "설치 링크가 만료됐거나 이미 썼습니다 — 설치를 처음부터 다시 시작하세요.",
  SLACK_INSTALL_DENIED:
    'Slack에서 설치를 허용하지 않았습니다 — 다시 시작해 "Allow"를 누르세요.',
  SLACK_INSTALL_REJECTED:
    "Slack 응답이 이 에이전트의 앱·workspace와 맞지 않아 저장하지 않았습니다 — 설치를 다시 시작하세요.",
  SLACK_INSTALL_CONFLICT:
    "이 Slack 앱은 다른 workspace에 이미 설치돼 있습니다 — 그쪽 설치를 먼저 해제하세요.",
};

const ERROR_GUIDANCE_EN: Record<ApiErrorCode, string> = {
  BAD_REQUEST: "Check what you entered and send it again.",
  UNAUTHORIZED: "Your sign-in has expired — sign in again.",
  FORBIDDEN: "You don't have permission — ask an owner.",
  BOOTSTRAP_DONE: "A first owner already exists — go to the sign-in page.",
  NOT_FOUND: "It can't be found — open it again from the list.",
  PAYLOAD_TOO_LARGE: "The input is too long — shorten it and try again.",
  REQUEST_TIMEOUT:
    "The request didn't finish in time — check your connection and send it again.",
  UNSUPPORTED_CAPABILITY:
    "This connection, model or repository isn't allowed, or this session can't do that — pick again from the list or start a new session.",
  RATE_LIMITED: "Too many requests at once — try again shortly.",
  STORAGE_LIMIT_EXCEEDED:
    "The storage limit is used up — ask an owner to raise “Space for received messages”.",
  BUDGET_EXCEEDED:
    "The session's cost or token limit is used up — ask an operator to raise it.",
  WORKSPACE_QUOTA_EXCEEDED:
    "The workspace exceeded its quota — remove files to reduce usage, then try again.",
  TOOL_CALL_LIMIT:
    "The turn stopped after as many tool calls as one turn may make — check what it did, then go on with a new message.",
  INTERNAL_ERROR: "The server couldn't handle it — try again shortly.",
  REVISION_CONFLICT: "Someone changed this first — reload and try again.",
  IDEMPOTENCY_CONFLICT:
    "The same request was already received — check its result.",
  REQUEST_EXPIRED: "The request has expired — make it again.",
  REQUEST_STALE: "This page is out of date — refresh it and try again.",
  NO_APPROVER:
    "No one may answer this request, so it was refused without waiting.",
  SESSION_PAUSED: "The session is paused — resume it, then send.",
  SESSION_RESUMING: "The session is being restored — try again shortly.",
  SESSION_CLOSED: "This session is archived — continue in a new session.",
  SESSION_CLOSING: "The session is being archived — wait until it finishes.",
  SESSION_STOPPED: "This session has stopped — resume it, then send.",
  RECOVERY_REQUIRED: "The result needs checking — make a recovery decision.",
  CHECKPOINT_UNAVAILABLE:
    "There's no save point to continue from, or saving stalled — see the guidance on the session's page.",
  PAUSE_COMMITTING: "The pause is being completed — try again shortly.",
  PAUSE_CANCELLED: "The pause was cancelled — check the current state.",
  CONTROL_SUPERSEDED:
    "A more recent control was applied first — check the current state.",
  TURN_NOT_STARTED:
    "A turn that hasn't started can't be interrupted — try again once it's running.",
  BACKEND_UNAVAILABLE: "The server is unavailable — try again shortly.",
  LAUNCH_FAILED:
    "The work environment failed to start several times, so the input wasn't processed. The server log has the reason — ask an owner to check it, then send it again.",
  NO_CAPACITY:
    "There was no room to start this right now — please ask again in a little while.",
  WORKER_OWNERSHIP_LOST:
    "The work was cut off partway — check what it did after the last save point, then send a new message to continue.",
  LOGIN_LINK_REQUIRED: `This provider account can't be connected to the console account with the same email — log in the way you used to, then connect it in ${ACCOUNT.en} > ${LOGIN_METHODS.en}. If you can't log in that way, ask an owner.`,
  SOURCE_DELETED:
    "A Slack message this session drew on was deleted, so the session stopped. It can't take messages or resume; you can only close it.",
  MEMORY_REVISION_CURRENT:
    "The current revision can't be erased — only an earlier revision's text can.",
  INVITE_EXPIRED:
    "The invitation was revoked, replaced or has expired — ask an owner for a new one.",
  INVITE_USED:
    "This invitation has already been used — go to the sign-in page.",
  LAST_OWNER:
    "A workspace needs at least one owner — make someone else an owner first.",
  LAST_AGENT_MANAGER:
    "This change would leave an agent with no manager — make sure its responsible team has an active manager first.",
  LAST_TEAM_MANAGER:
    "A team keeps at least one manager — make someone else a team manager first.",
  MANAGER_SUBJECT_INACTIVE:
    "A disabled person or a team with no active manager can't be the manager — pick an active person or a team that has one.",
  AGENT_HAS_MANAGER:
    "This agent already has a manager or is archived — check the list again.",
  SCOPE_NOT_GRANTABLE:
    "A key can't be broader than its issuer's current permissions, and agent keys can't approve — narrow the scope and issue it again.",
  CREDENTIAL_UNBOUND:
    "The connection settings changed, so it couldn't start — contact the agent's manager.",
  AGENT_NOT_RUNNABLE:
    "This agent can't run right now (paused, archived, its settings were never approved, or it has no monthly budget) — contact the agent's manager or a workspace owner.",
  CREDENTIAL_REF_IN_USE:
    "Another agent's Slack app connection already uses this credential name — pick another name.",
  SELF_PROTECTED:
    "You can't change your own role or access — ask another owner.",
  MEMBER_DISABLED:
    "A deactivated member's role can't be changed — reactivate them first.",
  ACCOUNT_DISABLED:
    "This person's account is suspended — lift the suspension before changing their role or reactivating them.",
  AGENT_SETTINGS_UNAVAILABLE:
    "The current settings' model connection was disabled or its model left the connection. Save a usable connection and model in Settings, then use those settings.",
  ALREADY_EXISTS: "That name is already taken — pick another slug.",
  CATALOG_MISMATCH:
    "Something this session uses, such as its model connection, model or repository, is no longer available, so the input wasn't processed — ask an owner to check the settings, then send it again.",
  SLACK_NOT_INSTALLED:
    "Slack isn't installed yet — ask an owner to install it.",
  LINK_TEAM_MISMATCH:
    "That isn't the connected Slack workspace — try again with an account in the workspace shown.",
  LINK_TAKEN:
    "This Slack account is connected to another user — contact an owner.",
  LINK_EXISTS:
    "A Slack account is already connected — disconnect it, then connect again.",
  AGENT_IDENTITY_TAKEN:
    "This Slack app is connected to another agent — revoke that connection, then connect again.",
  NOT_READY: "It isn't ready yet — try again shortly.",
  CURSOR_EXPIRED:
    "The resume position has expired — load it again from the start.",
  LEASE_EXPIRED: "The execution lease has expired — check the current state.",
  STALE_EPOCH: "This response came from an old run — check the current state.",
  PUSH_SOURCE_MISSING:
    "There's no repository or save point to push — request it again after the session has saved at least once.",
  PUSH_REQUEST_OPEN:
    "A push request is already open — decide on that one first.",
  PUSH_REQUEST_DECIDED:
    "This push request has already been decided — refresh the list.",
  PUSH_REQUEST_RESOLVED:
    "This push request has already been decided — refresh the list.",
  CHECKPOINT_MOVED:
    "The session saved again after the request — reject it and request again.",
  PUSH_NOT_PUSHED:
    "This session hasn't pushed that branch — push it with git push first.",
  PULL_REQUEST_MISSING:
    "This session opened no PR with that number — open the PR first.",
  PULL_REQUEST_MERGED: "A merged PR can't be closed or reopened.",
  PULL_REQUEST_MERGE_BLOCKED:
    "This PR can't be merged now — check on GitHub whether required checks, reviews or open conversations remain.",
  PULL_REQUEST_CLOSED: "A closed PR can't be merged — reopen it first.",
  GITHUB_REFUSED:
    "The platform blocked this GitHub action — check the agent's GitHub settings.",
  GITHUB_APP_CONFLICT:
    "It overlaps with a GitHub App in another role — register the authoring App first, and pick a different App for reviews.",
  PENDING_REQUESTS_OPEN:
    "Approvals or questions are still unanswered — answer them all, or let them expire, then resume.",
  MEMORY_ACCESS_ABOVE_CEILING:
    "This is above the workspace's memory ceiling — pick that or less, or ask a workspace owner to raise the ceiling.",
  TEAM_MANAGES_AGENTS:
    "This team is still the managing team of some agents — move them to another team first.",
  MCP_SERVER_QUOTA_EXCEEDED:
    "The MCP settings would be larger than one session can carry — delete a server you don't use, then try again.",
  DECISION_MODEL_REQUIRED: `The achievement rules can't change without a decision model — a workspace owner sets one up under ${RULES.en}.`,
  VARIABLE_UNRESOLVED:
    "A variable this agent uses can't be delivered right now — ask a workspace owner.",
  VERSION_MISMATCH:
    "Someone changed this first — refresh, check the latest content, then save again.",
  PRECONDITION_REQUIRED:
    "Saving needs the version you read — refresh and try again.",
  CONFIG_TOKEN_INVALID:
    "The Slack App Configuration Token can't be used — an owner should paste a new token.",
  SLACK_APP_CREATING: "The Slack app is being created — try again shortly.",
  SLACK_APP_GONE:
    "Slack no longer has this app — delete it on the Slack page and install again.",
  SLACK_LINK_NOT_CONFIGURED: `Slack account linking isn't available yet — ask a workspace owner to set it up under ${SLACK.en}.`,
  GITHUB_LINK_NOT_CONFIGURED: `GitHub account linking isn't available yet — ask a workspace owner to set up user linking in ${GITHUB.en}.`,
  AGENT_NOT_ACTIVE:
    "This agent has no current settings — use settings from the change history, then try again.",
  SLACK_INSTALL_STATE_INVALID:
    "The install link has expired or was already used — start the install again.",
  SLACK_INSTALL_DENIED:
    'Slack didn\'t allow the install — start again and press "Allow".',
  SLACK_INSTALL_REJECTED:
    "Slack's response didn't match this agent's app or workspace, so nothing was saved — start the install again.",
  SLACK_INSTALL_CONFLICT:
    "This Slack app is already installed in another workspace — remove that install first.",
  GITHUB_UNAVAILABLE:
    "Couldn't get the App's installations or repositories from GitHub — try again shortly. If it keeps happening, check the App key.",
  INSTALLATION_SUSPENDED:
    "This installation is suspended on GitHub — turn it back on in that account's GitHub installation settings.",
};

const ERROR_GUIDANCE_JA: Record<ApiErrorCode, string> = {
  BAD_REQUEST: "入力内容を確認して、もう一度送ってください。",
  UNAUTHORIZED:
    "ログインの有効期限が切れました — もう一度ログインしてください。",
  FORBIDDEN: "権限がありません — オーナーに依頼してください。",
  BOOTSTRAP_DONE:
    "オーナーはすでに作成されています — ログイン画面に進んでください。",
  NOT_FOUND: "対象が見つかりません — 一覧から開き直してください。",
  PAYLOAD_TOO_LARGE:
    "入力内容が長すぎます。短くしてからもう一度お試しください。",
  REQUEST_TIMEOUT:
    "送信が時間内に終わりませんでした — 接続を確認して、もう一度送ってください。",
  UNSUPPORTED_CAPABILITY:
    "許可されていない接続・モデル・リポジトリか、このセッションではできない操作です — 一覧から選び直すか、新しいセッションを作成してください。",
  RATE_LIMITED:
    "リクエストが集中しています — しばらくしてからもう一度お試しください。",
  STORAGE_LIMIT_EXCEEDED:
    "保存容量の上限に達しました — オーナーに「受け取ったメッセージの保存容量」を増やすよう依頼してください。",
  BUDGET_EXCEEDED:
    "セッションの費用またはトークンの上限に達しました — 運用者に上限の引き上げを依頼してください。",
  WORKSPACE_QUOTA_EXCEEDED:
    "作業領域の上限を超えました — ファイルを整理して使用量を減らしてから、もう一度お試しください。",
  TOOL_CALL_LIMIT:
    "1ターンで使えるツール呼び出しを使い切って止まりました — それまでの作業を確認してから、新しいメッセージで続けてください。",
  INTERNAL_ERROR:
    "サーバーで処理できませんでした — しばらくしてからもう一度お試しください。",
  REVISION_CONFLICT:
    "ほかの人が先に変更しました。再読み込みしてから、もう一度お試しください。",
  IDEMPOTENCY_CONFLICT:
    "同じリクエストがすでに受け付けられています — 受付結果を確認してください。",
  REQUEST_EXPIRED:
    "リクエストの期限が切れました — もう一度リクエストしてください。",
  REQUEST_STALE:
    "画面が古くなっています — 再読み込みしてからもう一度お試しください。",
  NO_APPROVER:
    "このリクエストに答えられる人がいないため、待たずに拒否しました。",
  SESSION_PAUSED: "セッションは一時停止中です — 再開してから送ってください。",
  SESSION_RESUMING:
    "セッションを復元しています — しばらくしてからもう一度お試しください。",
  SESSION_CLOSED:
    "アーカイブ済みのセッションです — 新しいセッションで続けてください。",
  SESSION_CLOSING:
    "セッションをアーカイブしています — 終わるまでお待ちください。",
  SESSION_STOPPED: "停止したセッションです — 再開してから送ってください。",
  RECOVERY_REQUIRED: "結果の確認が必要です — 復旧の判断をしてください。",
  CHECKPOINT_UNAVAILABLE:
    "続けられる保存地点がないか、保存が止まって処理できませんでした — セッション詳細の案内を確認してください。",
  PAUSE_COMMITTING:
    "一時停止を完了させています — しばらくしてからもう一度お試しください。",
  PAUSE_CANCELLED:
    "一時停止は取り消されました — 現在の状態を確認してください。",
  CONTROL_SUPERSEDED:
    "より新しい操作が先に適用されました — 現在の状態を確認してください。",
  TURN_NOT_STARTED:
    "まだ始まっていないターンは中断できません — 実行が始まってからもう一度お試しください。",
  BACKEND_UNAVAILABLE:
    "サーバーを利用できません — しばらくしてからもう一度お試しください。",
  LAUNCH_FAILED:
    "作業環境を何度か起動できず、入力は処理されませんでした。理由はサーバーログにあります — オーナーに確認を依頼してから、もう一度送ってください。",
  NO_CAPACITY:
    "今は空きがなく開始できませんでした — しばらくしてから、もう一度リクエストしてください。",
  WORKER_OWNERSHIP_LOST:
    "作業が途中で途切れました — 最後の保存地点より後に行ったことを確認してから、新しいメッセージで続けてください。",
  LOGIN_LINK_REQUIRED: `このプロバイダーのアカウントを、同じメールアドレスのコンソールアカウントに自動で連携できません。そのアカウントで使っていた方法でログインしてから、${ACCOUNT.ja} > ${LOGIN_METHODS.ja}で連携してください。その方法でログインできない場合は、オーナーに依頼してください。`,
  SOURCE_DELETED:
    "このセッションが参照した Slack のメッセージが削除されたため、セッションは止まりました。メッセージの送信や再開はできず、閉じることだけができます。",
  MEMORY_REVISION_CURRENT:
    "現在の版は消去できません — 現在の版ではない古い版の内容だけを消去できます。",
  INVITE_EXPIRED:
    "招待は取り消された、新しい招待に置き換わった、または期限切れです — オーナーに新しい招待を依頼してください。",
  INVITE_USED: "すでに使われた招待です — ログイン画面に進んでください。",
  LAST_OWNER:
    "ワークスペースにはオーナーが 1 人以上必要です — 先に他の人をオーナーにしてください。",
  LAST_AGENT_MANAGER:
    "この変更では管理者のいないエージェントが生じます — 先に担当チームに有効なチーム管理者を置いてください。",
  LAST_TEAM_MANAGER:
    "チームには管理者が 1 人以上必要です — 先に別の人をチーム管理者にしてください。",
  MANAGER_SUBJECT_INACTIVE:
    "無効な人や有効なチーム管理者のいないチームは管理者にできません — 有効な人か、チーム管理者がいるチームを選んでください。",
  AGENT_HAS_MANAGER:
    "このエージェントにはすでに管理者がいるか、アーカイブされています — 一覧を確認し直してください。",
  SCOPE_NOT_GRANTABLE:
    "発行する人の現在の権限より広い key は作れず、エージェントの key は承認権限を持てません — scope を狭めて発行し直してください。",
  CREDENTIAL_UNBOUND:
    "接続設定が変わったため開始できませんでした — エージェントの管理者に問い合わせてください。",
  AGENT_NOT_RUNNABLE:
    "このエージェントは現在使えません(一時停止・アーカイブ済み、設定が未承認、または月間予算なし) — エージェントの管理者かワークスペースオーナーに問い合わせてください。",
  CREDENTIAL_REF_IN_USE:
    "この認証情報の名前はすでに別のエージェントの Slack アプリの接続が使っています — 別の名前を選んでください。",
  SELF_PROTECTED:
    "自分のロールやアクセスは自分で変更できません — 他のオーナーに依頼してください。",
  MEMBER_DISABLED:
    "無効化されたメンバーのロールは変更できません — 先に有効化し直してください。",
  ACCOUNT_DISABLED:
    "アカウントが停止されている人です — 先にアカウント停止を解除しないと、ロールの変更や再有効化はできません。",
  AGENT_SETTINGS_UNAVAILABLE:
    "現在の設定のモデル接続が無効になったか、そのモデルが接続から外れました。「詳細設定」で使える接続とモデルを選んで保存し、その設定を使ってください。",
  ALREADY_EXISTS: "同じ名前がすでにあります — 別の slug を選んでください。",
  CATALOG_MISMATCH:
    "このセッションが使うモデル接続、モデル、リポジトリなどに使えなくなったものがあり、入力は処理されませんでした — オーナーに設定の確認を依頼してから、もう一度送ってください。",
  SLACK_NOT_INSTALLED:
    "Slack はまだインストールされていません — オーナーに Slack のインストールを依頼してください。",
  LINK_TEAM_MISMATCH:
    "連携している Slack ワークスペースではありません — 案内されたワークスペースのアカウントでもう一度お試しください。",
  LINK_TAKEN:
    "この Slack アカウントは別のユーザーに連携されています — オーナーに問い合わせてください。",
  LINK_EXISTS:
    "すでに連携している Slack アカウントがあります — 解除してから連携し直してください。",
  AGENT_IDENTITY_TAKEN:
    "この Slack アプリは別のエージェントに接続されています — その接続を取り消してから接続し直してください。",
  NOT_READY:
    "まだ準備ができていません — しばらくしてからもう一度お試しください。",
  CURSOR_EXPIRED:
    "続きの位置の期限が切れました — 最初から読み込み直してください。",
  LEASE_EXPIRED: "実行の占有期限が切れました — 現在の状態を確認してください。",
  STALE_EPOCH: "古い実行からの応答です — 現在の状態を確認してください。",
  PUSH_SOURCE_MISSING:
    "push するリポジトリか保存地点がありません — セッションが一度以上保存されてから、もう一度リクエストしてください。",
  PUSH_REQUEST_OPEN:
    "すでに開いている push リクエストがあります — 先にそのリクエストを判断してください。",
  PUSH_REQUEST_DECIDED:
    "すでに判断済みの push リクエストです — 一覧を再読み込みしてください。",
  PUSH_REQUEST_RESOLVED:
    "すでに判断済みの push リクエストです — 一覧を再読み込みしてください。",
  CHECKPOINT_MOVED:
    "リクエストの後にセッションがまた保存されました — リクエストを拒否して、新しくリクエストしてください。",
  PUSH_NOT_PUSHED:
    "このセッションはこのブランチを push していません — 先に git push で送ってください。",
  PULL_REQUEST_MISSING:
    "このセッションが開いた PR にその番号はありません — 先に PR を開いてください。",
  PULL_REQUEST_MERGED: "マージ済みの PR は閉じることも再オープンもできません。",
  PULL_REQUEST_MERGE_BLOCKED:
    "この PR は今はマージできません — 必須チェック、レビュー、未解決の会話が残っていないか、GitHub で確認してください。",
  PULL_REQUEST_CLOSED:
    "クローズ済みの PR はマージできません — 先に再オープンしてください。",
  GITHUB_REFUSED:
    "プラットフォームがこの GitHub 操作をブロックしました — エージェントの GitHub 設定を確認してください。",
  GITHUB_APP_CONFLICT:
    "別の役割の GitHub App と重なっています — 先に作成用 App を登録し、レビュー用には別の App を選んでください。",
  PENDING_REQUESTS_OPEN:
    "まだ答えていない承認・質問があります — すべてに答えるか、期限が切れてから再開してください。",
  MEMORY_ACCESS_ABOVE_CEILING:
    "ワークスペースの記憶の上限より高い設定です — 上限以下を選ぶか、ワークスペースオーナーに上限を上げてもらってください。",
  TEAM_MANAGES_AGENTS:
    "このチームが担当チームのエージェントがあります — 先にそのエージェントの担当チームを移してください。",
  MCP_SERVER_QUOTA_EXCEEDED:
    "MCP の設定が 1 つのセッションが持てる大きさを超えます — 使っていないサーバーを削除してからやり直してください。",
  DECISION_MODEL_REQUIRED: `判定モデルがないため${RULES.ja}を変更できません — ワークスペースオーナーが${RULES.ja}画面で判定モデルを設定してください。`,
  VARIABLE_UNRESOLVED:
    "このエージェントが使う変数を今は渡せません — ワークスペースオーナーに連絡してください。",
  VERSION_MISMATCH:
    "先に他の人が変更しました — 再読み込みして最新の内容を確認し、もう一度保存してください。",
  PRECONDITION_REQUIRED:
    "保存するには読み込んだバージョンが必要です — 再読み込みしてやり直してください。",
  CONFIG_TOKEN_INVALID:
    "Slack App Configuration Token を使えません — オーナーが新しい token を貼り付けてください。",
  SLACK_APP_CREATING:
    "Slack アプリを作成中です。しばらくしてから、もう一度お試しください。",
  SLACK_APP_GONE:
    "Slack にこのアプリがありません — Slack 画面でアプリを削除し、もう一度インストールしてください。",
  SLACK_LINK_NOT_CONFIGURED: `Slack アカウントの連携はまだ使えません — ワークスペースオーナーに ${SLACK.ja} の設定を依頼してください。`,
  GITHUB_LINK_NOT_CONFIGURED: `GitHub アカウントの連携はまだ使えません — ワークスペースオーナーに ${GITHUB.ja} のユーザー連携の設定を依頼してください。`,
  AGENT_NOT_ACTIVE:
    "現在の設定がないエージェントです — 変更履歴で設定を使ってからもう一度お試しください。",
  SLACK_INSTALL_STATE_INVALID:
    "インストールのリンクは期限切れか、すでに使われています — インストールを最初からやり直してください。",
  SLACK_INSTALL_DENIED:
    "Slack でインストールが許可されませんでした — もう一度始めて「Allow」を押してください。",
  SLACK_INSTALL_REJECTED:
    "Slack の応答がこのエージェントのアプリ・workspace と合わないため保存しませんでした — インストールをやり直してください。",
  SLACK_INSTALL_CONFLICT:
    "この Slack アプリはすでに別の workspace にインストールされています — 先にそちらのインストールを解除してください。",
  GITHUB_UNAVAILABLE:
    "GitHub から App のインストールやリポジトリを取得できませんでした — しばらくしてからもう一度お試しください。続く場合は App のキーを確認してください。",
  INSTALLATION_SUSPENDED:
    "このインストールは GitHub で停止されています — そのアカウントの GitHub インストール設定で再び有効にしてください。",
};

/** Every locale's guidance; `ERROR_GUIDANCE` is the Korean one. */
export const ERROR_GUIDANCE_BY_LOCALE: Readonly<
  Record<Locale, Readonly<Record<ApiErrorCode, string>>>
> = {
  ko: ERROR_GUIDANCE,
  en: ERROR_GUIDANCE_EN,
  ja: ERROR_GUIDANCE_JA,
};

const UNKNOWN_GUIDANCE: Record<Locale, string> = {
  ko: "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요.",
  en: "Something went wrong — try again shortly.",
  ja: "処理できませんでした — しばらくしてからもう一度お試しください。",
};

/** Unknown codes fall back to a neutral instruction rather than raw English. */
export function guidanceFor(
  code: string | undefined,
  locale: Locale = "ko",
): string | undefined {
  if (!code) return undefined;
  // A locale from untyped code would otherwise throw inside an error screen.
  const known = Object.hasOwn(ERROR_GUIDANCE_BY_LOCALE, locale) ? locale : "ko";
  const guidance = ERROR_GUIDANCE_BY_LOCALE[known];
  // `hasOwn`, not a plain lookup: the code arrives from the server, and
  // "__proto__" or "constructor" would otherwise hand React an object.
  if (!Object.hasOwn(guidance, code)) return UNKNOWN_GUIDANCE[known];
  return guidance[code as ApiErrorCode];
}
