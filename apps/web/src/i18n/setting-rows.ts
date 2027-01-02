/**
 * The words of each setting under its id: `name` wherever it is named, `row`
 * the line on its row, `hint` and `detail` in its window, and `refused` for
 * what stays off while no saved value can be used.
 */
export const settingRowsKo = {
  "setting.workspace_name.name": "워크스페이스 이름",
  "setting.memory_ceiling.name": "기억 사용 범위",
  "setting.web_search.name": "웹 검색 사용",
  "setting.web_search_domains.name": "검색 도메인 목록",
  "setting.public_web_read.name": "공개 웹 읽기",
  "setting.web_fetch_preflight.name": "도메인 사전 확인",
  "setting.new_agent_packages.name": "새 에이전트의 공개 레지스트리 사용",
  "setting.channel_history_days.name": "처음 읽는 기간",
  "setting.channel_history_posts.name": "한 번에 읽는 글 수",
  "setting.channel_search.name": "공개 채널 검색",
  "setting.shared_channel_calls.name": "에이전트 호출",
  "setting.shared_channel_tools.name": "연결 도구 사용",
  "setting.shared_channel_files.name": "파일 업로드",
  "setting.slack_events_address.name": "수신 주소",
  "setting.audit_retention_days.name": "표시 기간",
  "setting.achievement_judge.name": "AI 판정 설정",
  "setting.github_ceiling.name": "GitHub 기능",
  "setting.github_webhook_address.name": "수신 주소",
  "setting.github_user_link_app.name": "멤버 계정 연결",
  "setting.kill_switch.name": "모든 에이전트 긴급 정지",
  "setting.web_session_max_days.name": "로그인",
  "setting.personal_key_max_days.name": "개인 API 키",
  "setting.agent_key_max_days.name": "에이전트 키",
  "setting.password_login.name": "비밀번호로 로그인할 수 있는 사람",
  "setting.audit_slack_text_hidden.name": "Slack 원문 표시",

  // No screen sets these; a settings file carries them.
  "setting.github_repository_ceiling.name": "에이전트가 쓸 수 있는 저장소",
  "setting.pending_request_park_after_sec.name":
    "기다리는 질문이 실행 자리를 비우기까지",
  "setting.parked_request_ttl_sec.name": "실행 자리를 비운 질문의 답변 기한",
  "setting.slack_events_global_per_minute.name":
    "1분에 받는 Slack 이벤트(전체)",
  "setting.slack_events_agent_per_minute.name":
    "1분에 받는 Slack 이벤트(에이전트마다)",
  "setting.slack_events_bot_per_minute.name":
    "1분에 받는 다른 봇의 글(에이전트마다)",
  "setting.task_proposal_open_sec.name": "작업 제안을 열어 두는 시간",

  "setting.pending_request_ttl_sec.name": "답변 대기 시간",
  "setting.pending_request_ttl_sec.hint":
    "세션이 권한이나 질문의 답을 기다립니다. 답이 없으면 요청을 닫습니다.",
  "setting.pending_request_ttl_sec.row": "답이 없으면 요청을 닫습니다.",
  "setting.pending_request_ttl_sec.detail":
    "저장하면 다음 요청부터 적용됩니다. 이미 기다리는 요청은 처음 받은 시간을 그대로 씁니다.",
  "setting.pending_request_ttl_sec.refused":
    "세션의 권한 요청과 질문을 받지 않습니다.",
  "setting.turn_stall_after_sec.name": "무응답 제한 시간",
  "setting.turn_stall_after_sec.hint":
    "모델이나 도구에서 아무것도 오지 않는 시간입니다. 긴 빌드를 돌리면 더 길게 잡습니다.",
  "setting.turn_stall_after_sec.row":
    "모델이나 도구에서 아무것도 오지 않는 시간입니다.",
  "setting.turn_stall_after_sec.detail":
    "넘으면 그 턴만 실패로 끝내고, 세션은 다음 입력을 받습니다. 사람의 답을 기다리는 동안은 세지 않습니다. 저장하면 다음 턴부터 적용됩니다.",
  "setting.turn_stall_after_sec.refused": "작업자에게 새 턴을 넘기지 않습니다.",
  "setting.provider_max_retries.name": "모델 요청 재시도 횟수",
  "setting.provider_max_retries.hint":
    "모델 요청이 실패하면 이만큼 다시 보냅니다.",
  "setting.provider_max_retries.detail":
    "0이면 다시 보내지 않습니다. 저장하면 그 뒤에 띄우는 작업자부터 적용됩니다. 쉬고 있는 작업자는 바로 내리고, 일하는 작업자는 하던 턴을 마친 뒤 내립니다.",
  "setting.provider_max_retries.refused":
    "새 작업자를 띄우지 않습니다. 이미 값을 받은 작업자는 그 값으로 계속 돕니다.",
  "setting.worker_idle_sec.name": "유휴 제한 시간",
  "setting.worker_idle_sec.hint":
    "할 일이 없는 세션이 이 시간이 지나면 자리를 비웁니다. 다음 말이 오면 저장한 곳에서 이어 갑니다.",
  "setting.worker_idle_sec.row": "할 일이 없으면 자리를 비우는 시간입니다.",
  "setting.worker_idle_sec.detail":
    "기다리는 동안 작업자는 실행 자리를 쥐고 있습니다. 저장하면 다음에 뜨는 작업자부터 적용되고, 떠 있는 작업자는 뜰 때 받은 값을 씁니다.",
  "setting.worker_idle_sec.refused":
    "새 작업자를 띄우지 않습니다. 떠 있는 작업자는 뜰 때 받은 값으로 계속 돕니다.",
  "setting.session_cost_limit_usd.name": "세션당 최대 비용",
  "setting.session_cost_limit_usd.hint":
    "이 금액을 다 쓰면 그 세션에는 더 맡기지 않습니다.",
  "setting.session_cost_limit_usd.row":
    "다 쓰면 그 세션에는 더 맡기지 않습니다.",
  "setting.session_cost_limit_usd.detail":
    "저장하면 10초 안에 적용됩니다. 내린 값은 일하는 세션의 다음 모델 호출부터 막고, 올린 값은 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "setting.session_cost_limit_usd.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "setting.session_token_limit.name": "세션당 최대 토큰",
  "setting.session_token_limit.hint": "제한이 없으면 비용만 봅니다.",
  "setting.session_token_limit.detail":
    "0이면 제한이 없습니다. 저장하면 10초 안에 적용됩니다. 내린 값은 일하는 세션의 다음 모델 호출부터 막고, 올린 값은 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "setting.session_token_limit.zero": "제한 없음",
  "setting.session_token_limit.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "setting.session_title_by_model.name": "모델이 세션 제목 짓기",
  "setting.session_title_by_model.hint":
    "모델을 한 번 더 부릅니다. 끄면 첫 글이 제목이 됩니다.",
  "setting.session_title_by_model.detail":
    "저장하면 10초 안에 적용됩니다. 이미 있는 제목은 바뀌지 않습니다.",
  "setting.session_title_by_model.refused":
    "모델이 제목을 짓지 않고, 첫 글이 제목으로 남습니다.",
  "setting.budget_time_zone.name": "예산 시간대",
  "setting.budget_time_zone.hint":
    "예산의 한 달이 시작하는 매월 1일 0시의 기준입니다. 바꾸면 다음 달부터 적용됩니다.",
  "setting.budget_time_zone.row": "바꾸면 다음 달부터 적용됩니다.",
  "setting.budget_time_zone.detail":
    "IANA 시간대 이름(예: Asia/Seoul)만 고를 수 있습니다. 이번 달은 지금 경계 그대로 셉니다. 이 서버의 모든 워크스페이스에 적용됩니다.",
  "setting.budget_time_zone.pending":
    "{date}부터 {zone} 시간대로 달을 나눕니다. 그 전까지는 {previous} 기준입니다.",
  "setting.budget_time_zone.refused":
    "예산 계정이 달을 정하지 못해 모델 호출이 거절됩니다.",
  "setting.budget_time_zone.invalid":
    "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
  "setting.queue_owner_share_percent.name": "사람·에이전트별 자리 비율",
  "setting.queue_owner_share_percent.hint":
    "이보다 많이 쓰는 쪽이 먼저 내줍니다. 최소 한 자리는 씁니다.",
  "setting.queue_owner_share_percent.row":
    "이보다 많이 쓰는 쪽이 먼저 자리를 내줍니다.",
  "setting.queue_owner_share_percent.detail":
    "기준보다 많이 쓰는 사람이나 에이전트는, 기준보다 적게 쓰는 다른 쪽이 기다리면 턴이 끝날 때 바로 자리를 내줍니다. 저장하면 10초 안에 적용됩니다. 도는 턴은 끊지 않습니다.",
  "setting.queue_owner_share_percent.refused":
    "새 작업자를 띄우지 않고, 작업자에게 새 턴을 넘기지 않습니다.",
  "setting.warm_seats.name": "예비 실행 자리",
  "setting.warm_seats.hint":
    "새로 온 사람이 바로 시작하도록 작업자를 미리 띄워 둡니다. 예비 자리에서 시작한 세션이 첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어집니다.",
  "setting.warm_seats.row":
    "미리 띄워 둡니다. 첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어집니다.",
  "setting.warm_seats.detail":
    "실행 자리 수와 따로 세고, 쓰지 않는 동안에도 서버의 CPU와 메모리를 차지합니다. Docker를 쓰는 세션은 전처럼 새 작업자로 시작합니다. Kubernetes 설치에서만 씁니다. 저장하면 10초 안에 적용됩니다. 수를 줄이면 아직 세션을 받지 않은 작업자부터 내립니다.",
  "setting.warm_seats.refused": "작업자를 미리 띄우지 않습니다.",
  "setting.turn_yield_enabled.name": "긴 작업의 자리 양보",
  "setting.turn_yield_enabled.hint":
    "짧은 작업이 기다리면 긴 작업이 잠시 멈췄다가 나중에 이어 갑니다.",
  "setting.turn_yield_enabled.detail": "저장하면 10초 안에 적용됩니다.",
  "setting.turn_yield_enabled.refused":
    "오래 돈 턴에 양보를 요청하지 않습니다.",
  "setting.workspace_stopped_ttl_sec.name": "멈춘 세션의 작업 공간 보관 기간",
  "setting.workspace_stopped_ttl_sec.hint":
    "지나면 삭제하고, 다시 시작하면 저장본에서 되살립니다.",
  "setting.workspace_stopped_ttl_sec.detail":
    "0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 삭제합니다.",
  "setting.workspace_stopped_ttl_sec.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "setting.workspace_paused_ttl_sec.name":
    "일시 정지한 세션의 작업 공간 보관 기간",
  "setting.workspace_paused_ttl_sec.hint":
    "되살릴 저장본이 있을 때만 삭제합니다.",
  "setting.workspace_paused_ttl_sec.detail":
    "일시 정지한 때부터 셉니다. 0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 삭제합니다.",
  "setting.workspace_paused_ttl_sec.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "setting.workspace_detached_ttl_sec.name": "쉬는 세션의 작업 공간 보관 기간",
  "setting.workspace_detached_ttl_sec.hint": "자리를 비운 뒤부터 셉니다.",
  "setting.workspace_detached_ttl_sec.detail":
    "마지막 일까지 저장본에 담긴 세션만 삭제하고, 다음 말이 오면 그 저장본에서 되살립니다. 0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다.",
  "setting.workspace_detached_ttl_sec.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "setting.workspace_enforce.name": "용량 초과 시 동작",
  "setting.workspace_enforce.hint":
    "작업 공간이 용량을 넘었을 때 기록만 남길지, 일을 멈출지, 용량을 재지 않을지 고릅니다.",
  "setting.workspace_enforce.detail":
    "기록만 남김: 넘은 것을 로그에 남기고 일은 계속합니다. 일을 멈춤: 넘은 턴을 멈춥니다. 재지 않음: 용량을 보지 않습니다. 저장하면 그 뒤에 세션을 받는 작업자부터 적용됩니다.",
  "setting.workspace_enforce.option.warn": "기록만 남김",
  "setting.workspace_enforce.option.fail": "일을 멈춤",
  "setting.workspace_enforce.option.off": "재지 않음",
  "setting.workspace_enforce.refused":
    "작업자가 세션을 받지 않아 세션이 시작되지 않습니다.",
  "setting.checkpoint_workspace_limit_bytes.name": "저장본 최대 크기",
  "setting.checkpoint_workspace_limit_bytes.hint":
    "중간 저장의 크기입니다. 넘으면 스레드에 알립니다.",
  "setting.checkpoint_workspace_limit_bytes.detail":
    "커밋한 것과 커밋하지 않은 파일을 합해 셉니다. .gitignore로 무시한 파일은 저장하지 않습니다. 넘으면 그 세션은 쉬고 있어도 자리를 놓지 않습니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다. 저장하면 세션이 다음에 작업자를 받을 때 적용됩니다.",
  "setting.checkpoint_workspace_limit_bytes.refused":
    "세션을 새로 띄우거나 다시 시작하지 않습니다.",
  "setting.storage_limit_bytes.name": "메시지 저장 용량",
  "setting.storage_limit_bytes.hint":
    "서버 전체의 합입니다. 넘으면 새 메시지를 받지 않습니다.",
  "setting.storage_limit_bytes.row": "넘으면 새 메시지를 받지 않습니다.",
  "setting.storage_limit_bytes.detail":
    "저장하면 10초 안에 다음 메시지부터 적용됩니다. 이미 보관한 메시지는 지우지 않습니다.",
  "setting.storage_limit_bytes.refused": "새 세션과 메시지를 받지 않습니다.",
  "setting.session_archiving.name": "기록 옮기기",
  "setting.session_archiving.hint":
    "오래 쉰 세션의 기록을 파일 저장소로 옮깁니다.",
  "setting.session_archiving.detail":
    "그 기간보다 오래된 모델 호출도 함께 옮깁니다. 옮긴 뒤에도 화면에 그대로 보입니다. 세션의 기록은 운영자가 되돌릴 수 있고, 모델 호출은 되돌리는 방법이 없습니다. 옮기는 작업은 운영자가 정한 일정(기본 매주)에 돌고, 작업을 끈 설치에서는 이 값을 쓰지 않습니다. 저장하면 다음 실행부터 적용됩니다.",
  "setting.session_archiving.days": "쉰 기간",
  "setting.session_archiving.option.off": "옮기지 않음",
  "setting.session_archiving.option.count": "건수만 확인",
  "setting.session_archiving.option.move": "실제로 옮기기",
  "setting.session_archiving.note.count":
    "옮길 세션·이벤트·모델 호출·바이트 수를 로그에 남기고 아무것도 바꾸지 않습니다.",
  "setting.session_archiving.note.move":
    "파일 저장소로 옮기고 데이터베이스에서 지웁니다.",
  "setting.session_archiving.refused":
    "옮기는 작업이 아무것도 옮기지 않고 실패로 끝납니다.",
  "setting.audit_export_enabled.name": "감사 기록 사본",
  "setting.audit_export_enabled.hint":
    "이 서버의 모든 워크스페이스의 감사 기록을 파일 저장소에 복사합니다. 켜기 전의 기록도 갑니다.",
  "setting.audit_export_enabled.detail":
    "비밀 값은 가립니다. 저장하면 1분 안에 적용됩니다. 끄면 새 사본을 만들지 않고, 이미 만든 사본은 남습니다. 끈 동안의 기록은 다시 켜면 갑니다.",
  "setting.audit_export_enabled.refused": "감사 기록의 사본을 만들지 않습니다.",
  "setting.session_cleanup_after_days.name": "안 쓰는 세션 삭제",
  "setting.session_cleanup_after_days.hint":
    "이 기간 동안 쓰지 않은 세션을 삭제합니다. 7일 안에 취소할 수 있습니다.",
  "setting.session_cleanup_after_days.detail":
    "이 기간 동안 쓰지 않은 세션은 삭제 예정이 되고, 그때 Slack 스레드와 숨긴 대화 목록으로 알립니다. 7일 안에 그 스레드에 글을 쓰거나, 삭제를 취소하거나, 대화를 숨기면 남습니다. 그 뒤 하루 안에 세션의 기록과 파일이 지워지고 되돌릴 수 없습니다. 지금까지 나눈 글, 감사 기록, 비용 기록, PR 목록은 남습니다. 하루에 한 번 확인하므로, 저장하면 하루 안에 적용됩니다. 끄거나 기간을 늘리면, 새 설정으로는 삭제할 때가 아닌 세션의 예정이 풀립니다. 이미 삭제가 시작된 세션은 되살릴 수 없습니다.",
  "setting.session_cleanup_after_days.zero": "삭제하지 않음",
  "setting.session_cleanup_after_days.refused":
    "안 쓰는 세션을 삭제하지 않습니다.",
  "setting.output_retention_days.name": "결과물 보존 기간",
  "setting.output_retention_days.hint":
    "이 워크스페이스에만 적용됩니다. 기간이 지나면 버전째 삭제되어 내려받을 수 없습니다. 세션의 작업 파일과 Slack에 이미 올린 파일은 남습니다.",
  "setting.output_retention_days.never": "삭제하지 않음",
  "setting.output_retention_days.lost":
    "기간이 지나 삭제된 파일은 되살릴 수 없습니다.",
  "setting.output_retention_days.new":
    "바꾸면 새로 모이는 결과물부터 적용됩니다. 이미 모인 결과물에는 적용되지 않습니다.",
  "setting.output_retention_days.off":
    "이미 정해진 삭제 예정도 모두 취소됩니다. 나중에 기간을 다시 골라도 그 결과물에는 적용되지 않습니다.",
  "setting.slack_close_links.name": "종료된 세션의 Slack 연결 해제",
  "setting.slack_close_links.hint":
    "그 스레드에서 다시 부르면 새 세션이 시작됩니다.",
  "setting.slack_close_links.detail": "저장하면 10초 안에 적용됩니다.",
  "setting.slack_close_links.refused": "스레드 연결을 끊지 않습니다.",
  "setting.packages_min_release_age_days.name": "새 패키지 버전 대기 기간",
  "setting.packages_min_release_age_days.hint":
    "npm, PyPI, RubyGems, Go, crates.io, Maven Central의 새 버전은 이 기간이 지나야 내려받습니다.",
  "setting.packages_min_release_age_days.row":
    "새로 나온 버전은 이 기간이 지나야 내려받습니다.",
  "setting.packages_min_release_age_days.detail":
    "기간이 안 된 버전은 받기가 거절됩니다. 심각·높음 취약점을 고친 버전은 기다리지 않습니다. 기본 브랜치의 잠금 파일에 적힌 버전은 해시가 맞을 때 기다리지 않습니다. GitHub 등 다른 곳에서 받는 것에는 적용되지 않습니다. 0이면 기다리지 않습니다. 악성으로 알려진 버전은 0이어도 거절합니다. 저장하면 10초 안에 적용됩니다.",
  "setting.packages_min_release_age_days.refused":
    "공개 저장소의 패키지 받기를 거절합니다. 코드 저장소 받기는 계속합니다.",
  "setting.checkpoint_gc_dry_run.name": "저장본 정리: 건수만 확인",
  "setting.checkpoint_gc_dry_run.hint":
    "끄면 세션마다 지금 것과 그 앞의 셋만 남깁니다.",
  "setting.checkpoint_gc_dry_run.detail": "저장하면 다음 정리부터 적용됩니다.",
  "setting.checkpoint_gc_dry_run.refused":
    "저장본 정리가 아무것도 지우지 않고 실패로 끝납니다.",
  "setting.reconciler_dry_run.name": "상태 복구: 기록만 남김",
  "setting.reconciler_dry_run.hint":
    "켜 둔 동안에는 끊긴 세션 되돌리기와 정산이 쌓입니다.",
  "setting.reconciler_dry_run.detail":
    "저장하면 10초 안에 다음 회차부터 적용됩니다.",
  "setting.reconciler_dry_run.refused":
    "어긋난 상태를 고치는 작업이 회차마다 건너뜁니다.",
  "setting.slack_channel_kind_check_interval_hours.name":
    "채널 공개 여부 확인 주기",
  "setting.slack_channel_kind_check_interval_hours.hint":
    "놓친 변경이 있으면 세션을 채널에 맞춥니다.",
  "setting.slack_channel_kind_check_interval_hours.detail":
    "바꾼 값은 다음 확인부터 적용됩니다.",
  "setting.slack_channel_kind_check_interval_hours.refused":
    "채널을 다시 확인하지 않습니다.",
  "setting.packages_redirect_hosts.name": "패키지 파일 추가 주소",
  "setting.packages_redirect_hosts.hint":
    "저장소가 다른 곳으로 넘기는 파일과 LFS 파일은 여기 적은 곳에서만 받습니다.",
  "setting.packages_redirect_hosts.row":
    "저장소가 다른 곳으로 넘기는 파일은 여기 적은 곳에서만 받습니다.",
  "setting.packages_redirect_hosts.detail":
    "한 줄에 호스트:포트 하나씩 적습니다. 적지 않은 주소와 사설 주소에서는 받지 않고, 로그인 정보는 함께 보내지 않습니다. 저장하면 몇 초 안에 적용됩니다.",
  "setting.packages_redirect_hosts.refused":
    "패키지 저장소가 넘겨주는 파일과 LFS 파일을 어디에서도 받아 오지 않습니다.",
  "setting.packages_redirect_hosts.invalid":
    "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 {max}개까지 적으세요.",
};

