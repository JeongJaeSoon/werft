import type {
  Receipt,
  ReceiptOperation,
  ReceiptStatus,
  ReceiptTarget,
} from "@werft-ai/contracts";
import { cn, formatTimestamp } from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import type { Locale } from "../../messages/index.ts";
import {
  receiptOperationEn,
  receiptOperationJa,
} from "../../messages/receipt-operations.ts";
import { useModuleLocale, useModuleMessages } from "../../provider.tsx";
import { guidanceFor } from "../feedback/error-guidance.ts";
import { StatusLabel } from "../status/status-label.tsx";

export const RECEIPT_OPERATION_LABEL: Record<ReceiptOperation, string> = {
  create_session: "세션 시작",
  append_message: "메시지 전송",
  answer: "답변 제출",
  interrupt: "중단 요청",
  pause: "일시 정지 요청",
  close: "보관 요청",
  terminate: "종료 요청",
  resume: "재개 요청",
  recovery_decision: "복구 결정",
  revoke_execution: "실행 권한 회수",
  issue_password_reset: "비밀번호 재설정 링크 발급",
  reset_password: "비밀번호 재설정",
  recover_admin: "admin 복구",
  bootstrap_admin: "첫 오너 생성",
  // Rows written before owner and admin became one role.
  recover_owner: "admin 복구",
  bootstrap_owner: "첫 오너 생성",
  set_primary_owner: "프라이머리 오너 지정",
  transfer_primary_owner: "프라이머리 오너 넘기기",
  lock_login: "로그인 잠금",
  takeover: "세션 인수",
  link_account: "Slack 계정 연결",
  unlink_account: "Slack 계정 연결 해제",
  invite_member: "초대 발급",
  accept_invite: "초대 수락",
  revoke_invite: "초대 회수",
  change_member_role: "역할 변경",
  disable_member: "멤버 비활성화",
  enable_member: "멤버 재활성화",
  disable_user: "계정 정지",
  enable_user: "계정 정지 해제",
  block_member: "멤버 로그인 막기",
  unblock_member: "멤버 로그인 막은 것 풀기",
  finish_disable_member: "비활성 멤버의 남은 접근 정리",
  note_slack_deactivation: "Slack 계정 비활성화 알림",
  unlink_company_account: "회사 계정과 연결 끊김",
  delete_departed_memory: "비활성 멤버의 개인 기억 삭제",
  revoke_mcp_token: "MCP 토큰 폐기 요청",
  confirm_mcp_token_revoked: "MCP 연결을 직접 끊었음",
  create_agent: "에이전트 생성",
  update_agent: "에이전트 수정",
  save_agent_settings: "에이전트 설정 변경",
  create_agent_release: "에이전트 설정 변경",
  activate_agent: "에이전트 설정 전환",
  delete_agent: "에이전트 삭제",
  create_api_key: "API key 발급",
  revoke_api_key: "API key 폐기",
  create_team: "팀 생성",
  rename_team: "팀 이름 변경",
  set_team_managing_channel: "팀 관리 책임 Slack 채널 지정",
  delete_team: "팀 삭제",
  add_team_member: "팀에 추가됨",
  remove_team_member: "팀에서 빠짐",
  set_team_member_role: "팀 역할 변경",
  set_agent_managing_team: "담당 팀 지정",
  keep_agent_api_keys: "에이전트 API 키 계속 쓰기",
  set_team_budget_limit: "팀 월 예산 한도 변경",
  set_agent_budget_limit: "에이전트 월 예산 변경",
  set_agent_usage: "에이전트 사용 범위 변경",
  set_agent_caller_limits: "에이전트 호출자 제한 변경",
  set_agent_access_settings: "에이전트 접근 설정 변경",
  add_agent_manager: "에이전트 관리자 지정",
  remove_agent_manager: "에이전트 관리자 해제",
  add_additional_team: "에이전트에 팀 추가",
  remove_additional_team: "에이전트에 추가한 팀 빼기",
  assign_agent_manager: "관리자 없는 에이전트의 관리자 지정",
  add_agent_admin: "에이전트 관리자 지정",
  remove_agent_admin: "에이전트 관리자 해제",
  assign_ownerless_agent_admin: "관리자 없는 에이전트의 관리자 지정",
  bind_credential: "자격 연결",
  unbind_credential: "자격 연결 해제",
  link_agent_identity: "에이전트 Slack 앱 연결",
  revoke_agent_identity: "에이전트 Slack 앱 연결 회수",
  set_surface_binding: "에이전트 Slack 채널 설정",
  request_surface_binding: "비공개 Slack 채널 승인 요청",
  resolve_surface_binding: "비공개 Slack 채널 승인 결정",
  share_session: "공유 범위 변경",
  request_push: "push 요청",
  decide_push: "push 승인·거부",
  resolve_push: "push 승인·거부",
  push: "push",
  open_pull_request: "PR 열기",
  update_pull_request: "PR 수정",
  comment_pull_request: "PR 코멘트",
  close_pull_request: "PR 닫기",
  reopen_pull_request: "PR 다시 열기",
  merge_pull_request: "PR 병합",
  call_mcp: "원격 MCP 호출",
  create_achievement_category: "성과 구분 만들기",
  update_achievement_category: "성과 구분 변경",
  archive_achievement_category: "성과 구분 보관",
  create_achievement_type: "성과 종류 만들기",
  update_achievement_type: "성과 종류 이름 변경",
  archive_achievement_type: "성과 종류 보관",
  create_achievement_rule: "성과 규칙 만들기",
  update_achievement_rule: "성과 규칙 새 버전 저장",
  disable_achievement_rule: "성과 규칙 사용 중지",
  enable_achievement_rule: "성과 규칙 다시 사용",
  set_achievement_judge: "성과 AI 판정 설정 변경",
  set_web_fetch_preflight: "WebFetch 사전 도메인 확인 변경",
  set_web_search: "웹 검색 변경",
  set_agent_builtin_tools: "에이전트 기본 도구 권한 변경",
  set_agent_web_search: "에이전트 웹 검색 변경",
  set_public_web_read: "공개 웹 읽기 변경",
  set_agent_public_web_read: "에이전트 공개 웹 읽기 변경",
  add_auto_mode_allow_rule: "자동 모드 허용 규칙 추가",
  edit_auto_mode_allow_rule: "자동 모드 허용 규칙 수정",
  delete_auto_mode_allow_rule: "자동 모드 허용 규칙 삭제",
  set_agent_routine_digest: "밤사이 루틴 모음 변경",
  set_new_agent_packages: "새 에이전트의 공개 패키지 받기 변경",
  set_github_setup_skipped: "시작하기의 GitHub 단계 건너뛰기 변경",
  set_channel_reading: "Slack 채널 읽기 변경",
  set_shared_channels: "다른 조직과 함께 쓰는 Slack 채널 설정 변경",
  set_agent_channel_search: "에이전트 Slack 채널 검색 변경",
  set_personal_mcp_review_all: "개인 계정 MCP 결과 검토 변경",
  rename_workspace: "워크스페이스 이름 변경",
  set_workspace_permissions: "워크스페이스 권한 변경",
  set_agent_memory_access: "에이전트 기억 설정 변경",
  set_agent_dm_enabled: "에이전트 개인 대화 설정 변경",
  create_routine: "루틴 만들기",
  pause_routine: "루틴 멈춤",
  resume_routine: "루틴 다시 켜기",
  save_routine_instructions: "루틴 지시 저장",
  edit_routine: "루틴 고치기",
  run_routine: "루틴 지금 실행",
  delete_routine: "루틴 삭제",
  set_routine_channels: "둘러보기가 볼 채널 변경",
  cancel_follow_up: "다시 확인 끄기",
  arm_wait: "기다리기 걸기",
  hand_off_work: "다른 에이전트에게 맡기기",
  cancel_wait: "기다리기 끄기",
  rearm_wait: "기다리기 다시 걸기",
  interject_look_around: "둘러보기 세션에 요청이 들어옴",
  stop_archived_code_channel: "코드 채널이 보관됨",
  archive_deleted_code_channel: "삭제한 대화의 코드 채널 보관",
  allow_package: "차단된 패키지 허용",
  end_package_allowance: "패키지 허용 취소",
  resolve_package_alert: "악성 패키지 조치 완료",
  set_memory_ceiling: "워크스페이스 기억 상한 변경",
  set_audit_retention: "감사 기록 표시 기간 변경",
  set_audit_slack_text: "감사 보기의 Slack 원문 가림 변경",
  rejudge_session: "성과 다시 판정",
  review_achievement: "성과 확인·거절",
  set_env_variable: "변수 저장",
  delete_env_variable: "변수 삭제",
  set_env_variable_grants: "변수를 쓸 에이전트 변경",
  resolve_session_env: "세션에 변수 전달",
  reject_session_env: "세션 변수 전달 거절",
  resolve_session_engine_settings: "세션에 적용한 저장 규칙 평가",
  set_workspace_engine_settings: "워크스페이스 엔진 규칙 변경",
  set_agent_engine_settings: "에이전트 엔진 규칙 변경",
  register_extension: "확장 번들 등록",
  approve_extension: "확장 번들 검토 결과 변경",
  attach_extension: "확장 번들 연결",
  detach_extension: "확장 번들 연결 해제",
  archive_extension: "스킬 버전 보관",
  revert_extension: "스킬 현재 버전 되돌리기",
  update_extension_sync: "스킬 Git 동기화 설정 변경",
  register_skill_repository: "스킬 저장소 등록",
  remove_skill_repository: "스킬 저장소 제거",
  update_skill_repository_ref: "스킬 저장소 ref 변경",
  update_skill_repository_access: "스킬 저장소를 App 설치로 읽기",
  set_skill_repository_switch: "저장소 스킬 켜기·끄기",
  acknowledge_skill_repository_notice: "저장소 스킬 업데이트 알림 확인",
  create_login_provider: "로그인 공급자 추가",
  update_login_provider: "로그인 공급자 설정 변경",
  refresh_login_provider_discovery: "로그인 공급자 discovery 다시 확인",
  set_login_provider_secret: "로그인 공급자 client secret 저장",
  test_login_provider: "로그인 공급자 테스트 로그인 통과",
  enable_login_provider: "로그인 공급자 켜기",
  disable_login_provider: "로그인 공급자 끄기",
  delete_login_provider: "로그인 공급자 삭제",
  connect_login_directory: "자동 비활성화 연결",
  confirm_login_directory: "이미 비활성화된 사람 반영",
  disconnect_login_directory: "자동 비활성화 끄기",
  link_login_method: "로그인 방법 연결",
  unlink_login_method: "로그인 방법 연결 해제",
  rename_self: "자기 이름 변경",
  set_password_login: "비밀번호 로그인 설정",
  set_emergency_admin: "비상 로그인 담당(이전 설정) 지정",
  set_credential_lifetimes: "로그인·API 키 최대 수명 변경",
  apply_credential_lifetimes: "만료 없는 API 키에 최대 수명 적용",
  update_slack_settings: "Slack 이벤트 주소 변경",
  update_github_webhook_settings: "GitHub webhook 주소 변경",
  update_installation_config: "실행 설정 변경",
  connect_monitoring: "모니터링 연결",
  disconnect_monitoring: "모니터링 연결 해제",
  revoke_conversation_runtime_token: "대화 runtime 토큰 회수",
  delete_conversation_runtime_token: "대화 runtime 토큰 삭제",
  enroll_conversation_runtime_token: "응답 서버 등록",
  expire_conversation_runtime_token: "응답 없는 응답 서버 등록 해제",
  set_github_app: "GitHub App 등록",
  delete_github_app: "GitHub App 삭제",
  mint_github_token: "GitHub 토큰 발급",
  set_github_ceiling: "에이전트 GitHub 권한 상한 변경",
  set_github_pull_request_settings: "PR 서식 설정 변경",
  set_agent_pull_request_settings: "에이전트 PR 서식 설정 변경",
  add_repository: "저장소 추가",
  resolve_repository: "저장소 고르기",
  set_repository_branch: "저장소 기본 브랜치 변경",
  set_repository_github_app: "저장소 GitHub App 고정",
  remove_repository: "저장소 제거",
  import_repository: "저장소 가져오기",
  import_connection: "모델 연결 가져오기",
  import_mcp_server: "MCP 서버 가져오기",
  create_connection: "모델 연결 만들기",
  create_mcp_server: "MCP 서버 만들기",
  set_settings_credential: "설정 자격 증명 값 바꾸기",
  set_connection_auto_mode: "모델 연결 자동 모드 판정",
  set_connection_models: "모델 연결의 모델 목록 변경",
  set_connection_model_billing: "모델 연결의 모델별 과금 변경",
  disable_connection: "모델 연결 사용 중지",
  enable_connection: "모델 연결 다시 사용",
  retry_connection: "거절된 모델 연결 다시 시도",
  disable_mcp_server: "MCP 서버 사용 중지",
  set_mcp_server_workspaces: "MCP 서버 워크스페이스 변경",
  set_agent_github: "에이전트 GitHub 사용 변경",
  set_agent_mcp: "에이전트 MCP 설정 변경",
  set_agent_workspace_mcp: "에이전트 워크스페이스 MCP 서버 변경",
  set_agent_workspace_mcp_tools: "에이전트 MCP 도구 권한 변경",
  review_pull_request: "PR 리뷰",
  dispatch_workflow: "워크플로 실행",
  rerun_workflow: "워크플로 재실행",
  github_mention: "GitHub에서 에이전트 부르기",
  answer_comment: "GitHub 댓글에 답하기",
  attach_repository: "저장소 붙이기",
  set_github_packages_token: "GitHub Packages 토큰 등록",
  delete_github_packages_token: "GitHub Packages 토큰 삭제",
  set_github_packages_allowlist: "GitHub Packages 허용 목록 변경",
  fetch_github_package: "GitHub Packages 패키지 받기",
  fetch_package: "패키지 받기 거절",
  create_workspace_mcp_server: "워크스페이스 MCP 서버 추가",
  delete_workspace_mcp_server: "워크스페이스 MCP 서버 삭제",
  set_workspace_mcp_credential: "워크스페이스 MCP 서버 인증 정보 변경",
  create_api_connection: "API 연결 만들기",
  update_api_connection: "비밀 값이 붙는 요청 변경",
  set_api_connection_key: "API 연결 키 저장",
  delete_api_connection: "API 연결 삭제",
  set_agent_api_connection: "에이전트 API 연결 켜기·끄기",
  connect_workspace_mcp_server: "워크스페이스 MCP 서버 연결",
  disconnect_workspace_mcp_server: "워크스페이스 MCP 서버 연결 끊기",
  set_workspace_mcp_tools: "워크스페이스 MCP 도구 권한 변경",
  read_workspace_mcp_tools: "워크스페이스 MCP 서버의 도구 바뀜",
  set_workspace_mcp_default_install: "워크스페이스 MCP 서버 기본 설치 변경",
  set_workspace_mcp_accepted_auth_kinds:
    "워크스페이스 MCP 서버가 받는 인증 방식 변경",
  set_workspace_mcp_connection_layers:
    "워크스페이스 MCP 서버가 받는 연결의 주인 변경",
  set_mcp_default_folder: "새 파일의 기본 저장 폴더 변경",
  set_skill_default_install: "스킬 기본 설치 변경",
  allow_egress_destination: "허용한 주소 추가",
  remove_egress_destination: "허용한 주소 삭제",
  request_egress_destination: "막힌 주소 허용 요청",
  decide_egress_request: "주소 허용 요청 처리",
  revoke_egress_token:
    "출발 주소 바뀜: 이 attempt 동안 허용한 주소를 더 쓸 수 없음",
  create_egress_ca: "HTTPS 풀기 CA 만들기",
  rotate_egress_ca: "HTTPS 풀기 CA 돌리기",
  delete_conversation_records: "대화 기록 삭제",
  set_slack_allowed_bots: "Slack 허용 봇 변경",
  resolve_unknown_budget: "금액을 모르는 호출을 쓴 것으로 처리",
  adjust_unknown_budget: "늦게 온 실제 금액으로 맞춤",
  approve_slack_notice: "Slack 고지 승인",
  revoke_slack_notice: "Slack 고지 승인 철회",
  set_conversation_rollout: "에이전트 대화 스위치 변경",
  set_agent_proactive: "에이전트 먼저 제안하기 변경",
  emergency_stop_surface_binding: "에이전트 채널 긴급 정지",
  emergency_stop_agent: "에이전트 긴급 정지",
  reenable_agent: "에이전트 긴급 정지 풀기",
  emergency_stop_workspace: "워크스페이스 긴급 정지",
  reenable_workspace: "워크스페이스 긴급 정지 풀기",
  refuse_egress: "워크스페이스 긴급 정지로 외부 접속 거절",
  revert_memory_file: "에이전트 기억 파일 되돌리기",
  purge_memory_file: "에이전트 기억 파일 영구 삭제",
  release_memory_file: "에이전트 기억 파일 격리 풀기",
  move_memory_file: "에이전트 기억 파일 폴더로 옮기기",
  move_memory_file_back: "에이전트 기억 파일 옮기기 되돌리기",
  edit_memory_file: "에이전트 기억 파일 고치기",
  delete_memory_file_lines: "에이전트 기억 파일 일부 삭제",
  erase_memory_revision: "에이전트 기억 파일 옛 판 내용 삭제",
  delete_memory_again: "서버 시작 때 에이전트 기억 다시 삭제",
  delete_inactive_session: "오래 쓰지 않은 세션 숨기기",
  restore_inactive_session: "숨긴 세션 다시 보이기",
  purge_inactive_session: "숨긴 세션의 내용 삭제",
  defer_inactive_session: "숨긴 세션 삭제 미루기",
  hide_conversation: "대화 숨기기",
  restore_conversation: "숨긴 대화 다시 보이기",
  refuse_hide_request: "대화 숨기기 부탁 거절",
  schedule_conversation_deletion: "대화 삭제 예약",
  cancel_conversation_deletion: "대화 삭제 취소",
  release_conversation_deletions: "대화 삭제 예약 풀림",
  delete_conversation: "대화 삭제",
  set_slack_secret: "Slack 비밀값 설정",
  delete_slack_app: "Slack 앱 삭제",
  recheck_slack_app_delete: "Slack 앱 삭제 다시 확인",
  recreate_slack_app: "Slack 앱 다시 만들기",
  install_slack_system_app: "Slack에 Werft 알림 앱 설치",
  disconnect_slack_system_app: "Werft 알림 앱의 Slack 연결 해제",
  start_slack_app_approval: "Slack 앱 승인 시작",
  approve_slack_app: "Slack 앱 승인",
  delete_slack_secret: "Slack 비밀값 삭제",
};

