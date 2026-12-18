### 운영자가 할 일

- **팀에 관리 채널 칸이 생겼다**(94S-3037, PR 번호는 연 뒤 더한다). 팀이 담당하는 에이전트의 게시 안내를 올릴 Slack 채널(`C…`나 `G…` 채널 ID)을 팀 화면의 **관리 채널**이나 `PUT /v1/teams/{team_id}/managing-slack-channel`로 정한다. 워크스페이스 admin과 그 팀의 활성 구성원이 정할 수 있고 `set_team_managing_channel` receipt가 남는다. 새 에이전트를 게시할 때 담당 팀에 채널이 없으면 게시 확인창이 채널을 묻고, 정해야 게시할 수 있다. 이미 게시된 에이전트는 멈추지 않는다. Slack 앱이 설치된 그런 에이전트는 목록과 홈의 지금 할 일에 **관리 채널 지정 필요**로 보인다.
  - 마이그레이션 `0597_team_managing_slack_channel`이 `member_teams`에 비어 있는 `managing_slack_channel_id` 칸과 형식 검사를 더한다. 칸은 비어 시작하고 행을 다시 쓰지 않는다. 앞 판은 이 칸을 모른 채 그대로 돈다.
  - 섞인 판: 에이전트 목록 응답의 `slack_action`에 값 `managing_channel_unset`이 생겼다. 값을 모르는 옛 web은 그 응답을 읽지 못하므로 web을 api보다 먼저 올린다. 새 web과 옛 api의 조합은 문제 없다. 옛 api는 팀 응답에 칸을 보내지 않고, 그러면 게시 확인창은 채널을 묻지 않는다.
