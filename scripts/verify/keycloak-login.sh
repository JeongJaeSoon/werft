#!/usr/bin/env bash
# The whole Keycloak sign-in walk of features/keycloak-login.md on a fresh
# keycloak-up.sh run, in the run's headless Chrome: add the provider, test
# it, enable it, link the owner, first sign-up, the unverified refusal,
# disabling ends the provider's sessions, the wrong PKCE verifier, and no
# secret in the API's log. Each step prints `ok <sub-feature>`; the first
# that does not hold prints `FAIL <sub-feature>: <what>`, leaves
# evidence/fail-<sub-feature>.png and exits 1. The CI workflow
# keycloak-login.yml runs this same script.
#
#   keycloak-login.sh <run id | run dir>
#
# The client secret and the users' password reach the browser through
# `type-state` and grep through a pipe; nothing here prints them.
set -uo pipefail
[ "$#" = 1 ] || { echo "usage: keycloak-login.sh <run id | run dir>" >&2; exit 2; }
scripts=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
. "$scripts/lib.sh" "$1" || exit 2
[ -n "${KEYCLOAK_PORT:-}" ] || { echo "keycloak-login.sh: run $1 was not started by keycloak-up.sh" >&2; exit 2; }
RUN=$VERIFY_RUN
KC=http://localhost:$KEYCLOAK_PORT/realms/werft
PAGE=$CONSOLE_ORIGIN/settings/workspace/login
step=kc-launch

B() { node "$scripts/browser.mjs" "$RUN" "$@"; }
WU() { node "$scripts/web-user.mjs" "$RUN" "$@"; }
fail() {
  echo "FAIL $step: $*"
  B shot "fail-$step" full >/dev/null 2>&1 || true
  exit 1
}
ok() { echo "ok $step"; }
# eval prints JSON; a string comes back quoted.
value() { B eval "$1" 2>/dev/null | sed -e 's/^"//' -e 's/"$//'; }
# `click` exits 0 on "not found", so its first word is checked.
click() {
  local out
  out=$(B click "$1") || fail "click $1: browser.mjs failed"
  echo "  $out"
  case "$out" in clicked*) ;; *) fail "click $1: $out" ;; esac
}
# A setting row names its switch with a <label>, which no selector can follow.
press_switch() {
  local out
  out=$(value "(() => { const named = [...document.querySelectorAll('[role=switch]')].filter((el) => [...el.labels].some((label) => label.textContent.trim() === '$1')); if (named.length !== 1) return named.length + ' found'; named[0].click(); return 'pressed'; })()")
  [ "$out" = pressed ] || fail "switch $1: ${out:-browser.mjs failed}"
  echo "  pressed the switch $1"
}
type_in() { B type "$1" "$2" >/dev/null || fail "type into $1"; }
# Waits for the page to reach a path on the console that matches the
# extended regex, across the provider's redirects.
on_console() {
  local where=
  for _ in $(seq 1 40); do
    where=$(value 'location.origin + location.pathname')
    case "$where" in "$CONSOLE_ORIGIN"*) [[ "${where#"$CONSOLE_ORIGIN"}" =~ ^$1$ ]] && return 0 ;; esac
    sleep 0.5
  done
  fail "expected $CONSOLE_ORIGIN path ^$1\$, at ${where:-nothing}"
}
on_keycloak() {
  local where=
  for _ in $(seq 1 40); do
    where=$(value 'location.origin + location.pathname')
    case "$where" in "http://localhost:$KEYCLOAK_PORT/"*) return 0 ;; esac
    sleep 0.5
  done
  fail "expected Keycloak's sign-in form, at ${where:-nothing}"
}
text_of() { value "[...document.querySelectorAll('$1')].map((el) => el.textContent).join(' | ').replace(/\\s+/g, ' ')"; }
expect_text() {
  local got=
  for _ in $(seq 1 20); do
    got=$(text_of "$1")
    case "$got" in *"$2"*) echo "  $1: $got"; return 0 ;; esac
    sleep 0.5
  done
  fail "expected \"$2\" in $1, got \"$got\""
}
me() { value "fetch('/v1/auth/me').then(async (r) => r.status + (r.ok ? ' ' + (await r.json()).user.email : ''))"; }
expect_me() {
  local got
  got=$(me)
  [ "$got" = "$1" ] || fail "expected /v1/auth/me \"$1\", got \"$got\""
  echo "  me: $got"
}
werft_logout() {
  local got
  got=$(value "fetch('/v1/auth/logout', { method: 'POST', headers: { 'X-Requested-With': 'werft-web' } }).then((r) => r.status)")
  [ "$got" = 204 ] || fail "logout answered $got"
}
keycloak_login() {
  on_keycloak
  B type '#username' "$1" >/dev/null || fail "no username field on Keycloak's form"
  B type-state '#password' KEYCLOAK_WERFT_USER_PASSWORD >/dev/null || fail "no password field on Keycloak's form"
  click '#kc-login'
}
# Keycloak keeps a session of its own in the browser; without this the next
# sign-in is whoever signed in last.
keycloak_logout() {
  B open "$KC/protocol/openid-connect/logout" >/dev/null || fail "Keycloak's logout page"
  click '#kc-logout'
}
sign_in_with_keycloak() {
  B open "$CONSOLE_ORIGIN/login" >/dev/null || fail "open /login"
  click "Keycloak 계정으로 로그인"
}
# ap_web prints the body, then the status on the last line.
web() {
  local out
  out=$(ap_web "$@") || fail "$1 $2: curl failed"
  WEB_STATUS=$(printf '%s\n' "$out" | tail -n 1)
  WEB_BODY=$(printf '%s\n' "$out" | sed '$d')
}
sql() { ap_compose exec -T postgres psql -U postgres -d sessions -Atc "$1"; }
shot() { B shot "$step" full >/dev/null 2>&1 || true; }