/** What each receipt operation is called, in each language. */
export const RECEIPT_OPERATION_LABELS: Record<
  Locale,
  Record<ReceiptOperation, string>
> = {
  ko: RECEIPT_OPERATION_LABEL,
  en: receiptOperationEn,
  ja: receiptOperationJa,
};

export type ReceiptTimestamps = Pick<Receipt, "created_at" | "updated_at">;
export type ReceiptError = Receipt["error"];

export interface ReceiptSummaryProps {
  /** A name this build does not know is shown as stored. */
  readonly operation: string;
  readonly status: ReceiptStatus;
  readonly target: ReceiptTarget;
  readonly timestamps: ReceiptTimestamps;
  readonly error?: ReceiptError | undefined;
  /** Trailing slot: `ReceiptLink`, a retry button, whatever the screen owns. */
  readonly action?: ReactNode | undefined;
  readonly className?: string | undefined;
  /** The language of the operation name and error guidance; the provider's when omitted. */
  readonly locale?: Locale | undefined;
}

/**
 * Draws the receipt the server returned. It never infers a status: 접수(accepted)
 * is not completion, and `unknown` stays `unknown`.
 */
export function ReceiptSummary({
  operation,
  status,
  target,
  timestamps,
  error,
  action,
  className,
  locale,
}: ReceiptSummaryProps): JSX.Element {
  const providerLocale = useModuleLocale();
  const shown =
    locale && Object.hasOwn(RECEIPT_OPERATION_LABELS, locale)
      ? locale
      : providerLocale;
  const messages = useModuleMessages();
  const operations = RECEIPT_OPERATION_LABELS[shown];
  const guidance = guidanceFor(error?.code, shown);

  return (
    <div className={cn("werft-receipt", className)} data-status={status}>
      <div className="werft-receipt__head">
        <span className="werft-receipt__operation">
          {Object.hasOwn(operations, operation)
            ? operations[operation as ReceiptOperation]
            : operation}
        </span>
        <StatusLabel axis="receipt" state={status} />
      </div>

      <dl className="werft-receipt__target">
        {"session_id" in target ? (
          <>
            <div className="werft-receipt__field">
              <dt>{messages["receipt.field.session"]}</dt>
              <dd className="werft-receipt__id">{target.session_id}</dd>
            </div>
            {target.turn_id ? (
              <div className="werft-receipt__field">
                <dt>{messages["receipt.field.turn"]}</dt>
                <dd className="werft-receipt__id">{target.turn_id}</dd>
              </div>
            ) : null}
            {target.request_id ? (
              <div className="werft-receipt__field">
                <dt>{messages["receipt.field.request"]}</dt>
                <dd className="werft-receipt__id">{target.request_id}</dd>
              </div>
            ) : null}
          </>
        ) : "user_id" in target ? (
          <div className="werft-receipt__field">
            <dt>{messages["receipt.field.user"]}</dt>
            <dd className="werft-receipt__id">{target.user_id}</dd>
          </div>
        ) : (
          // A mutation outside a session names its resource instead.
          // The kind shows raw until a screen actually renders one of these.
          <div className="werft-receipt__field">
            <dt>{messages["receipt.field.target"]}</dt>
            <dd className="werft-receipt__id">
              {target.resource.kind} · {target.resource.id}
            </dd>
          </div>
        )}
      </dl>

      {error ? (
        <p className="werft-receipt__error">
          <span className="werft-receipt__guidance">{guidance}</span>
          <span className="werft-receipt__detail">
            {error.code} · {error.message}
          </span>
        </p>
      ) : null}

      <div className="werft-receipt__foot">
        <span className="werft-receipt__times">
          {messages["receipt.createdAt"]}{" "}
          <time dateTime={timestamps.created_at}>
            {formatTimestamp(timestamps.created_at)}
          </time>
          {timestamps.updated_at !== timestamps.created_at ? (
            <>
              {messages["receipt.updatedAt"]}
              <time dateTime={timestamps.updated_at}>
                {formatTimestamp(timestamps.updated_at)}
              </time>
            </>
          ) : null}
        </span>
        {action}
      </div>
    </div>
  );
}
