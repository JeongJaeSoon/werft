### 운영자가 할 일

- **Compose 기본값으로 돌던 설치는 값을 바꿔야 올라온다.**(JeongJaeSoon/werft#3524) 판정기 토큰(`EGRESS_AUTHORIZER_TOKEN`)이나 앱 DB 비밀번호(`POSTGRES_APP_PASSWORD`, api의 `DATABASE_URL`에 든 값)가 `infra/compose.core.yml`에 적힌 로컬 스택용 기본값이면 api가 시작을 거절한다. 이 값들은 공개돼 있어서, 그 값을 내는 누구나 판정기에서 모델·저장소 자격을 받아 가거나 앱 role로 DB 행을 읽고 쓸 수 있었다. 거절 로그는 바꿀 변수와 값을 만드는 명령만 적고 값은 적지 않는다. 올리기 전에 두 값을 새로 만들어 넣는다.
  - `EGRESS_AUTHORIZER_TOKEN`은 `openssl rand -hex 24`로 만들어 api와 egress-proxy에 같은 값을 준다.
  - `POSTGRES_APP_PASSWORD`는 `openssl rand -hex 16`으로 만들고 migrate를 다시 돌린다. migrate가 시작할 때마다 앱 role의 비밀번호를 그 값으로 다시 정한다.
  - `scripts/test-ops.sh init-config`로 만든 설치와 `scripts/local.sh`로 띄운 로컬 스택은 이미 무작위 값을 쓰므로 할 일이 없다. `local.sh`는 셸과 `.env`에 값이 없으면 project마다 한 번 만들어 `AGENT_PLATFORM_STATE_DIR`(기본 `~/.local/state/werft`)에 두고 다시 쓴다.
  - `INSTALLATION_PROFILE=test`인 시험 스택은 거절하지 않는다.
