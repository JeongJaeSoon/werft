### 보안

- **로그인과 API key에 종류별 최대 수명을 둔다.**(JeongJaeSoon/werft#3526) 설치 설정에 로그인(기본 90일), 개인·에이전트·운영자 key(기본 365일), 조직 관리 key(기본 90일, 아직 발급하지 않음)의 최대 날수가 생긴다. admin이 로그인 세션으로 `GET`·`PATCH /v1/credential-lifetimes`로 읽고 바꾸며(1~365일, `null`은 제한 없음, 조직 관리 key는 `null`을 받지 않는다), 바꿀 때마다 앞 값과 뒤 값을 담은 `set_credential_lifetimes` receipt가 남는다. 환경 변수로는 정하지 않는다.
  - 로그인은 14일 동안 쓰지 않으면 끝나는 것에 더해, 얼마나 쓰든 로그인한 때부터 센 최대 수명에서 끝난다. 값은 요청마다 읽어 낮추면 바로 듣는다.
  - key는 발급할 때 만료를 찍는다. 만료를 비우면 90일(최대 수명이 더 짧으면 그 값)로 채우고, 최대 수명보다 긴 만료는 `400 BAD_REQUEST`(`details.reason_code: expires_beyond_max`, `details.max_days`)로 거절한다. 인증할 때는 다시 계산하지 않는다.

### 운영자가 할 일

- **올린 날 90일이 넘은 로그인은 다음 요청에서 다시 로그인한다.**(JeongJaeSoon/werft#3526) 에이전트 세션은 서버에서 계속 돌아 잃는 것이 없다. 전처럼 두려면 올린 뒤 admin이 `PATCH /v1/credential-lifetimes`에 `{"web_session_max_days": null}`을 저장한다.
- **만료 없이 발급하던 key는 이제 90일 뒤에 만료된다.**(JeongJaeSoon/werft#3526) API(`POST /v1/api-keys`), 콘솔, `keys create` 모두 같다. 만료가 없기를 기대하고 key를 발급하는 스크립트는 최대 수명(기본 365일) 안의 `expires_at`이나 `keys create --expires-in-days <days>`를 넣는다. 365일보다 뒤의 `expires_at`을 보내던 호출은 `400`을 받는다. 어떤 종류를 전처럼 두려면 그 종류의 값에 `null`을 저장한다.
  - `keys create`는 stderr에 `key_id` 줄 다음으로 `expires_at <시각|never>` 줄을 하나 더 적는다. stdout의 평문 한 줄은 그대로다.
- **이미 있는 key는 올려도, 최대 수명을 바꿔도 달라지지 않는다.**(JeongJaeSoon/werft#3526) 만료가 없는 key는 계속 만료가 없다.
- **되돌려도 따로 할 일은 없다.**(JeongJaeSoon/werft#3526) migration `0536_credential_lifetimes`가 `login_settings` 한 줄에 열 다섯을 더하고, 앞선 릴리스는 이 열을 읽지 않는다. 되돌리면 로그인은 전처럼 밀리고 key는 요청한 만료로 발급되며, 그사이 발급한 key의 만료는 남는다.
  - 새 web의 key 발급 화면은 "비우면 90일 뒤 만료"라고 안내한다. 앞선 api가 섞여 도는 동안에는 비운 key가 만료 없이 발급되므로, api와 web을 함께 올리거나 api를 먼저 올린다.
