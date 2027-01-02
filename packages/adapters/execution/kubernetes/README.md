# @werft-ai/execution-kubernetes

`ExecutionBackend`을 Kubernetes로 구현한 패키지다. launch 하나가 다음 둘을 만든다.

- worker Pod 하나. 이름은 `ap-worker-<installation>-<execution>-g<generation>`이다.
- 세션의 workspace PVC(`<접두>-<installation>-<session>`, 접두 기본값 `werft-ws-`)를 Pod에 마운트한다. PVC는 이 유도된 이름으로 찾으므로 접두가 곧 조회 키다.
  마운트 지점은 `workspaceDir`(`/workspace`)이고, worker는 그 아래 `repo/`에 checkout한다(`WORKER_WORKSPACE_DIR`). 새 볼륨의 루트는 root 소유라(fsGroup은 그룹만 바꾼다) git이 그 자리의 저장소를 "dubious ownership"으로 거부하기 때문이다. `repo/`는 worker가 자기 uid로 만든다.

`providerRef`는 Pod UID다. Pod와 PVC를 지울 때는 `DeleteOptions.preconditions.uid`를 붙여서, 같은 이름에 새로 생긴 다른 Pod·PVC를 건드리지 않는다.

## scheduler RBAC

worker namespace 하나에만 거는 `Role`이다. 어댑터가 실제로 부르는 동사만 담았고, chart가 이 목록 그대로 Role을 만든다.

| resource | verbs | 쓰는 곳 |
| --- | --- | --- |
| `pods` | get, list, create, delete, patch | 생성·adopt·inspect·`listManaged`·terminate. `removeWorkspace`의 사용 중 확인에도 쓴다. patch는 데운 Pod가 세션을 받을 때만 쓴다(아래 "데운 Pod") |
| `pods/log` | get | 실패한 worker의 로그 tail. 아래 "종료 사유와 로그 tail" 참고 |
| `persistentvolumeclaims` | get, list, create, delete | workspace 생성·확인, `listWorkspaces`·`removeWorkspace` |

이 Role에 없는 동사는 다음과 같다.

- `watch`: 삭제를 기다릴 때 GET 폴링을 쓰므로 필요 없다.
- `secrets`: 어느 동사도 없다. worker는 자기 Pod의 token으로 등록하므로 Secret을 만들지도 읽지도 않는다.
- `update`, 그리고 `pods` 밖의 `patch`: 만든 것을 고치지 않는다.
- `events`: 쓰지 않는다.

`pods/log` get은 같은 namespace의 모든 Pod 로그를 읽을 수 있는 권한이다. 그래서 어댑터가 로그를 읽기 전에 Pod 라벨을 직접 확인한다. `app.kubernetes.io/part-of=werft`, `app.kubernetes.io/component=worker`, 그리고 자기 installation 라벨이 모두 맞는 Pod만 읽고, api·egress-proxy Pod 로그는 읽지 않는다. `deploy/helm/render-check.ts`는 Role이 이 표와 똑같은지 검사한다.

scheduler의 격리 확인은 같은 Role로 로그 둘을 더 읽는다. chart의 격리 확인 Job(`job-name` 라벨)이 끝난 Pod의 로그와, docker namespace에 있는 docker 칸의 로그 앞부분이다. docker를 켠 설치에는 ClusterRole이 하나 더 있고 노드 get과 전용 VM RuntimeClass 하나의 get만 준다(`docker-check.ts`).

## 데운 Pod

`ensureWarm()`은 세션이 정해지기 전에 worker Pod를 띄운다. 이름의 generation은 0이다. 세션 Pod와 다른 점은 셋이다.

- 작업 폴더가 세션 PVC가 아니라 Pod와 함께 지워지는 generic ephemeral volume이다. Pod의 volume은 만든 뒤에 바꿀 수 없기 때문이다. 세션을 받은 뒤 같은 launch로 다시 만드는 Pod도 이 volume을 쓴다.
- `werft.session-id` 라벨이 없고, object store 접두 env(`WORKER_OBJECT_PREFIX`)도 없다.
- 노드 비우기를 막는 annotation이 없어서, 놀고 있는 데운 Pod가 노드를 붙잡지 않는다.

세션을 주면 scheduler가 `markWarmGiven()`으로 라벨과 annotation을 붙인다. `pods` patch는 이 한 곳에서만 부르고 `metadata.labels`와 `metadata.annotations`만 보낸다. Kubernetes RBAC은 고칠 수 있는 필드를 가르지 못하므로, scheduler가 Pod의 spec과 worker 라벨을 바꾸지 못하게 하는 것은 아래 "Pod 모양의 규칙"이다. chart는 데운 Pod가 뜨는 현재 worker namespace의 Role에만 patch를 넣고, 이전 namespace와 docker namespace의 Role에는 넣지 않는다.

