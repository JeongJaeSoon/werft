### 운영자가 할 일

- **감사 기록 내보내기가 100,000행이나 10분에서 끊기지 않고 끝까지 가며, 같은 workspace의 둘째 내보내기는 `429` 대신 차례를 기다린다**(JeongJaeSoon/werft#3183). api를 web보다 먼저 올린다. 새 web은 옛 api의 100,000행 끊김을 알아보지 못한다. migration은 없다.
  - `Accept: application/x-ndjson` 내보내기를 읽는 스크립트는 첫 행 앞에 오는 `{"kind":"waiting","ahead":N}` 줄을 건너뛰게 고친다. 끝 줄은 `{"kind":"end","rows":N}`이고, `truncated`와 `next_cursor`는 더 없다.
  - api를 올릴 때 web도 함께 올린다. 옛 web과 새 api가 만나는 동안 기다린 내보내기 파일에는 `waiting` 줄이 들어갈 수 있으니, 그 파일은 다시 받는다.
  - 차례는 API 프로세스마다 센다. API를 여러 개 띄웠으면 다른 프로세스의 내보내기는 지금처럼 함께 돈다.
