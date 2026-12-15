### 보안

- **runtime bearer는 자기 route와, 쥔 turn(끝난 뒤 300초까지)의 span을 받는 수집 listener를 연다.**(JeongJaeSoon/werft#3419) tracing과 대화 runtime을 함께 켠 설치에서, 수집 listener(`TRACE_INGEST_PORT`)가 `CONVERSATION_RUNTIME_TOKEN`(돌려 쓰는 중인 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`도)을 받는다. 요청 하나는 그 runtime이 쥔 turn 하나의 lease 세 값을 헤더로 싣고, 그 turn의 trace 하나에만 쓴다. workspace, agent, 대화 id는 turn의 행에서 다시 찍고, 내용은 실행 설정의 `trace_content_mode`와 상관없이 싣지 않는다. 이 판에는 span을 보내는 runtime 쪽이 아직 없어 동작은 바뀌지 않는다.
  - 갈래는 bearer 하나로 한 번만 고른다. runtime bearer는 세션 자격 조회로 넘어가지 않고, 세션 자격은 대화 turn 읽기로 넘어가지 않는다. 한 갈래에서 거절된 요청은 다른 갈래에 다시 묻지 않는다.
  - 거절은 lease 헤더가 없거나 UUID가 아니면 400, 없는 turn은 404, 다른 runtime·다른 lease·아직 줄에 선 turn은 403, 끝난 지 300초가 넘은 turn은 409다. 거절 로그 줄에는 상태와 코드, turn id만 남고 runtime id와 lease id는 남지 않는다.
  - api는 `CONVERSATION_RUNTIME_TOKEN`이나 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`가 세션 자격의 접두어 `wsc_`로 시작하면 시작하지 않는다. 그런 값을 쓰는 설치는 올리기 전에 bearer를 바꾼다.
