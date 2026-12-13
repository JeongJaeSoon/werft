### 운영자가 할 일

- **`AUTH_MODE=none`을 없앤다. `/v1`은 API key와 웹 로그인 세션만 받고, `X-Owner-Id` 헤더는 아무 권한도 주지 않는다.** `none`으로 돌던 설치는 올리기 전에 key CLI(`apps/control-host/src/cli/keys.ts create`)로 key를 내고, 호출을 `Authorization: Bearer` 헤더로 바꾼다. `AUTH_MODE`가 `api-key`가 아니면 readiness가 503을 내고 로그에 `configuration: AUTH_MODE must be one of api-key`를 남긴다. 앞선 control-host로 되돌려도 key로 부르는 호출은 그대로 된다.
  - 다음 릴리스에서 `AUTH_MODE` 변수(chart의 `config.authMode`)가 없어진다.
