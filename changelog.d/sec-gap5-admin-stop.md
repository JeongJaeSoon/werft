### 보안

- **관리자가 까닭을 적어 종료한 세션은 요청자가 재개하거나 `start_fresh`로 다시 시작할 수 없다**(JeongJaeSoon/werft#3527). `POST /v1/admin/sessions/{id}/terminate`로 멈춘 세션에 `POST /v1/sessions/{id}/resume`과 recovery decision의 `start_fresh`가 403 `FORBIDDEN`(`details.reason_code: "admin_terminated"`)으로 거절된다. 세션 요약·상세의 `admin_termination`이 언제(`at`)와 까닭(`reason`)을 보이고, 누가 멈췄는지는 보이지 않는다. 요청자가 스스로 멈추거나 종료한 세션은 지금처럼 재개된다. 웹 세션 목록에서 세션을 다 볼 수 있는 관리자가 열린 줄 끝의 단추로 까닭을 적어 멈출 수 있고, 멈춘 세션의 상세 화면은 글 칸을 끄고 그 에이전트와 새 세션만 둔다.
  - 이 판 전에 관리자가 종료한 세션은 재개를 거절하지 않는다. 그 세션들은 까닭이 남아 있지 않아 채우지 않는다.

### 운영자가 할 일

- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#3527). 웹이 세션 응답의 새 칸 `admin_termination`을 읽어 관리자 종료를 보인다. 옛 api에서는 그 칸이 없어 관리자 종료가 보이지 않는다. migration 하나가 `sessions`에 빈 `admin_stop` 칸을 더하며, 되돌릴 때 그 칸은 남아도 옛 판이 읽지 않는다.
