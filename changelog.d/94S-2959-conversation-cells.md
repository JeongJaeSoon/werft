### 운영자가 할 일

- **Slack 짧은 대화에 답하는 자리의 설정 이름이 `conversation_slots`에서 `conversation_cells`(대화 칸)로 바뀌었다**(JeongJaeSoon/werft#3129). api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정 화면의 대화 칸이 열리지 않는다.
  - 이미 `conversation_slots`로 저장한 값은 그대로 쓰인다. `conversation_cells`에 저장한 값이 없는 동안 옛 값이 적용되고, 콘솔에서 저장하면 새 이름으로 저장된다. 둘 다 저장되어 있으면 `conversation_cells`가 이긴다. 옛 값은 지우지 않아도 된다.
  - 롤링 업그레이드 중에는 옛 api 프로세스가 `conversation_cells`를 읽지 않는다. 업그레이드가 끝난 뒤에 대화 칸 값을 저장한다.
  - `PATCH /v1/installation-config`에 `conversation_slots`를 보내는 호출은 400으로 거절된다. `conversation_cells`로 바꿔 보낸다.
  - 이 설정에는 환경 변수가 없고 migration도 바뀌지 않는다.