## 종료 사유와 로그 tail

`inspect()`는 끝난 Pod의 종료 사유를 `terminationReason`으로 돌려준다. Pod의 `status.reason`(`Evicted`, `DeadlineExceeded` 등)이 있으면 그 값을 쓰고, 없으면 컨테이너의 `state.terminated.reason`(`OOMKilled`, `Error`, `Completed` 등)을 쓴다. 값은 바꾸지 않고 그대로 넘긴다.

phase가 `Failed`인 Pod면 worker 컨테이너 로그의 마지막 200줄을 읽고, 그중 마지막 8 KiB만 `logTail`로 넘긴다. 한 번에 읽는 양은 64 KiB로 제한한다. 서버는 이 상한을 요청한 줄의 앞에서부터 자르므로, 읽은 양이 상한을 채우면 마지막 20줄, 그다음 마지막 1줄로 다시 읽어 로그의 실제 끝을 남긴다. 마지막 한 줄이 64 KiB보다 길면 그 끝은 읽을 수 없다. 이때는 그 줄의 앞 8 KiB를 남기고, 끝을 읽지 못했다는 표시를 붙인다. 로그를 못 읽으면 tail만 빠지고 inspect는 그대로 성공한다.

scheduler는 Pod를 지우기 전에 이 값을 자기 로그 한 줄로 남긴다(`Execution resource failed; log tail kept`, 필드 `log_tail`·`termination_reason`·`exit_code`·`cause`·`heartbeat_status`·`heartbeat_code`). worker가 lease를 잃어 끝났으면(exit code 75) `cause`가 `worker.ownership.lost`이고, 그 밖에는 null이다. heartbeat가 거절되어 lease를 잃었으면 `heartbeat_status`와 `heartbeat_code`에 gateway가 답한 HTTP 상태 코드와 오류 코드(예: 404, `NOT_FOUND`)가 남는다. scheduler는 이 두 값을 worker의 `worker.ownership.lost` 로그 줄에서 정해진 모양으로만 읽는다. 그 줄이 tail에 없거나 값을 남기지 않는 worker면 null이다. DB에는 저장하지 않는다. 그래서 tail이 남는 곳은 scheduler 컨테이너의 stdout뿐이고, 보존 기간도 그 로그와 같다. kubelet의 로그 회전에 따라 지워지고, scheduler Pod가 지워질 때 같이 사라진다. 클러스터에 로그 수집기가 있으면 그쪽 보존 정책을 따른다. tail은 로그 마스킹 규칙([로그와 이벤트를 가리는 규칙](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/observability/#masking))을 줄(CR·LF 기준) 단위로 거친다. `Bearer …`·`sk-…` 같은 비밀 모양의 값은 그 값이 걸친 줄만 `[REDACTED]`가 된다. `input:`·`message:`·`token=` 같은 조각은 값이 어디서 끝나는지 알 수 없으므로, 그 줄부터 tail 끝까지(그 뒤의 stack 포함) 가린다. 가린 줄이 이어지면 `[REDACTED]` 한 줄로 합친다. 그 앞의 줄(앞선 로그 줄, 예외 이름과 메시지의 앞부분)은 남는다. 이 줄들에도 비밀 모양 값과 URL login의 마스킹은 걸린다. 그래서 scheduler 로그를 볼 수 있는 사람은 이 줄들도 볼 수 있다. 예를 들어 zod 검증 오류로 죽은 worker의 tail에는 오류 이름과 실패한 필드의 `path`까지가 남고, 첫 `"message": "Invalid input: …"` 줄부터 가려진다.

## ephemeral-storage

worker 컨테이너의 `ephemeral-storage` requests와 limits는 같은 값이고, `EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB`(기본 1024, chart `worker.ephemeralStorageMb`)로 정한다. root filesystem은 읽기 전용이고 `/tmp`·HOME은 메모리 emptyDir이라, 이 값이 막는 것은 주로 컨테이너 로그다. 넘으면 kubelet이 Pod를 evict하고, 종료 사유는 `Evicted`로 보인다. 이 값은 isolation stamp에 들어가므로, 바꾸면 실행 중인 Pod는 이전 계약으로 보고 교체한다.

## 등록

worker는 자기 Pod의 ServiceAccount token으로 등록한다. token은 Werft에 등록하는 데만 쓸 수 있다.

- Pod는 projected volume 하나로 `/var/run/secrets/werft/worker/token`을 받는다. audience는 `werft-worker`이고, Kubernetes API는 이 token을 받지 않는다. 기본 token은 마운트하지 않는다(`automountServiceAccountToken: false`).
- 어느 launch의 Pod인지는 nonce의 지문으로 말한다(annotation `werft.bootstrap-fingerprint`, env `WORKER_LAUNCH_FINGERPRINT`). nonce 자체는 Pod에도 클러스터에도 남지 않는다.
- 이전 릴리스가 만든, nonce를 Secret에서 읽는 Pod가 아직 Pending이면 `ensureExecution`이 새 모양으로 바꾼다. 이미 도는 Pod는 그대로 둔다.

## Pod 모양의 규칙

chart는 scheduler가 만들고 고치는 worker Pod의 모양을 ValidatingAdmissionPolicy로 제한한다(`deploy/helm/werft/templates/worker-pods-policy.yaml`, Kubernetes 1.30 이상). `podFor()`가 만드는 모양만 받으므로, Pod에 필드를 더하면 그 규칙도 함께 고친다.

## pidsLimit

Pod 단위로 PID 수를 제한하는 필드가 없다. 실제 상한은 노드 kubelet의 `podPidsLimit`이고, worker 노드 풀에서 이 값을 설정해야 한다.

`intent.resources.pidsLimit`은 Pod spec에는 들어가지 않지만 launch spec 지문에는 그대로 들어간다. 그래서 제한값이 바뀌면 실행 중인 Pod를 다른 spec으로 보고 교체 대상으로 판단한다.

## 인증

| 상황 | 인증 방식 |
| --- | --- |
| `KUBECONFIG`가 설정됨 (로컬 실행·테스트) | current-context의 server, CA, client cert·key 또는 token |
| 클러스터 안 (기본) | Pod의 ServiceAccount token, CA, namespace 파일. token은 회전되므로 요청마다 다시 읽는다 |

kubeconfig에 `exec` 플러그인이나 `insecure-skip-tls-verify`가 있으면 실행하지 않고 오류를 낸다.

## 설정

공유 env는 local-docker와 같다. kubernetes 모드에서만 쓰는 env는 다음과 같다.

| env | 뜻 |
| --- | --- |
| `EXECUTION_K8S_NAMESPACE` | worker namespace. 기본값은 scheduler 자신의 namespace |
| `EXECUTION_K8S_WORKER_SERVICE_ACCOUNT` | worker Pod의 ServiceAccount. 기본 token은 마운트하지 않는다 |
| `EXECUTION_K8S_STORAGE_CLASS` | workspace PVC의 StorageClass. 비우면 클러스터 기본값 |
| `EXECUTION_K8S_IMAGE_PULL_SECRETS` | 쉼표로 구분한 Secret 이름 |
| `EXECUTION_K8S_WORKER_NODE_SELECTOR` | JSON object |
| `EXECUTION_K8S_WORKER_TOLERATIONS` | JSON array |
| `EXECUTION_K8S_WORKER_RUNTIME_CLASS` | 표준 수준 worker Pod의 `runtimeClassName`(예: gVisor). 비우면 노드 기본 runtime |
| `EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS` | 가장 높은 수준 worker Pod의 `runtimeClassName`(예: Kata). 비우면 그 수준의 worker는 만들지 않음. 이때 표준 수준 runtime이 있으면 표준으로 실행하고, 표준도 없거나 설치의 최저 수준이 `highest`이면 실행을 보류함 |
| `EXECUTION_K8S_WORKER_USER_NAMESPACE` | `true`면 worker Pod에 `hostUsers: false`(user namespace). 비우거나 `false`면 필드를 쓰지 않음 |
| `EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB` | worker 컨테이너의 memory request(MiB). launch의 메모리보다 크면 그 메모리로 맞춤. 비우면 request = limit(Guaranteed) |
| `EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON` · `EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND` | 사람의 일 launch와 배경 작업 launch에 붙일 `priorityClassName`. 둘 다 두거나 둘 다 비움. 비우면 필드를 쓰지 않음 |
| `EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB` | worker 컨테이너의 ephemeral-storage requests·limits. 기본 1024 |

설정할 때 지켜야 할 제약이 둘 있다.

- `EXECUTION_INSTALLATION_ID`는 소문자 DNS label이어야 하고 32자를 넘을 수 없다. 모든 리소스 이름과 라벨 값에 들어가기 때문이다.
- `WORKER_IMAGE`는 `repository@sha256:<digest>` 형식이어야 한다. `resolveImage`는 tag를 거부하고 registry를 조회하지 않는다.

## 테스트

```sh
bun test packages/adapters/execution/kubernetes          # unit
K8S_BACKEND_TEST=1 KUBECONFIG=<kind kubeconfig> \
  bun test packages/adapters/execution/kubernetes/src/*.integration.test.ts
```

integration 테스트는 실행할 때마다 namespace를 새로 만들고, 끝나면 지운다. `K8S_BACKEND_TEST_KEEP=1`을 주면 namespace를 남긴다. 테스트 이미지는 `K8S_BACKEND_TEST_IMAGE`로 바꿀 수 있고, digest 형식이어야 한다.
