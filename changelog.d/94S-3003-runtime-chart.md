### 보안

- **대화 runtime이 시작할 때 api에 등록해 자기 bearer를 받고, 그 값을 메모리에만 둔다.** Kubernetes에서는 chart가 runtime Pod에 쓰임 `werft-conversation-runtime`의 서비스 계정 토큰을 붙이고, Compose에서는 api와 runtime만 붙는 메모리 볼륨의 등록 소켓을 쓴다. api가 판단해 거절하면 runtime은 30초 뒤 내려가고 다시 뜬 프로세스가 새 `runtime_id`로 다시 등록한다. 정상 종료는 진행 중 턴을 모두 보고한 뒤 bearer를 돌려준다.

### 운영자가 할 일

- **api를 대화 runtime보다 먼저 올린다.** chart의 단계 순서가 이미 그렇다. 등록을 모르는 옛 api에는 `CONVERSATION_RUNTIME_TOKEN`이 있는 runtime은 그 값으로 돌고 경고 한 줄을 남기며, 없는 runtime은 새 api가 뜰 때까지 다시 묻는다. `CONVERSATION_RUNTIME_TOKEN`은 선택 값이 되었다. 없어도 api는 등록할 수 있는 설치(Kubernetes, 등록 소켓을 붙인 Compose)에서 런타임 경로를 열고 등록으로 받은 bearer만 받는다. 이미 둔 설치는 그대로 동작한다.
  - Kubernetes: `conversationRuntime.enabled`를 켠 설치는 chart가 서비스 계정 `<release>-conversation-runtime`을 새로 만들고, runtime Pod에 토큰 볼륨을, api Pod에 자기 계정 토큰·클러스터 CA 볼륨을 붙인다. runtime이 release 네임스페이스에서 쓰던 `<release>-worker` 서비스 계정은 더 만들지 않는다. 새 Role은 없고 Kubernetes 1.21 이상이 필요하다.
  - Compose: `infra/compose.conversation-runtime.yml`이 볼륨 `conversation-runtime-enroll`을 api와 runtime에만 붙인다(runtime은 읽기 전용). 직접 만든 compose 파일은 같은 볼륨을 이 둘에만 붙이고 runtime에 `depends_on: api: condition: service_healthy`를 둔다.
