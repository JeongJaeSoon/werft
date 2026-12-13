### 운영자가 할 일

- **API 요청이 돌린 DB 쿼리마다 CLIENT span이 생긴다**(JeongJaeSoon/werft#TBD). trace를 켠 설치에서는 요청 span 아래에 쿼리 막대가 `SELECT`, `INSERT`, `BEGIN`, `COMMIT` 같은 이름으로 보인다. 목록 밖의 쿼리는 `postgresql`로 보인다. 수집기로 가는 span 수와 저장량이 는다. 새 env와 설정은 없다. 표본 비율은 지금 값을 그대로 따른다.
  - API 요청 밖에서 도는 쿼리(heartbeat, 배경 루프, scheduler·slack·reconciler 프로세스)에는 span이 생기지 않는다.
  - 속성은 `db.system.name`, `db.query.text`, 목록 안 쿼리의 `db.operation.name`, 실패 때 `error.type`(SQLSTATE 코드, 없으면 오류 class 이름)뿐이다.
  - `db.query.text`에는 `$1` 같은 자리표가 든 SQL 글만 싣는다. 파라미터 값은 싣지 않는다. SQL에 글자로 적힌 상수(`'...'`, `$$...$$`)는 `?`로 바꾸고, 로그와 같은 가림을 거친다. DB 오류 글은 싣지 않는다.
