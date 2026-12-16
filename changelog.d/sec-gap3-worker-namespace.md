### 보안

- **Kubernetes 새 설치는 worker를 release namespace가 아닌 `<release namespace>-workers` namespace에서 돌린다.** scheduler가 Secret을 만들고 읽고 지우는 Role이 그 namespace에만 생겨, scheduler 권한으로 release namespace의 DB·OIDC·credential Secret에 닿지 않는다. worker NetworkPolicy가 허용하는 길(`egress-proxy`·`api`)은 worker namespace의 Pod에만 열린다.
  - 이 설정 전에 설치한 release는 업그레이드해도 worker를 release namespace에 둔다. 동작은 바뀌지 않는다. 다만 이 업그레이드에서 scheduler Deployment에 `EXECUTION_K8S_NAMESPACE`가 더해져 scheduler Pod가 한 번 다시 뜬다.
  - chart가 만드는 worker namespace에는 release namespace의 Pod Security Admission 라벨(`pod-security.kubernetes.io/*`)을 설치·업그레이드 때 읽어 옮겨 단다. worker는 release namespace에서 받던 수준을 그대로 받는다. `worker.namespace.podSecurity`로 정한 값은 옮긴 같은 이름의 값보다 먼저다.

### 운영자가 할 일

- **worker를 따로 둔 namespace로 옮기려면 `worker.namespace.name`을 정하고 업그레이드한다.** 도는 세션은 옛 namespace에서 끝나고, 새 세션의 worker부터 새 namespace에 뜬다. 옛 namespace에 worker Pod·workspace PVC가 남지 않으면 한 번 더 업그레이드해 옛 namespace의 권한을 지운다. 옛 namespace가 비기 전에 이름을 다시 바꾸면 업그레이드가 멈춘다. 되돌리려면 옛 이름을 다시 정하고 같은 순서를 따른다.
  - `images.pullSecrets`를 쓰면 같은 이름의 Secret을 worker namespace에 먼저 만든다. chart는 Secret을 복사하지 않으며, 클러스터에 닿는 설치에서는 없을 때 만드는 명령을 보이고 멈춘다.
  - 이미 만든 namespace를 쓰려면 `worker.namespace.create: false`로 둔다. chart가 만든 namespace는 `helm uninstall` 뒤에도 남는다.
  - `helm template`으로 그리는 GitOps 설치는 클러스터를 읽지 못해 새 설치도 release namespace를 쓴다. 나누려면 `worker.namespace.name`을 정하되, 도는 세션을 모두 끝낸 뒤 옮긴다.
  - `helm template`·GitOps 설치와 `worker.namespace.create: false`로 미리 만든 namespace에는 PSA 라벨을 옮기지 못한다. worker namespace에 release namespace와 같은 `pod-security.kubernetes.io/*` 라벨을 직접 달거나 `worker.namespace.podSecurity`를 정한다. NOTES와 render된 Namespace 주석이 이를 알린다.
- **worker namespace를 따로 둔 첫 설치의 격리 판정(`<fullname>-isolation-check`)은 `unproven`이다. 같은 `VERSION`으로 `helm upgrade`를 한 번 더 돌려 판정을 읽는다.** 이 hook은 worker namespace에서 그곳 NetworkPolicy를 받고 돌며, chart가 render 때 읽은 Service의 ClusterIP로 시험한다. 첫 설치에서는 render 때 Service가 아직 없어 어디에도 연결하지 않고, 로그와 NOTES에 이 문장을 남긴다: "worker namespace를 따로 둔 첫 설치라 아직 판정하지 못했다. 같은 VERSION으로 helm upgrade를 한 번 더 돌리면 판정한다."(en `Not judged yet: this is the first install with a worker namespace of its own. Run helm upgrade once more with the same VERSION to judge.`, ja「worker namespace を分けた初回の設置のため、まだ判定できていません。同じ VERSION で helm upgrade をもう一度実行すると判定します。」) 판정은 `kubectl -n <worker namespace> logs job/<fullname>-isolation-check`로 읽는다.
  - `helm template`·GitOps·dry run처럼 render가 클러스터를 읽지 못하는 설치에서 worker namespace를 따로 두면 판정은 늘 이 `unproven`이다.
  - release namespace에서 옮긴 설치에는 옮기기 전의 isolation-check Job이 release namespace에 남는다. 그 Pod는 worker로 세지 않아 옮김을 막지 않으며, 지워도 된다.
