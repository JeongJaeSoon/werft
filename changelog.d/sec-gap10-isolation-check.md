### 운영자가 할 일

- **Kubernetes에서 설치·업그레이드 뒤 worker 격리를 확인하는 hook Job이 한 번 돈다.** scheduler가 켜진 설치에서 `post-install`·`post-upgrade` hook `<fullname>-isolation-check`가 worker 라벨을 단 Pod로 api(3000·3100·3200)와 클러스터 DNS에 닿는지 시험한다. 로그 마지막 줄이 판정이다: `isolated`, `reachable`(CNI가 NetworkPolicy를 집행하지 않거나 `networkPolicy.enabled`가 false), `unproven`(egress proxy에도 닿지 못해 판정할 수 없음). 판정이 무엇이든 설치·업그레이드는 막지 않으므로, 올린 뒤 `kubectl -n <namespace> logs job/<fullname>-isolation-check`로 판정을 읽는다. `isolationCheck.enabled: false`로 끈다.
  - Job은 `images.controlHost`와 `upgrade.resources`로 돌고 ServiceAccount 토큰을 싣지 않는다. 끝난 Pod는 다음 설치·업그레이드까지 남아 `app.kubernetes.io/component=worker`로 고른 Pod 목록에 `Completed`로 보인다. 세션 id 라벨이 없어 scheduler는 이 Pod를 세지 않는다.