export const settingRowsEn: Record<keyof typeof settingRowsKo, string> = {
  "setting.workspace_name.name": "Workspace name",
  "setting.memory_ceiling.name": "Memory scope",
  "setting.web_search.name": "Use web search",
  "setting.web_search_domains.name": "Search domain list",
  "setting.public_web_read.name": "Public web reading",
  "setting.web_fetch_preflight.name": "Domain check",
  "setting.new_agent_packages.name": "Public registries for new agents",
  "setting.channel_history_days.name": "First reading period",
  "setting.channel_history_posts.name": "Posts read at a time",
  "setting.channel_search.name": "Public channel search",
  "setting.shared_channel_calls.name": "Call agents",
  "setting.shared_channel_tools.name": "Use connected tools",
  "setting.shared_channel_files.name": "File uploads",
  "setting.slack_events_address.name": "Receiving address",
  "setting.audit_retention_days.name": "Shown period",
  "setting.achievement_judge.name": "AI judging",
  "setting.github_ceiling.name": "GitHub features",
  "setting.github_webhook_address.name": "Receiving address",
  "setting.github_user_link_app.name": "Member accounts",
  "setting.kill_switch.name": "Emergency-stop every agent",
  "setting.web_session_max_days.name": "Sign-ins",
  "setting.personal_key_max_days.name": "Personal API key",
  "setting.agent_key_max_days.name": "Agent key",
  "setting.password_login.name": "Who can log in with a password",
  "setting.audit_slack_text_hidden.name": "Show Slack originals",

  "setting.github_repository_ceiling.name": "Repositories agents may use",
  "setting.pending_request_park_after_sec.name":
    "Before a waiting question frees its run slot",
  "setting.parked_request_ttl_sec.name":
    "Time to answer a question that freed its run slot",
  "setting.slack_events_global_per_minute.name":
    "Slack events a minute (all agents)",
  "setting.slack_events_agent_per_minute.name":
    "Slack events a minute (each agent)",
  "setting.slack_events_bot_per_minute.name":
    "Other bots' posts a minute (each agent)",
  "setting.task_proposal_open_sec.name": "How long a task proposal stays open",

  "setting.pending_request_ttl_sec.name": "Answer timeout",
  "setting.pending_request_ttl_sec.hint":
    "How long a session waits for a permission or an answer. After that the request closes.",
  "setting.pending_request_ttl_sec.row": "With no answer, the request closes.",
  "setting.pending_request_ttl_sec.detail":
    "A save applies from the next request. A request already waiting keeps the time it was given.",
  "setting.pending_request_ttl_sec.refused":
    "sessions cannot ask for permissions or questions.",
  "setting.turn_stall_after_sec.name": "No-response timeout",
  "setting.turn_stall_after_sec.hint":
    "Time with nothing from the model or a tool. Set it longer for long builds.",
  "setting.turn_stall_after_sec.row":
    "Time with nothing from the model or a tool.",
  "setting.turn_stall_after_sec.detail":
    "Past it, that turn alone ends failed and the session takes the next input. Time spent waiting for a person is not counted. A save applies from the next turn.",
  "setting.turn_stall_after_sec.refused": "no new turn is handed to a worker.",
  "setting.provider_max_retries.name": "Model request retries",
  "setting.provider_max_retries.hint":
    "How many times a failed model request is sent again.",
  "setting.provider_max_retries.detail":
    "With 0 it is not sent again. A save applies to workers started after it. An idle worker is stopped at once, and a working one after its turn.",
  "setting.provider_max_retries.refused":
    "no new worker starts; a worker already given a value keeps running on it.",
  "setting.worker_idle_sec.name": "Idle timeout",
  "setting.worker_idle_sec.hint":
    "A session with nothing to do frees its slot after this long. The next message picks up from where it was saved.",
  "setting.worker_idle_sec.row":
    "How long a session with nothing to do keeps its slot.",
  "setting.worker_idle_sec.detail":
    "While it waits, the worker holds its slot. A save applies from the next worker that starts. A running worker keeps the value it started with.",
  "setting.worker_idle_sec.refused":
    "no new worker starts; a running worker keeps the value it started with.",
  "setting.session_cost_limit_usd.name": "Max cost per session",
  "setting.session_cost_limit_usd.hint":
    "Once spent, the session takes no more work.",
  "setting.session_cost_limit_usd.row":
    "Once spent, the session takes no more work.",
  "setting.session_cost_limit_usd.detail":
    "A save applies within 10 seconds. A lower value stops a working session's next model call. A higher one reaches it the next time it gets a worker.",
  "setting.session_cost_limit_usd.refused":
    "no session or message is taken, no session launches, and a running session's next model call is stopped.",
  "setting.session_token_limit.name": "Max tokens per session",
  "setting.session_token_limit.hint": "With no limit, only cost counts.",
  "setting.session_token_limit.detail":
    "0 means no limit. A save applies within 10 seconds. A lower value stops a working session's next model call. A higher one reaches it the next time it gets a worker.",
  "setting.session_token_limit.zero": "No limit",
  "setting.session_token_limit.refused":
    "no session or message is taken, no session launches, and a running session's next model call is stopped.",
  "setting.session_title_by_model.name": "Let a model name sessions",
  "setting.session_title_by_model.hint":
    "One more model call per session. Off, the first message is the title.",
  "setting.session_title_by_model.detail":
    "A save applies within 10 seconds. Titles sessions already have stay.",
  "setting.session_title_by_model.refused":
    "no model names a session; the first message stays its title.",
  "setting.budget_time_zone.name": "Budget time zone",
  "setting.budget_time_zone.hint":
    "Sets when the 1st, and a budget's month, begins. A change applies from next month.",
  "setting.budget_time_zone.row": "A change applies from next month.",
  "setting.budget_time_zone.detail":
    "Only IANA time zone names (such as Asia/Seoul) can be chosen. This month keeps its current boundary. Applies to every workspace on this server.",
  "setting.budget_time_zone.pending":
    "{zone} starts months from {date}. Until then, months follow {previous}.",
  "setting.budget_time_zone.refused":
    "budget accounts cannot tell the month, so model calls are refused.",
  "setting.budget_time_zone.invalid":
    "Choose an IANA time zone name this server knows.",
  "setting.queue_owner_share_percent.name": "Slot share per person or agent",
  "setting.queue_owner_share_percent.hint":
    "Whoever uses more gives way first. At least one slot is always theirs.",
  "setting.queue_owner_share_percent.row": "Whoever uses more gives way first.",
  "setting.queue_owner_share_percent.detail":
    "A person or agent using more than this hands a slot over as soon as its turn ends, when another using less waits for one. A save applies within 10 seconds. A running turn is not cut.",
  "setting.queue_owner_share_percent.refused":
    "no worker is started and no new turn is handed to a worker.",
  "setting.warm_seats.name": "Standby slots",
  "setting.warm_seats.hint":
    "Workers started ahead, so that someone new starts at once. If a session that started in one stops suddenly before its first save, its files up to then are lost.",
  "setting.warm_seats.row":
    "Started ahead. A session that stops before its first save loses its files.",
  "setting.warm_seats.detail":
    "They are counted apart from the execution slots, and take the server's CPU and memory even while unused. A session that uses Docker starts in a new worker as before. Only Kubernetes installations use them. A save applies within 10 seconds. Lowering the number stops workers that have no session yet.",
  "setting.warm_seats.refused": "no worker is started ahead.",
  "setting.turn_yield_enabled.name": "Long work gives up its slot",
  "setting.turn_yield_enabled.hint":
    "When short work waits, long work pauses and resumes later.",
  "setting.turn_yield_enabled.detail": "A save applies within 10 seconds.",
  "setting.turn_yield_enabled.refused":
    "no turn that ran long is asked to give way.",
  "setting.workspace_stopped_ttl_sec.name":
    "Workspace retention: stopped sessions",
  "setting.workspace_stopped_ttl_sec.hint":
    "Then it is cleared, and a restart restores it.",
  "setting.workspace_stopped_ttl_sec.detail":
    "With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup. A shorter time clears workspaces already past it at the next cleanup.",
  "setting.workspace_stopped_ttl_sec.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "setting.workspace_paused_ttl_sec.name":
    "Workspace retention: paused sessions",
  "setting.workspace_paused_ttl_sec.hint":
    "Cleared only when there is a copy to restore from.",
  "setting.workspace_paused_ttl_sec.detail":
    "Counted from the pause. With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup. A shorter time clears workspaces already past it at the next cleanup.",
  "setting.workspace_paused_ttl_sec.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "setting.workspace_detached_ttl_sec.name":
    "Workspace retention: idle sessions",
  "setting.workspace_detached_ttl_sec.hint":
    "Counted from when it freed its slot.",
  "setting.workspace_detached_ttl_sec.detail":
    "Only a session whose saved copy covers its last work is cleared, and its next message restores that copy. With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup.",
  "setting.workspace_detached_ttl_sec.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "setting.workspace_enforce.name": "When over the size limit",
  "setting.workspace_enforce.hint":
    "When a workspace is over its size: only log it, stop the work, or do not measure.",
  "setting.workspace_enforce.detail":
    "Log only: the overrun is logged and work goes on. Stop the work: the turn that outgrew it stops. Do not measure: the size is not watched. A save applies to workers that take a session after it.",
  "setting.workspace_enforce.option.warn": "Log only",
  "setting.workspace_enforce.option.fail": "Stop the work",
  "setting.workspace_enforce.option.off": "Do not measure",
  "setting.workspace_enforce.refused":
    "workers take no session, so no session starts.",
  "setting.checkpoint_workspace_limit_bytes.name": "Max saved copy size",
  "setting.checkpoint_workspace_limit_bytes.hint":
    "The size of a checkpoint. Over it, the thread is told.",
  "setting.checkpoint_workspace_limit_bytes.detail":
    "Committed work and uncommitted files count together. Files .gitignore leaves out are not saved. Over it, the session keeps its slot even while idle. Deleting large files or moving them out of the workspace frees it. A save applies the next time a session gets a worker.",
  "setting.checkpoint_workspace_limit_bytes.refused":
    "no session is started or resumed.",
  "setting.storage_limit_bytes.name": "Message storage",
  "setting.storage_limit_bytes.hint":
    "Total for the server. Over it, no new messages are taken.",
  "setting.storage_limit_bytes.row": "Over it, no new messages are taken.",
  "setting.storage_limit_bytes.detail":
    "A save applies within 10 seconds, from the next message. Messages already kept are not removed.",
  "setting.storage_limit_bytes.refused": "no session or message is taken.",
  "setting.session_archiving.name": "Record archiving",
  "setting.session_archiving.hint":
    "Moves the history of sessions idle for long to file storage.",
  "setting.session_archiving.detail":
    "Model calls older than that move too. Everything moved still shows on the same screens. An operator can bring a session's history back; model calls cannot be brought back. The job runs on the operator's schedule (weekly by default). An installation that turned the job off does not use this value. A save applies from the next run.",
  "setting.session_archiving.days": "Idle for",
  "setting.session_archiving.option.off": "Not moved",
  "setting.session_archiving.option.count": "Count only",
  "setting.session_archiving.option.move": "Move",
  "setting.session_archiving.note.count":
    "Logs how many sessions, events, model calls and bytes it would move, and changes nothing.",
  "setting.session_archiving.note.move":
    "Puts them in file storage and deletes them from the database.",
  "setting.session_archiving.refused": "the move job moves nothing and fails.",
  "setting.audit_export_enabled.name": "Audit log copy",
  "setting.audit_export_enabled.hint":
    "Copies the audit records of every workspace on this server to file storage, those from before it was turned on too.",
  "setting.audit_export_enabled.detail":
    "Secret values are hidden. A save applies within a minute. Turned off, no new copy is made and the copies already made stay. What is recorded meanwhile is copied once it is on again.",
  "setting.audit_export_enabled.refused": "no copy of the audit log is made.",
  "setting.session_cleanup_after_days.name": "Delete unused sessions",
  "setting.session_cleanup_after_days.hint":
    "Deletes sessions unused for this long. That can be cancelled within 7 days.",
  "setting.session_cleanup_after_days.detail":
    "A session unused for this long is set to be deleted. The Slack thread and the list of hidden conversations say so then. It stays if someone writes in the thread, cancels the deletion or hides the conversation within 7 days. Within a day after that, its record and files are deleted, and this cannot be undone. The messages exchanged so far, audit records, cost records and the pull request list stay. Sessions are checked once a day, so a save applies within a day. Turning it off or choosing a longer period keeps the sessions set to be deleted that are not due under the new setting. A session whose deletion has begun cannot be brought back.",
  "setting.session_cleanup_after_days.zero": "Not deleted",
  "setting.session_cleanup_after_days.refused": "no unused session is deleted.",
  "setting.output_retention_days.name": "How long output files are kept",
  "setting.output_retention_days.hint":
    "Applies to this workspace only. After this long, every version is deleted and can no longer be downloaded. The session's working files and files already posted to Slack stay.",
  "setting.output_retention_days.never": "Not deleted",
  "setting.output_retention_days.lost":
    "Files deleted after this period cannot be recovered.",
  "setting.output_retention_days.new":
    "A change applies to output files collected from now on. It does not apply to those already collected.",
  "setting.output_retention_days.off":
    "Deletions already scheduled are all canceled. Choosing a period again later does not apply to those files.",
  "setting.slack_close_links.name": "Unlink ended sessions from Slack",
  "setting.slack_close_links.hint":
    "Calling again in the thread starts a new session.",
  "setting.slack_close_links.detail": "A save applies within 10 seconds.",
  "setting.slack_close_links.refused": "no thread is unlinked.",
  "setting.packages_min_release_age_days.name": "New package version delay",
  "setting.packages_min_release_age_days.hint":
    "A new npm, PyPI, RubyGems, Go, crates.io or Maven Central version can be downloaded only after this long.",
  "setting.packages_min_release_age_days.row":
    "A new version can be downloaded only after this long.",
  "setting.packages_min_release_age_days.detail":
    "A younger version is refused for download. A version that fixes a critical or high vulnerability does not wait, nor does one in a lockfile on the default branch when its hash matches. Does not apply to downloads from anywhere else, such as GitHub. 0 holds none back. Versions known to be malicious are refused even at 0. A save applies within 10 seconds.",
  "setting.packages_min_release_age_days.refused":
    "public registry packages are refused; repository downloads go on.",
  "setting.checkpoint_gc_dry_run.name": "Saved copy cleanup: count only",
  "setting.checkpoint_gc_dry_run.hint":
    "Off, each session keeps the current copy and three before it.",
  "setting.checkpoint_gc_dry_run.detail":
    "A save applies from the next cleanup.",
  "setting.checkpoint_gc_dry_run.refused":
    "the saved copy cleanup deletes nothing and ends as failed.",
  "setting.reconciler_dry_run.name": "State repair: log only",
  "setting.reconciler_dry_run.hint":
    "While on, recovery of cut-off sessions and settlement pile up.",
  "setting.reconciler_dry_run.detail":
    "A save applies within 10 seconds, from the next pass.",
  "setting.reconciler_dry_run.refused": "state repair skips each pass.",
  "setting.slack_channel_kind_check_interval_hours.name":
    "Channel privacy check interval",
  "setting.slack_channel_kind_check_interval_hours.hint":
    "Catches missed changes and matches sessions to the channel.",
  "setting.slack_channel_kind_check_interval_hours.detail":
    "A change applies from the next check.",
  "setting.slack_channel_kind_check_interval_hours.refused":
    "channels are not checked again.",
  "setting.packages_redirect_hosts.name": "Extra package file addresses",
  "setting.packages_redirect_hosts.hint":
    "Redirected package files and LFS files are fetched only from these.",
  "setting.packages_redirect_hosts.row":
    "Redirected files are fetched only from these.",
  "setting.packages_redirect_hosts.detail":
    "Enter one host:port a line. Unlisted and private addresses are never reached, and no sign-in goes along. A save applies within seconds.",
  "setting.packages_redirect_hosts.refused":
    "redirected package files and LFS files are fetched from nowhere.",
  "setting.packages_redirect_hosts.invalid":
    "Enter one host:port per line (for example cdn.example.com:443), up to {max}.",
};

