# 운영 조회

운영자와 호출자는 스택이 준비됐는지, API 문서와 설치 상한·세션 사용량이 어떤지 읽는다.

## Sub-features

- `readyz` `GET /readyz` → `{"status":"ready","checks":{"database":"ok","schema":"ok","config":"ok"}}`.
- `docs` `GET /docs` → API reference HTML.
- `limits` `GET /v1/limits` → 설치 상한과 사용량. 로그인한 workspace admin만 읽는다. `?scope=me`는 로그인한 구성원 누구나 세션 한도 넷만(`usage` 없이) 읽는다. API key는 어느 쪽이든 403이다.
- `usage` `GET /v1/sessions/{id}/usage` → 세션 비용·대기 입력 수.
- `summary` `GET /v1/usage/summary?scope=me|installation&since=&until=` → 기간에 만든 세션의 수·비용·token·실행 시간 합. 로그인 cookie로만 읽는다(API key는 어느 쪽이든 403 `web_session_required`). `installation`은 admin만.

## How to get to it (user POV)

- 브라우저나 curl로 `$API/readyz`, `$API/docs`.
- key 호출자: `/v1/sessions/{id}/usage`.
- owner의 웹 cookie(`ap_as owner` 뒤 `ap_web`): `/v1/limits`, `/v1/usage/summary?scope=installation`. 홈과 `/operations` 화면이 부르는 방식이다.
- member의 웹 cookie: `/v1/limits?scope=me`, `/v1/usage/summary?scope=me`. member가 보는 `/operations/limits` 표와 사용량 화면이 이것을 부른다.

## Driving it with lib.sh

Preconditions:

- `doctor.sh <run id>`가 ready. `/v1/*`에는 `sessions:read` key.

```sh
. scripts/verify/lib.sh <run id>
```

- **준비.** `curl -sS "$API/readyz"` → 위 JSON.
- **문서.** `curl -sS -o "$EVIDENCE/docs.html" -w '%{http_code} %{content_type}\n' "$API/docs"` → `200 text/html; charset=utf-8`.
- **상한.** `ap_as owner; ap_web GET /v1/limits` → `200`, `scope: "installation"`, `limits.execution_slot_limit` 등. member cookie나 `ap_get`(key)은 `403 FORBIDDEN`. member cookie로 `GET /v1/limits?scope=me` → `200`, `scope: "me"`, `limits`에 `max_turn_seconds`·`session_cost_limit_usd`·`session_token_limit` 셋만 있고 `usage`가 없다.
- **기간 합계.** `ap_get "/v1/usage/summary?scope=me&since=$(date -u +%Y-%m-01)"`(key) → `403` `web_session_required`. member cookie로 `scope=me`는 그 사람의 세션(개인 key로 만든 것 포함), `scope=installation`은 admin만 `200`이고 나머지는 `403`.
- **사용량.** `ap_get "/v1/sessions/$SID/usage"` → `200`.
- **브라우저 확인**이 필요하면 Orca의 `orca tab`으로 `$API/docs`를 연다(작업 전 브라우저 잠금이 있으면 잡고, 끝나면 푼다).

## Gotchas

- `/readyz`는 인증이 없다. `/v1`은 key도 웹 cookie도 없으면 401.
- `/docs`는 외부 스크립트 없이 열리는 정적 HTML이다. 브라우저 확인은 필수가 아니다.

화면은 “사용량·한도”(`/operations`)의 사용량 탭(`/operations/usage`)과 팀 예산 탭(`/operations/limits`)이다. 사용량 탭은 내 사용량과 owner 전용 설치 전체를 고르고 세션·실행 시간·추정 비용·토큰과 UTC 집계 기준을 표시한다. 실행 용량 카드는 owner의 개요 탭에 있고, 팀 예산 탭은 owner에게 설치·세션 한도 표("적용 중인 한도")를, member에게 `scope=me`로 읽은 구성원·세션 한도 표를 보인다. summary의 period는 생성 시각 기준 `[since,until)`이고 basis는 created_in_period·provider_usage_estimate·turn_wall_clock이다. 절차: [procedures.md](procedures.md) P-API-USAGE·P-WEB-USAGE. 소스: `packages/contracts/src/api/usage.ts`, `packages/platform/src/usage/usage-service.ts`, `apps/web/src/routes/operations.tsx`, `packages/react/src/components/operations/installation-limits.tsx`.
