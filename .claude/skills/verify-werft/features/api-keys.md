# API key

구성원은 웹 로그인 cookie로 `POST /v1/api-keys`를 불러 개인 key와 에이전트 key를 낸다([access-control.md](./access-control.md) d). 호출자는 `Authorization: Bearer <key>`로 `/v1`을 부르고, key가 가진 scope 밖의 동작은 403, 폐기된 key는 401을 받는다.

## Sub-features

- `key-personal` `web-user.mjs <run id> key <who> personal <scopes>`(데모 데이터가 있는 스택은 `scripts/local.sh demo-key --scopes …`)가 key를 낸다. `GET /v1/auth/me`가 `principal.kind: "api_key"`와 workspace를 돌려준다.
- `key-whoami` `GET /v1`이 `owner_id`를 돌려준다.
- `key-scope-denied` scope 밖의 호출은 403 `This credential does not hold <scope>`.
- `key-revoke` `DELETE /v1/api-keys/{id}` 뒤 같은 key는 401.

## How to get to it (user POV)

- 웹 콘솔: 내 계정 > 개인 API 키에서 만들고 폐기한다.
- 호출자: 아무 HTTP 클라이언트로 `Authorization: Bearer`.

## Driving it with lib.sh

Preconditions:

- `doctor.sh <run id>`가 ready.
- owner가 [web-login.md](./web-login.md)로 login했다.

```sh
. scripts/verify/lib.sh <run id>
node scripts/verify/web-user.mjs <run id> key owner personal sessions:read,sessions:write
ap_as owner
```

- **발급.** 위 블록 → `201`, 응답의 `key.id`가 key id다(secret은 `keys/owner`에만 남는다).
- **누구인가.** `ap_get /v1` → `200`과 `owner_id`.
- **scope 밖.** read·write key로 `ap_post "/v1/sessions/<SID>/pause" '{"expected_revision":1,"reason":"verify"}'` → `403` `This credential does not hold sessions:control`. `<SID>`는 [sessions.md](./sessions.md)에서 만든 세션이다(scope 검사가 먼저라 아무 UUID여도 403).
- **폐기.** `ap_web DELETE /v1/api-keys/<key id>` → `200`.
- **폐기 후.** `ap_get /v1` → `401` `UNAUTHORIZED`.
- **증거.** `| tee "$EVIDENCE/api-keys.txt"`. key 값은 남기지 않는다.

## Gotchas

- key는 다시 볼 수 없다. 잃으면 새로 발급한다.
- API key로 `POST /v1/api-keys`를 부르면 `403` `reason_code: web_session_required`이다.
