### 운영자가 할 일

- **세션의 대기 메시지 상한과 열린 작업 상한(대화당 3개, 에이전트당 10개)을 없앴습니다**(JeongJaeSoon/werft#2903). 세션은 받은 메시지를 몇 개든 받은 차례로 줄에 세우고, 새 작업은 열린 작업 수와 상관없이 열립니다. 언제 도는지는 실행 슬롯과 차례가 정합니다. 올릴 때 할 일은 없습니다.
  - 대기 입력이 많아도 `429 RATE_LIMITED`를 받지 않습니다. 쌓인 메시지는 입력 보관 한도가 막고, 다 차면 전처럼 `413 STORAGE_LIMIT_EXCEEDED`입니다.
  - 실행 한도 화면에서 "대기 메시지" 칸이 빠졌습니다. 설정 키 `queued_input_limit_per_session`은 이번 판에서 받고 저장하지만 어디에도 적용하지 않으며, 다음 판에서 지웁니다. `GET /v1/limits`의 `queued_input_limit_per_session`과 `GET /v1/sessions/{id}/usage`의 `queued_input_limit`도 같은 값을 보이기만 하고 다음 판에서 지웁니다. 이 값을 읽는 스크립트는 그 전에 치웁니다.
  - Slack에서 열린 작업이 많다는 안내 줄은 더 나가지 않습니다.
