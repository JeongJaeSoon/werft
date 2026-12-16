### 보안

- **workspace admin이 웹 로그인 세션으로 세션의 실행 권한을 회수하고 되돌린다**. `POST /v1/admin/sessions/{id}/execution-revocation`과 `POST /v1/admin/sessions/{id}/execution-restore`가 `{"reason": "..."}`를 받아, api 컨테이너 안의 `grants.ts revoke`·`restore`와 같은 일을 한다. 그 workspace의 세션만, 세션 id를 알 때만 되고, 공유 범위와 비공개 채널에 상관없이 된다. 응답과 기록에는 세션 id, 상태, 시각, 이유만 남고 세션 내용은 담기지 않는다. 회수 사건의 actor는 `admin`이고 누가 했는지는 권한 판정 기록에 남는다. API key로는 부를 수 없다. 운영자 명령은 그대로다.

### 운영자가 할 일

- **api와 web을 함께 올린다**. 관리자의 `GET /v1/auth/me` 권한 목록에 `session.execution_revoke`가 더해져, 새 api와 옛 web이 섞인 동안 관리자 콘솔이 응답 검사에서 실패할 수 있다. migration은 없다.
