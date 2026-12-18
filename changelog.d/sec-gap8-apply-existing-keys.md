### 보안

- **admin이 만료 없는 API key에 최대 수명을 적용할 수 있다.**(JeongJaeSoon/werft#3631) `GET /v1/credential-lifetimes/existing-keys`가 옮길 개인·에이전트 key의 종류별 수와 그중 가장 최근에 쓴 때, 만료 없는 운영자 key의 수를 보여 주고, `POST /v1/credential-lifetimes/existing-keys/apply`가 그 워크스페이스에서 폐기되지 않고 만료 없는 key에 그때부터 30일 뒤 만료를 준다. 이미 있는 key에는 종류의 최대 수명과 상관없이 30일 유예를 주고, 새로 발급하는 key는 최대 수명을 따른다. 제한 없음인 종류, 이미 만료가 있는 key, 운영자 key는 그대로다. 옮긴 key는 key 목록에 `lifetime_applied_at`을 싣고, 옮긴 key가 있으면 `apply_credential_lifetimes` receipt가 남는다. 로그인한 admin만 할 수 있다.

### 운영자가 할 일

- **올려도 key는 달라지지 않는다.**(JeongJaeSoon/werft#3631) migration `0574_api_key_lifetime_applied`가 `api_keys`에 빈 열 하나를 더할 뿐이고, admin이 적용하기 전에는 어떤 key의 만료도 바뀌지 않는다. 앞선 릴리스는 이 열을 읽지 않으므로 되돌려도 따로 할 일은 없고, 그사이 적용으로 받은 만료는 남는다.