# 1. The same discovery document from this host and from the API's container.
issuer=$(curl -fsS "$KC/.well-known/openid-configuration" | node -e '
  const d = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  console.log(d.issuer, d.authorization_response_iss_parameter_supported, d.code_challenge_methods_supported.includes("S256"));') ||
  fail "no discovery document at $KC"
[ "$issuer" = "$KC true true" ] || fail "discovery: $issuer"
from_api=$(ap_compose exec -T api bun -e 'console.log((await fetch(process.argv.at(-1))).status)' "$KC/.well-known/openid-configuration")
[ "$from_api" = 200 ] || fail "discovery from the api container: ${from_api:-no answer}"
WU bootstrap owner >/dev/null || fail "bootstrap owner"
WU login owner >/dev/null || fail "owner's password session for curl"
# The steps find buttons and notices by their Korean text, and the console
# follows the browser's language (a runner's Chrome is en-US).
mkdir -p "$RUN/browser" && mkdir -p -m 700 "$RUN/browser/profile" && mkdir -p "$RUN/browser/profile/Default"
[ -e "$RUN/browser/profile/Default/Preferences" ] ||
  printf '{"intl":{"accept_languages":"ko,en-US,en"}}\n' >"$RUN/browser/profile/Default/Preferences"
B start >/dev/null || fail "Chrome did not start"
lang=$(value 'navigator.language')
[ "$lang" = ko ] || fail "the browser's language is ${lang:-unknown}, not ko"
login=$(B login owner) || fail "browser login"
[ "$login" = "login owner -> /" ] || fail "browser login: $login"
ok

step=kc-add
B open "$PAGE" >/dev/null || fail "open $PAGE"
click "로그인 서비스 추가"
type_in '[name="display_name"]' Keycloak
type_in '[name="issuer"]' "$KC"
click "만들기"
on_console '/settings/workspace/login/[^/]+'
PID=$(value "location.pathname.split('/').pop()")
echo "  provider: $PID"
shot
ok

step=kc-test
click "바꾸기"
type_in '[name="client_id"]' werft-console
click "저장"
click "값 넣기"
B type-state '[name="value"]' KEYCLOAK_WERFT_CLIENT_SECRET >/dev/null || fail "no secret field"
click "저장"
click "테스트 로그인"
keycloak_login bo
on_console "/auth/callback/$PID"
expect_text main "테스트가 통과했습니다."
account=$(value "[...document.querySelectorAll('dt')].map((dt) => dt.textContent + ': ' + dt.nextElementSibling.textContent).join(' | ')")
echo "  $account"
case "$account" in *bo@acme.example*) ;; *) fail "the tested account is not bo@acme.example" ;; esac
shot
ok

