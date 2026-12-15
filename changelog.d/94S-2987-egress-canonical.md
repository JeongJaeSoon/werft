### 운영자가 할 일

- **깨지는 업그레이드 안내: egress proxy를 이 판 아래로 두지 않는다(v0.6.12 proxy는 새 authorizer 거절을 못 읽음).**(JeongJaeSoon/werft#3413) API의 egress authorizer가 모든 응답의 오류를 `/v1` API와 같은 꼴(`{"error":{"code","message","retryable","request_id","details"}}`)로 보낸다. 거절 영수증 id는 `details.receipt_id`로 옮겼다. v0.6.13 이상의 proxy는 두 꼴을 다 읽는다. proxy가 v0.6.12 이하이면 proxy를 먼저 v0.6.13 이상으로 올리고 API를 올린다. v0.6.12 이하의 proxy를 이 API와 함께 두면 예산 거절 까닭, 거절 영수증, "다시 물어라"(공급자 줄 기다림 포함)가 사라지고 모두 authorizer 불통으로 보인다. 되돌리면 옛 꼴로 돌아간다. 새 env와 설정은 없다.
  - 엔진이 쓰는 기본 MCP 서버(`github`, `werft`)가 내는 HTTP 오류는 본문 꼴만 바뀌고 상태 코드는 같다.
