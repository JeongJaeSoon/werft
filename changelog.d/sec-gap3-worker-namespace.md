### 보안

- **Kubernetes 새 설치는 worker를 release namespace가 아닌 `<release namespace>-workers` namespace에서 돌린다.** scheduler가 Secret을 만들고 읽고 지우는 Role이 그 namespace에만 생겨, scheduler 권한으로 release namespace의 DB·OIDC·credential Secret에 닿지 않는다. worker NetworkPolicy가 허용하는 길(`egress-proxy`·`api`)은 worker namespace의 Pod에만 열린다.
  - 이 설정 전에 설치한 release는 업그레이드해도 worker를 release namespace에 둔다. 동작은 바뀌지 않는다.

### 운영자가 할 일

- **worker를 따로 둔 namespace로 옮기려면 `worker.namespace.name`을 정하고 업그레이드한다.** 도는 세션은 옛 namespace에서 끝나고, 새 세션의 worker부터 새 namespace에 뜬다. 옛 namespace에 worker Pod·workspace PVC가 남지 않으면 한 번 더 업그레이드해 옛 namespace의 권한을 지운다. 옛 namespace가 비기 전에 이름을 다시 바꾸면 업그레이드가 멈춘다. 되돌리려면 옛 이름을 다시 정하고 같은 순서를 따른다.
  - `images.pullSecrets`를 쓰면 같은 이름의 Secret을 worker namespace에 먼저 만든다. chart는 Secret을 복사하지 않으며, 클러스터에 닿는 설치에서는 없을 때 만드는 명령을 보이고 멈춘다.
  - 이미 만든 namespace를 쓰려면 `worker.namespace.create: false`로 둔다. chart가 만든 namespace는 `helm uninstall` 뒤에도 남는다.
  - `helm template`으로 그리는 GitOps 설치는 클러스터를 읽지 못해 새 설치도 release namespace를 쓴다. 나누려면 `worker.namespace.name`을 정하되, 도는 세션을 모두 끝낸 뒤 옮긴다.
