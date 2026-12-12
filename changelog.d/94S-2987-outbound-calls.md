### 운영자가 할 일

- **API가 GitHub, Slack Web API, OIDC 공급자로 보내는 요청에 CLIENT span이 생긴다**(JeongJaeSoon/werft#3238). 요청을 부른 API 요청의 span 아래에 `GET`, `POST` 같은 HTTP 메서드 이름으로 보인다. API 요청 밖에서 도는 일(배경 루프)의 호출에는 span이 생기지 않는다. 새 env와 설정은 없다.
  - 속성은 `http.request.method`, `server.address`, 기본이 아닌 `server.port`, `werft.http.path_shape`, `http.response.status_code`, 실패 때 `error.type`뿐이다. query, 헤더, 본문, 토큰은 싣지 않는다.
  - `werft.http.path_shape`는 경로에서 숫자·대문자가 섞였거나, 40자를 넘거나, 16진 꼴이거나, 비밀 꼴인 조각을 `{}`로 바꾼 것이다. 소문자 낱말인 owner·repo 이름은 그대로 남는다. Slack 호스트의 `/api/<메서드>`는 메서드 이름이 남는다.
  - 바깥 쪽으로 `traceparent` 헤더를 보내지 않는다.
