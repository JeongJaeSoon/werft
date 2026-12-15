### 운영자가 할 일

- **웹 입력의 Slack 글 기다림, 작업 중 답글의 판단 기다림, 새 패키지 버전 보류를 콘솔의 실행 설정이 정하고, slack role은 `SLACK_ROLE_INPUT_HOLD_SEC`·`SLACK_ROLE_TASK_REPLY_WAIT_SEC`를, api는 `PACKAGES_MIN_RELEASE_AGE_DAYS`를 읽지 않는다.**(JeongJaeSoon/werft#3431) 새 키는 `slack_input_hold_sec`(1–86400초, 기본 3600), `slack_task_reply_wait_sec`(0–3600초, 기본 30), `packages_min_release_age_days`(0–3650일, 기본 7)이다. 기본값은 앞선 role이 쓰던 값 그대로다. migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. migration은 없다([Slack 기다림 둘과 패키지 나이를 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#slack-기다림-둘과-패키지-나이를-실행-설정으로-옮기는-릴리스)).
  - 옛 env 값이 이 범위를 넘으면 올리기 전에 고친다. 앞선 slack role은 두 기다림을 위 끝 없이 받았다. 범위 밖의 값과 앞선 role이 거절하던 값은 옮기지 않고 키를 막는다. 막힌 동안 slack role은 보류된 Slack 글을 닫지 않고 pass를 실패로 끝내고, 열린 작업의 스레드에 단 답글은 미루며, api는 packages grant를 `503`으로 거절한다. 콘솔에서 값을 저장한다.
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 셋을 `${이름:-}` 꼴로 더한다. Helm `slack.inputHoldSec`의 기본은 이제 비어 있다.
  - migrate 로그에 `<이름> was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다.
  - Compose의 slack·api 줄과 values의 값은 되돌릴 때 앞선 role이 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
