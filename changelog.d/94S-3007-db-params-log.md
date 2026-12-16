### 보안

- **DB 질의가 실패했을 때 로그에 그 질의의 파라미터 값을 싣지 않는다**. 이전 판은 실패한 질의를 error·warn 로그에 남길 때 SQL 글 뒤에 파라미터 값(토큰 hash, 사람이 쓴 글 등)을 함께 실었다. 이제 그 자리는 `[params withheld]`로 바뀌고, SQL 글과 SQLSTATE(`error.code`), 오류 클래스 이름(`error.kind`, 예: `DrizzleQueryError`)은 남는다. 보관 중인 이전 판의 api·worker 로그에 DB 파라미터 값이 남았을 수 있으니, 로그를 모으는 곳의 보관 기간과 열람 권한을 확인한다. (JeongJaeSoon/werft#3558)
  - worker의 pending-control 요청에서 `answers_after`와 register-pending의 `checkpoint.answers_through`가 2147483647을 넘으면 api가 DB에 묻기 전에 400 `BAD_REQUEST`로 거절한다. worker는 서버가 준 값만 보내므로 할 일은 없다.