step=kc-enable
B open "$PAGE/$PID" >/dev/null || fail "open the provider"
click "켜기"
# What a press came to is said over the page's foot, outside main, for 4 s.
expect_text '[data-slot=toast]' "켰습니다."
click "규칙 바꾸기"
type_in '[name="allowed_domains"]' acme.example
click "저장"
expect_text main "acme.example"
B open "$PAGE" >/dev/null || fail "open $PAGE"
press_switch "초대받은 사람만"
# The later steps only sign in people from acme.example, so a rule that was
# dropped on the way would not show there.
ap_as owner 2>/dev/null || fail "no owner cookie"
rules=
for _ in $(seq 1 20); do
  web GET /v1/login-providers
  rules=$(printf '%s' "$WEB_BODY" | PID=$PID node -e '
    const p = JSON.parse(require("node:fs").readFileSync(0, "utf8")).providers?.find((p) => p.id === process.env.PID);
    console.log(p ? `${p.allowed_domains.join(",")} ${p.jit_role}` : "no provider");' 2>/dev/null)
  [ "$rules" = "acme.example member" ] && break
  sleep 0.5
done
[ "$rules" = "acme.example member" ] || fail "saved rules are \"${rules:-unreadable}\" (GET /v1/login-providers $WEB_STATUS), not acme.example and member"
echo "  rules: $rules"
web GET /v1/auth/login-methods
[ "$WEB_STATUS" = 200 ] || fail "login-methods answered $WEB_STATUS"
printf '%s' "$WEB_BODY" | PID=$PID node -e '
  const b = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  process.exit(b.providers?.some((p) => p.id === process.env.PID && p.display_name === "Keycloak") ? 0 : 1);' ||
  fail "login-methods lists no enabled Keycloak: $WEB_BODY"
shot
ok

# bo first joins with a password under the address Keycloak vouches for. The
# owner's test sign-in left bo's Keycloak session in this browser, so the
# sign-in comes back without the form and lands on bo's account. A member who
# manages no agent has no overview: `/` sends them to the inbox.
step=kc-auto-link
WU invite owner bo member bo@acme.example >/dev/null || fail "invite bo"
WU accept bo >/dev/null || fail "bo accepts with a password"
bo_id=$(sql "select id from users where email = 'bo@acme.example'")
[ -n "$bo_id" ] || fail "bo has no account"
werft_logout
sign_in_with_keycloak
on_console /inbox
expect_me "200 bo@acme.example"
row=$(sql "select u.password_hash is not null, (select count(*) from login_methods l where l.user_id = u.id and l.kind = 'oidc'), (select count(*) from receipts r where r.operation = 'link_login_method' and r.result->>'via' = 'verified_email' and r.actor->>'actor_user_id' = u.id::text) from users u where u.id = '$bo_id'")
[ "$row" = "t|1|1" ] || fail "bo after the sign-in (password kept|oidc methods|receipts): ${row:-none}"
confirmed=$(sql "select confirmed from login_methods where user_id = '$bo_id' and kind = 'oidc'")
[ "$confirmed" = f ] || fail "bo's Keycloak method, joined by address, has confirmed = ${confirmed:-null}"
echo "  bo: password kept, 1 unconfirmed Keycloak method, 1 receipt"
# The second sign-in takes the link, not the address.
werft_logout
sign_in_with_keycloak
on_console /inbox
expect_me "200 bo@acme.example"
row=$(sql "select (select count(*) from login_methods l where l.user_id = u.id and l.kind = 'oidc'), (select count(*) from receipts r where r.operation = 'link_login_method' and r.actor->>'actor_user_id' = u.id::text) from users u where u.id = '$bo_id'")
[ "$row" = "1|1" ] || fail "bo after the second sign-in (oidc methods|receipts): ${row:-none}"
shot
ok

step=kc-first-signup
werft_logout
keycloak_logout
sign_in_with_keycloak
keycloak_login ana
on_console /inbox
expect_me "200 ana@acme.example"
row=$(sql "select m.role, u.password_hash is null from users u join memberships m on m.user_id = u.id where u.email = 'ana@acme.example'")
[ "$row" = "member|t" ] || fail "ana's account: ${row:-none}"
shot
ok

# The owner hands the role over with a password. ana has none, so handing it
# back takes signing in at Keycloak again: as somebody else it is refused, and
# a Keycloak session that is still live is asked for the password all the same.
step=kc-owner-transfer
owner_id=$(sql "select id from users where email = 'owner@example.test'")
ana_id=$(sql "select id from users where email = 'ana@acme.example'")
expect_primary() {
  local got
  got=$(sql "select primary_owner_user_id from workspaces")
  [ "$got" = "$1" ] || fail "the primary owner is ${got:-nobody}, not $1"
}
TRANSFER='button[aria-label="프라이머리 오너 넘기기"]'
# Fills the transfer form for the owner with this name and email.
transfer_to() {
  B open "$CONSOLE_ORIGIN/settings/workspace" >/dev/null || fail "open the settings"
  local picked=
  for _ in $(seq 1 20); do
    [ "$(value "!!document.querySelector('$TRANSFER')")" = true ] && break
    sleep 0.5
  done
  click "$TRANSFER"
  type_in '[role=dialog] [role=combobox]' "$1"
  for _ in $(seq 1 20); do
    picked=$(value "(() => { const one = [...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('$2')); one?.click(); return one ? 'picked' : 'none'; })()")
    [ "$picked" = picked ] && break
    sleep 0.5
  done
  [ "$picked" = picked ] || fail "$2 is not among the owners to pick"
  type_in '[role=dialog] input[autocomplete=off]:not([role=combobox])' "$1"
}
name_of() { sql "select display_name from users where id = '$1'"; }
ap_as owner 2>/dev/null || fail "no owner cookie"
web PATCH "/v1/members/$ana_id" '{"role":"owner"}'
[ "$WEB_STATUS" = 200 ] || fail "making ana an owner answered $WEB_STATUS: $WEB_BODY"
expect_primary "$owner_id"
werft_logout
login=$(B login owner) || fail "browser login"
[ "$login" = "login owner -> /" ] || fail "browser login: $login"
transfer_to "$(name_of "$ana_id")" ana@acme.example
B type-password '[role=dialog] [name=current_password]' owner >/dev/null || fail "no password field"
shot
click '[role=dialog] button[type=submit]'
# Who handed it over is a plain owner at once: no transfer row, no reload.
expect_text '[aria-label="사용자 메뉴"]' "오너"
expect_primary "$ana_id"
echo "  owner -> ana with the owner's password"

werft_logout
keycloak_logout
sign_in_with_keycloak
keycloak_login ana
on_console /
keycloak_logout
transfer_to "$(name_of "$owner_id")" owner@example.test
click '[role=dialog] button[type=submit]'
keycloak_login bo
on_console /settings/workspace
expect_text '[role=dialog]' "다른 계정으로 다시 로그인했습니다"
expect_primary "$ana_id"
expect_me "200 ana@acme.example"
echo "  signed in again as bo: refused, ana still has the role"

werft_logout
keycloak_logout
sign_in_with_keycloak
keycloak_login ana
on_console /
transfer_to "$(name_of "$owner_id")" owner@example.test
click '[role=dialog] button[type=submit]'
# The live Keycloak session is ana's, so the form asks only for the password.
on_keycloak
B type-state '#password' KEYCLOAK_WERFT_USER_PASSWORD >/dev/null || fail "Keycloak did not ask ana to sign in again"
click '#kc-login'
on_console /settings/workspace
expect_primary "$owner_id"
expect_me "200 ana@acme.example"
receipts=$(sql "select count(*) from receipts where operation = 'transfer_primary_owner'")
[ "$receipts" = 2 ] || fail "transfer_primary_owner receipts: $receipts, not 2"
echo "  ana -> owner by signing in again; 2 receipts"
shot
ok

step=kc-unverified-refused
werft_logout
keycloak_logout
sign_in_with_keycloak
keycloak_login uma
on_console '/(login|auth/callback/[^/]+)'
expect_text '[role=alert]' "이 계정으로 로그인하지 못했습니다"
count=$(sql "select count(*) from users where email = 'uma@acme.example'")
[ "$count" = 0 ] || fail "uma has an account ($count)"
shot
ok

step=kc-disable-ends-sessions
keycloak_logout
sign_in_with_keycloak
keycloak_login ana
on_console /
expect_me "200 ana@acme.example"
ap_as owner 2>/dev/null || fail "no owner cookie"
web POST "/v1/login-providers/$PID/disable"
[ "$WEB_STATUS" = 200 ] || fail "disable answered $WEB_STATUS: $WEB_BODY"
revoked=$(printf '%s' "$WEB_BODY" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0, "utf8")).sessions_revoked)')
[ "${revoked:-0}" -ge 1 ] 2>/dev/null || fail "sessions_revoked: ${revoked:-none}"
echo "  sessions_revoked: $revoked"
expect_me 401
web GET /v1/auth/me
[ "$WEB_STATUS" = 200 ] || fail "the owner's password session answered $WEB_STATUS"
web GET /v1/auth/login-methods
printf '%s' "$WEB_BODY" | node -e '
  const b = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  process.exit(Array.isArray(b.providers) && b.providers.length === 0 ? 0 : 1);' ||
  fail "login-methods still lists a provider: $WEB_BODY"
ok

# Throws one test flow away, so after the provider is off.
step=kc-pkce
login=$(B login owner) || fail "browser login"
[ "$login" = "login owner -> /" ] || fail "browser login: $login"
"$scripts/keycloak-pkce.sh" "$RUN" "$PID" || fail "keycloak-pkce.sh"
ok

step=kc-no-secret-in-logs
# A log that could not be read would match nothing.
api_log=$(ap_compose logs --no-color api) || fail "could not read the API's log"
[ -n "$api_log" ] || fail "the API's log is empty"
for name in KEYCLOAK_WERFT_CLIENT_SECRET KEYCLOAK_WERFT_USER_PASSWORD; do
  lines=$(printf '%s\n' "$api_log" | grep -c -F -f <(printf '%s\n' "${!name}"))
  [ "$lines" = 0 ] || fail "$name is on $lines line(s) of the API's log"
  echo "  $name in the API's log: 0 lines"
done
ok
echo "keycloak-login.sh: every step held"