export const settingRowsJa: Record<keyof typeof settingRowsKo, string> = {
  "setting.workspace_name.name": "ワークスペース名",
  "setting.memory_ceiling.name": "メモリの使用範囲",
  "setting.web_search.name": "Web 検索を使用",
  "setting.web_search_domains.name": "検索ドメインのリスト",
  "setting.public_web_read.name": "公開 Web の読み取り",
  "setting.web_fetch_preflight.name": "ドメインの事前確認",
  "setting.new_agent_packages.name": "新しいエージェントの公開レジストリの使用",
  "setting.channel_history_days.name": "最初に読む期間",
  "setting.channel_history_posts.name": "一度に読む投稿数",
  "setting.channel_search.name": "公開チャンネルの検索",
  "setting.shared_channel_calls.name": "エージェントの呼び出し",
  "setting.shared_channel_tools.name": "接続ツールの使用",
  "setting.shared_channel_files.name": "ファイルのアップロード",
  "setting.slack_events_address.name": "受信アドレス",
  "setting.audit_retention_days.name": "表示期間",
  "setting.achievement_judge.name": "AI 判定の設定",
  "setting.github_ceiling.name": "GitHub の機能",
  "setting.github_webhook_address.name": "受信アドレス",
  "setting.github_user_link_app.name": "メンバーのアカウント連携",
  "setting.kill_switch.name": "すべてのエージェントを緊急停止",
  "setting.web_session_max_days.name": "ログイン",
  "setting.personal_key_max_days.name": "個人 API キー",
  "setting.agent_key_max_days.name": "エージェントキー",
  "setting.password_login.name": "パスワードでログインできる人",
  "setting.audit_slack_text_hidden.name": "Slack の原文を表示",

  "setting.github_repository_ceiling.name": "エージェントが使えるリポジトリ",
  "setting.pending_request_park_after_sec.name":
    "待っている質問が実行枠を空けるまで",
  "setting.parked_request_ttl_sec.name": "実行枠を空けた質問の回答期限",
  "setting.slack_events_global_per_minute.name":
    "1分あたりの Slack イベント（全体）",
  "setting.slack_events_agent_per_minute.name":
    "1分あたりの Slack イベント（エージェントごと）",
  "setting.slack_events_bot_per_minute.name":
    "1分あたりの他ボットの投稿（エージェントごと）",
  "setting.task_proposal_open_sec.name": "タスク提案を開いておく時間",

  "setting.pending_request_ttl_sec.name": "回答の待ち時間",
  "setting.pending_request_ttl_sec.hint":
    "セッションが許可や回答を待つ時間です。回答がなければ依頼を閉じます。",
  "setting.pending_request_ttl_sec.row": "回答がなければ依頼を閉じます。",
  "setting.pending_request_ttl_sec.detail":
    "保存すると次の依頼から適用されます。すでに待っている依頼は最初に受けた時間のままです。",
  "setting.pending_request_ttl_sec.refused":
    "セッションの許可の依頼と質問を受け付けません。",
  "setting.turn_stall_after_sec.name": "無応答のタイムアウト",
  "setting.turn_stall_after_sec.hint":
    "モデルやツールから何も返らない時間です。長いビルドがある場合は長めにします。",
  "setting.turn_stall_after_sec.row":
    "モデルやツールから何も返らない時間です。",
  "setting.turn_stall_after_sec.detail":
    "超えるとそのターンだけを失敗で終え、セッションは次の入力を受けます。人の回答を待つ間は数えません。保存すると次のターンから適用されます。",
  "setting.turn_stall_after_sec.refused":
    "ワーカーに新しいターンを渡しません。",
  "setting.provider_max_retries.name": "モデルリクエストの再試行回数",
  "setting.provider_max_retries.hint":
    "失敗したモデルへの要求を送り直す回数です。",
  "setting.provider_max_retries.detail":
    "0 なら送り直しません。保存すると、そのあとに起動するワーカーから適用されます。待機中のワーカーはすぐに止め、動いているワーカーはそのターンを終えてから止めます。",
  "setting.provider_max_retries.refused":
    "新しいワーカーを起動しません。すでに値を受けたワーカーはその値で動き続けます。",
  "setting.worker_idle_sec.name": "アイドルタイムアウト",
  "setting.worker_idle_sec.hint":
    "することがないセッションは、この時間が過ぎると枠を空けます。次のメッセージが来れば、保存した所から再開します。",
  "setting.worker_idle_sec.row": "することがないときに枠を空ける時間です。",
  "setting.worker_idle_sec.detail":
    "待っている間、ワーカーは枠を持ち続けます。保存すると次に起動するワーカーから適用され、起動中のワーカーは起動したときの値を使います。",
  "setting.worker_idle_sec.refused":
    "新しいワーカーを起動しません。起動中のワーカーは起動したときの値で動き続けます。",
  "setting.session_cost_limit_usd.name": "セッションあたりの最大コスト",
  "setting.session_cost_limit_usd.hint":
    "使い切ると、そのセッションにはそれ以上任せません。",
  "setting.session_cost_limit_usd.row":
    "使い切ると、そのセッションにはそれ以上任せません。",
  "setting.session_cost_limit_usd.detail":
    "保存すると 10 秒以内に適用されます。下げた値は動いているセッションの次のモデル呼び出しから止め、上げた値はそのセッションが次にワーカーを受けるときに届きます。",
  "setting.session_cost_limit_usd.refused":
    "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
  "setting.session_token_limit.name": "セッションあたりの最大トークン数",
  "setting.session_token_limit.hint": "制限がなければコストだけを見ます。",
  "setting.session_token_limit.detail":
    "0 なら制限はありません。保存すると 10 秒以内に適用されます。下げた値は動いているセッションの次のモデル呼び出しから止め、上げた値はそのセッションが次にワーカーを受けるときに届きます。",
  "setting.session_token_limit.zero": "制限なし",
  "setting.session_token_limit.refused":
    "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
  "setting.session_title_by_model.name": "セッションのタイトルをモデルが付ける",
  "setting.session_title_by_model.hint":
    "セッションごとにモデルをもう 1 回呼び出します。オフにすると最初のメッセージがタイトルになります。",
  "setting.session_title_by_model.detail":
    "保存すると 10 秒以内に適用されます。すでにあるタイトルは変わりません。",
  "setting.session_title_by_model.refused":
    "モデルはタイトルを付けず、最初のメッセージがタイトルのまま残ります。",
  "setting.budget_time_zone.name": "予算のタイムゾーン",
  "setting.budget_time_zone.hint":
    "予算の月が始まる毎月1日0時の基準です。変更は翌月から適用されます。",
  "setting.budget_time_zone.row": "変更は翌月から適用されます。",
  "setting.budget_time_zone.detail":
    "IANA のタイムゾーン名 (例: Asia/Seoul) だけを選べます。今月は今の区切りのまま数えます。このサーバーのすべてのワークスペースに適用されます。",
  "setting.budget_time_zone.pending":
    "{zone} は {date} から月を区切ります。それまでは {previous} が基準です。",
  "setting.budget_time_zone.refused":
    "予算の口座が月を決められず、モデルの呼び出しが拒否されます。",
  "setting.budget_time_zone.invalid":
    "このサーバーが知っている IANA のタイムゾーン名を選んでください。",
  "setting.queue_owner_share_percent.name": "人・エージェントごとの枠の割合",
  "setting.queue_owner_share_percent.hint":
    "これを超えて使う側が先に譲ります。最低1枠は使えます。",
  "setting.queue_owner_share_percent.row": "これを超えて使う側が先に譲ります。",
  "setting.queue_owner_share_percent.detail":
    "これより多く使っている人やエージェントは、少なく使っている他の側が待っていると、ターンの終わりにすぐ枠を譲ります。保存すると 10 秒以内に適用されます。動いているターンは止めません。",
  "setting.queue_owner_share_percent.refused":
    "新しいワーカーを起動せず、ワーカーに新しいターンを渡しません。",
  "setting.warm_seats.name": "予備の実行枠",
  "setting.warm_seats.hint":
    "新しく来た人がすぐに始められるように、ワーカーを先に起動しておきます。予備の枠で始まったセッションが最初の保存の前に突然止まると、それまでのファイルは失われます。",
  "setting.warm_seats.row":
    "先に起動しておきます。最初の保存の前に突然止まると、それまでのファイルは失われます。",
  "setting.warm_seats.detail":
    "実行枠とは別に数え、使っていない間もサーバーの CPU とメモリを使います。Docker を使うセッションは、これまでどおり新しいワーカーで始まります。Kubernetes のインストールでだけ使います。保存すると 10 秒以内に適用されます。数を減らすと、まだセッションを受け取っていないワーカーから止めます。",
  "setting.warm_seats.refused": "ワーカーを先に起動しません。",
  "setting.turn_yield_enabled.name": "長い作業の枠の譲渡",
  "setting.turn_yield_enabled.hint":
    "短い作業が待っていると、長い作業は一時停止して後で再開します。",
  "setting.turn_yield_enabled.detail": "保存すると 10 秒以内に適用されます。",
  "setting.turn_yield_enabled.refused":
    "長く動いたターンに譲るよう依頼しません。",
  "setting.workspace_stopped_ttl_sec.name":
    "停止中のセッションの作業スペース保管期間",
  "setting.workspace_stopped_ttl_sec.hint":
    "過ぎると削除し、再開時に復元します。",
  "setting.workspace_stopped_ttl_sec.detail":
    "0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業スペースを次の整理で削除します。",
  "setting.workspace_stopped_ttl_sec.refused":
    "停止・一時停止・待機中のセッションの作業スペースを削除しません。終了したセッションの作業スペースは削除し続けます。",
  "setting.workspace_paused_ttl_sec.name":
    "一時停止中のセッションの作業スペース保管期間",
  "setting.workspace_paused_ttl_sec.hint":
    "復元できる保存データがある場合だけ削除します。",
  "setting.workspace_paused_ttl_sec.detail":
    "一時停止した時点から数えます。0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業スペースを次の整理で削除します。",
  "setting.workspace_paused_ttl_sec.refused":
    "停止・一時停止・待機中のセッションの作業スペースを削除しません。終了したセッションの作業スペースは削除し続けます。",
  "setting.workspace_detached_ttl_sec.name":
    "待機中のセッションの作業スペース保管期間",
  "setting.workspace_detached_ttl_sec.hint": "枠を空けた時点から数えます。",
  "setting.workspace_detached_ttl_sec.detail":
    "最後の作業まで保存データに入っているセッションだけを削除し、次のメッセージが来るとその保存データから復元します。0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。",
  "setting.workspace_detached_ttl_sec.refused":
    "停止・一時停止・待機中のセッションの作業スペースを削除しません。終了したセッションの作業スペースは削除し続けます。",
  "setting.workspace_enforce.name": "容量超過時の動作",
  "setting.workspace_enforce.hint":
    "作業スペースが容量を超えたとき、記録だけ残す、作業を止める、容量を測らない、から選びます。",
  "setting.workspace_enforce.detail":
    "記録のみ: 超えたことをログに残し、作業は続けます。作業を止める: 超えたターンを止めます。測らない: 容量を見ません。保存すると、そのあとにセッションを受けるワーカーから適用されます。",
  "setting.workspace_enforce.option.warn": "記録のみ",
  "setting.workspace_enforce.option.fail": "作業を止める",
  "setting.workspace_enforce.option.off": "測らない",
  "setting.workspace_enforce.refused":
    "ワーカーがセッションを受けないため、セッションが始まりません。",
  "setting.checkpoint_workspace_limit_bytes.name": "保存データの最大サイズ",
  "setting.checkpoint_workspace_limit_bytes.hint":
    "途中保存のサイズです。超えるとスレッドに知らせます。",
  "setting.checkpoint_workspace_limit_bytes.detail":
    "コミットしたものとしていないファイルを合わせて数えます。.gitignore で外したファイルは保存しません。超えるとそのセッションは待機中でも枠を手放しません。大きなファイルを削除するか作業スペースの外へ移すと解消します。保存すると、セッションが次にワーカーを受けるときに適用されます。",
  "setting.checkpoint_workspace_limit_bytes.refused":
    "セッションを新しく起動したり再開したりしません。",
  "setting.storage_limit_bytes.name": "メッセージの保存容量",
  "setting.storage_limit_bytes.hint":
    "サーバー全体の合計です。超えると新しいメッセージを受け付けません。",
  "setting.storage_limit_bytes.row":
    "超えると新しいメッセージを受け付けません。",
  "setting.storage_limit_bytes.detail":
    "保存すると 10 秒以内に次のメッセージから適用されます。すでに保存したメッセージは削除しません。",
  "setting.storage_limit_bytes.refused":
    "新しいセッションとメッセージを受け付けません。",
  "setting.session_archiving.name": "記録の移動",
  "setting.session_archiving.hint":
    "長く動きのないセッションの記録をファイル保存先へ移します。",
  "setting.session_archiving.detail":
    "その期間より古いモデル呼び出しも一緒に移します。移した後も画面には同じように表示されます。セッションの記録は運用者が元に戻せますが、モデル呼び出しを元に戻す方法はありません。移動処理は運用者が決めた予定 (既定は毎週) で動き、処理を止めたインストールではこの値を使いません。保存すると次の実行から適用されます。",
  "setting.session_archiving.days": "動きのない期間",
  "setting.session_archiving.option.off": "移さない",
  "setting.session_archiving.option.count": "件数の確認のみ",
  "setting.session_archiving.option.move": "実際に移動",
  "setting.session_archiving.note.count":
    "移すセッション・イベント・モデル呼び出し・バイトの数をログに残し、何も変えません。",
  "setting.session_archiving.note.move":
    "ファイル保存先へ移し、データベースから削除します。",
  "setting.session_archiving.refused":
    "移動処理は何も移さず、失敗で終わります。",
  "setting.audit_export_enabled.name": "監査ログのコピー",
  "setting.audit_export_enabled.hint":
    "このサーバーのすべてのワークスペースの監査記録をファイル保存先にコピーします。オンにする前の記録も対象です。",
  "setting.audit_export_enabled.detail":
    "秘密の値は隠します。保存すると1分以内に適用されます。オフにすると新しいコピーは作らず、作成済みのコピーは残ります。オフの間の記録は、再びオンにするとコピーされます。",
  "setting.audit_export_enabled.refused": "監査記録のコピーを作りません。",
  "setting.session_cleanup_after_days.name": "使っていないセッションの削除",
  "setting.session_cleanup_after_days.hint":
    "この期間使われていないセッションを削除します。7日以内なら取り消せます。",
  "setting.session_cleanup_after_days.detail":
    "この期間使われていないセッションは削除予定になり、そのときに Slack スレッドと非表示の会話の一覧でお知らせします。7日以内にそのスレッドに書き込むか、削除を取り消すか、会話を非表示にすると残ります。その後 1 日以内にセッションの記録とファイルが削除され、元に戻せません。これまでのメッセージ、監査記録、コストの記録、PR の一覧は残ります。1 日に 1 回確認するため、保存すると 1 日以内に適用されます。オフにするか期間を長くすると、新しい設定ではまだ削除の時期でないセッションの予定が取り消されます。削除が始まったセッションは元に戻せません。",
  "setting.session_cleanup_after_days.zero": "削除しない",
  "setting.session_cleanup_after_days.refused":
    "使っていないセッションを削除しません。",
  "setting.output_retention_days.name": "成果物の保存期間",
  "setting.output_retention_days.hint":
    "このワークスペースにのみ適用されます。期間が過ぎるとすべてのバージョンが削除され、ダウンロードできなくなります。セッションの作業ファイルと、Slack に投稿済みのファイルは残ります。",
  "setting.output_retention_days.never": "削除しない",
  "setting.output_retention_days.lost":
    "期間が過ぎて削除されたファイルは復元できません。",
  "setting.output_retention_days.new":
    "変更は、これから集まる成果物に適用されます。すでに集まっている成果物には適用されません。",
  "setting.output_retention_days.off":
    "すでに決まっている削除の予定もすべて取り消されます。あとで期間を選び直しても、その成果物には適用されません。",
  "setting.slack_close_links.name": "終了したセッションの Slack 連携を解除",
  "setting.slack_close_links.hint":
    "そのスレッドで再び呼ぶと新しいセッションになります。",
  "setting.slack_close_links.detail": "保存すると 10 秒以内に適用されます。",
  "setting.slack_close_links.refused": "スレッドの接続を切りません。",
  "setting.packages_min_release_age_days.name": "新しいパッケージ版の待機期間",
  "setting.packages_min_release_age_days.hint":
    "npm、PyPI、RubyGems、Go、crates.io、Maven Central の新しい版は、この期間が過ぎてからダウンロードできます。",
  "setting.packages_min_release_age_days.row":
    "新しい版は、この期間が過ぎてからダウンロードできます。",
  "setting.packages_min_release_age_days.detail":
    "期間に満たない版は取得を拒否されます。重大・高の脆弱性を直した版は待ちません。既定ブランチのロックファイルにある版は、ハッシュが一致すれば待ちません。GitHub など、ほかの場所からの取得には適用されません。0 なら待ちません。悪性と知られている版は 0 でも拒否します。保存すると 10 秒以内に適用されます。",
  "setting.packages_min_release_age_days.refused":
    "公開レジストリのパッケージ取得を拒否します。リポジトリの取得は続けます。",
  "setting.checkpoint_gc_dry_run.name": "保存データの整理: 件数の確認のみ",
  "setting.checkpoint_gc_dry_run.hint":
    "オフでは各セッションに現在の分と直前の3つを残します。",
  "setting.checkpoint_gc_dry_run.detail":
    "保存すると次の整理から適用されます。",
  "setting.checkpoint_gc_dry_run.refused":
    "保存データの整理は何も消さずに失敗として終わります。",
  "setting.reconciler_dry_run.name": "状態の修復: 記録のみ",
  "setting.reconciler_dry_run.hint":
    "オンの間は、中断したセッションの復旧と精算がたまります。",
  "setting.reconciler_dry_run.detail":
    "保存すると 10 秒以内に次の回から適用されます。",
  "setting.reconciler_dry_run.refused": "状態の修復は毎回その回を飛ばします。",
  "setting.slack_channel_kind_check_interval_hours.name":
    "チャンネル公開設定の確認間隔",
  "setting.slack_channel_kind_check_interval_hours.hint":
    "見落とした変更があればセッションをチャンネルに合わせます。",
  "setting.slack_channel_kind_check_interval_hours.detail":
    "変更は次の確認から反映されます。",
  "setting.slack_channel_kind_check_interval_hours.refused":
    "チャンネルを再確認しません。",
  "setting.packages_redirect_hosts.name": "パッケージファイルの追加アドレス",
  "setting.packages_redirect_hosts.hint":
    "転送されるファイルと LFS ファイルは、ここに書いた所からだけ取得します。",
  "setting.packages_redirect_hosts.row":
    "転送されるファイルは、ここに書いた所からだけ取得します。",
  "setting.packages_redirect_hosts.detail":
    "1 行に host:port を 1 つずつ書きます。書いていないアドレスとプライベートアドレスには接続せず、ログイン情報も送りません。保存すると数秒以内に適用されます。",
  "setting.packages_redirect_hosts.refused":
    "転送されるパッケージファイルと LFS ファイルをどこからも取得しません。",
  "setting.packages_redirect_hosts.invalid":
    "1 行に 1 つずつ host:port(例: cdn.example.com:443)を {max} 個まで書いてください。",
};
