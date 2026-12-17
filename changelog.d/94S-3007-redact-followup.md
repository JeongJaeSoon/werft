### 보안

- **실패한 DB 질의의 파라미터 값을 trace span, worker에 주는 503 답, 운영 CLI의 stderr에도 싣지 않는다**(JeongJaeSoon/werft#3569). 이전 판은 span으로 감싼 일(Slack 수신·전달 등)이 DB 질의 실패로 끝나면 span 상태 글에 그 질의의 파라미터 값을 함께 실었다. worker 요청이 설정이나 checkpoint 저장소를 읽지 못해 503으로 답할 때도 본문에 오류 글을 그대로 실었고, `admin close-session`·`admin bootstrap-owner`·`migrate-workspace`·`slack-install`·`demo-data`와, 잡지 않은 오류를 런타임에 맡기던 다른 운영 CLI(`settings`·`keys`·`grants`·`budget-unknown` 등)도 실패 글을 stderr에 그대로 찍었다. 이제 span 상태 글과 stderr에서는 그 자리가 `[params withheld]`로 바뀌고, 503 답은 무엇을 읽지 못했는지만 말한다.
  - trace collector(OTEL)에 이미 보관된 span의 상태 글에 DB 질의의 파라미터 값(토큰 hash, 사람이 쓴 글 등)이 남았을 수 있으니, trace의 보관 기간과 열람 권한을 확인한다.
  - 503의 원인은 이제 worker 로그가 아니라 API 로그의 warn 한 줄(`API request answered without its cause`)에 남는다. 그 줄의 오류 글도 파라미터 자리는 `[params withheld]`다.
