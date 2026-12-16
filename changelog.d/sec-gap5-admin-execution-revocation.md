### 보안

- **workspace admin이 웹 로그인 세션으로 세션의 실행 권한을 회수하고 되돌린다**(JeongJaeSoon/werft#3518). `POST /v1/admin/sessions/{id}/execution-revocation`과 `POST /v1/admin/sessions/{id}/execution-restore`가 `{"reason": "..."}`를 받아, api 컨테이너 안의 `grants.ts revoke`·`restore`와 같은 일을 한다. 그 workspace의 세션만, 세션 id를 알 때만 되고, 공유 범위와 비공개 채널에 상관없이 된다. 응답과 기록에는 세션 id, 상태, 시각, 이유만 남고 세션 내용은 담기지 않는다. 회수 사건의 actor는 `admin`이고 누가 했는지는 권한 판정 기록에 남는다. API key로는 부를 수 없다. 운영자 명령은 그대로다.
- **호스트 운영자가 회수한 세션은 운영자만 복원한다**(JeongJaeSoon/werft#3518). admin이 그 세션의 복원을 부르면 409 `REQUEST_STALE`(`operator_revoked`)로 거절되고 아무것도 바뀌지 않는다. 이 판이 오기 전에 한 회수도 운영자의 회수로 본다. 운영자의 `grants.ts restore`는 누가 회수했든 그대로 된다.
- **회수·복원의 reason은 세션을 볼 수 있는 사람(member 포함)이 세션 이벤트로 읽는다**. 그 세션의 사람이 봐도 되는 말로 쓴다.

### 운영자가 할 일

- **api와 web을 함께 올린다**. 관리자의 `GET /v1/auth/me` 권한 목록에 `session.execution_revoke`가 더해진다. 새 api와 옛 web이 섞인 동안 운영 콘솔은 막히지 않고 브라우저 콘솔에 계약 경고가 남으며, 개발 빌드에서만 실패한다.
- **migration 0536이 `sessions`에 회수 주체 칸을 더한다**. 행을 다시 쓰지 않고, 잠금은 30초를 넘기면 멈춘 뒤 다시 돈다. 옛 api 이미지가 admin이 회수한 세션을 `grants.ts restore`로 풀면 실패하니, 새 이미지에서 다시 부른다.
