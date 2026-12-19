### 보안

- **API 키가 사람 세션 전용 경로 21개를 부르던 길을 막았다.** `/v1` 미들웨어가 키 종류(개인·에이전트·운영자)별 허용 표(`apps/control-host/src/api/key-routes.ts`)에 없는 선언된 경로를 키로 부르면 본문을 읽기 전에 `403`(`details.reason_code: web_session_required`)으로 거절한다. 전에는 개인 키가 에이전트·워크스페이스 설정 읽기 16개(`GET /v1/agents/{id}` 등)와 routine 만들기·미리보기·멈춤·재개 4개, `POST /v1/admin/sessions/{id}/recovery-decisions`를 부를 수 있었다. 세션 실행·답변·push/PR·receipt 같은 키로 쓰는 경로는 그대로이고, 사람 로그인 세션(쿠키)은 영향이 없다.
  - 키가 이미 거절되던 그 밖의 사람 전용 경로도 거절 이유(`reason_code`)가 서비스의 값(대개 `role`)에서 `web_session_required`로 바뀐다. 서비스가 키 거절을 `404`로 숨기던 몇 경로(`GET /v1/agents/{id}/follow-ups`, `DELETE /v1/routines/{id}`, 비공개 채널 세션의 `POST /v1/sessions/{id}/takeover`)는 `403`이 된다.
  - 이 21개를 키로 부르던 스크립트가 있으면 로그인 세션으로 바꾼다. 문서와 SDK는 이 경로를 키로 부르라고 안내한 적이 없다.
