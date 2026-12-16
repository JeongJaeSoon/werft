### 운영자가 할 일

- **API 요청이 돌린 DB 쿼리마다 CLIENT span이 생긴다**(JeongJaeSoon/werft#3539). trace를 켠 설치에서는 요청 span 아래에 쿼리 막대가 `SELECT`, `INSERT`, `UPDATE` 같은 이름으로 보인다. 목록 밖의 쿼리는 `postgresql`로 보인다. 수집기로 가는 span 수와 저장량이 는다. 새 env와 설정은 없다. 표본 비율은 지금 값을 그대로 따른다.
  - API 요청 밖에서 도는 쿼리(heartbeat, 배경 루프, scheduler·slack·reconciler 프로세스)에는 span이 생기지 않는다.
  - `BEGIN`·`COMMIT`은 실패할 때만 span을 낸다.
  - 쿼리가 많은 route(`GET /v1/sessions/{id}`, `GET /v1/sessions/{id}/pending-requests`, `POST /v1/sessions`, worker `append-events`·`finalize`)는 쿼리마다 span을 내지 않고, 요청 span에 `werft.db.query_count`(쿼리 수)와 `werft.db.duration_ms`(쿼리 시간 합, ms)를 싣는다. 이 route에서도 실패한 쿼리는 늘 제 span을 낸다.
  - 속성은 `db.system.name`, `db.query.text`, 목록 안 쿼리의 `db.operation.name`, 실패 때 `error.type`(SQLSTATE 코드, 없으면 오류 class 이름)뿐이다.
  - `db.query.text`에는 `$1` 같은 자리표가 든 SQL 글만 싣는다. 파라미터 값은 싣지 않는다. SQL에 글자로 적힌 상수(`'...'`, `$$...$$`, 닫히지 않은 `'...`)는 `?`로 바꾸고, 로그와 같은 가림을 거친 뒤 256자에서 자른다(잘린 글은 `…`로 끝난다). DB 오류 글은 싣지 않는다.
