### 운영자가 할 일

- **깨지는 업그레이드 안내: API의 HTTP span에서 `error.type` 값이 `http_503` 꼴에서 상태 숫자 글자(`503`)로 바뀐다. 저장한 trace 검색·대시보드·경보의 `error.type:http_5xx` 조건을 `error.type:5xx`로 고친다(예: `error.type:http_503` → `error.type:503`).**(JeongJaeSoon/werft#3412) OpenTelemetry HTTP 규약의 값이고, 바깥 호출 CLIENT span은 이미 이 꼴이었다. 새 env와 설정은 없다. 되돌리면 옛 값으로 돌아간다.
  - 같은 판에서 span에 둘이 더해진다. 모든 span의 resource에 로그 줄의 `version`과 같은 `service.version`(이미지의 Werft 판, 없으면 `0.0.0-unknown`)이 있다. API가 오류 코드로 답한 요청의 span에는 4xx도 `werft.error.code`, `werft.error.category`, `werft.error.retryable`이 있어 로그의 `error.code`와 같은 낱말로 찾는다.
