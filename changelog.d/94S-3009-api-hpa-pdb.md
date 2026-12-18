### 운영자가 할 일

- **기본 값으로 설치해도 그려지는 manifest가 바뀌는 곳은 네 줄이다**(JeongJaeSoon/werft#3484). 모두 api의 종료 대기에서 나온다.
  - api Deployment의 `terminationGracePeriodSeconds`: `45` → `50` (`api.terminationGracePeriodSeconds`)
  - api 컨테이너의 `lifecycle.preStop`: 없던 `sleep 5`가 더해진다.
  - `cut-turn-retry-since` hook의 `--grace-seconds`: `45` → `50`. 가장 긴 유예를 따라가므로 rollout 뒤 최대 50초를 기다린다.
  - 같은 hook Job의 `activeDeadlineSeconds`: `285` → `290`. 기다림 `180`초에 위 유예와 `60`초를 더한 값이다. 마이그레이션(migrate) Job은 그대로다.
  - 까닭: rolling update마다 Pod가 Service의 endpoint에서 빠지기 전에 api가 종료 신호를 먼저 받아 listener를 닫는 틈이 있다. 그 사이에 도착한 연결이 닫힌 listener에 부딪혀 실패한다. `preStop`의 5초 쉬기가 그 틈을 덮고, 유예는 쉬는 시간까지 세므로 5초를 더했다. 올릴 때 api Deployment가 새 Pod로 한 번 다시 뜨고, 사용자에게 보이는 동작은 같다. `api.terminationGracePeriodSeconds`를 따로 정했다면 `50` 아래로 내리지 않는다. 나머지 두 값은 이 값에서 계산되므로 따로 적지 않는다.
- **chart가 api의 HorizontalPodAutoscaler(HPA), api와 egress proxy의 PodDisruptionBudget(PDB), 두 Deployment의 zone·노드 흩어 놓기를 만들 수 있다. 모두 기본은 끔이다**(JeongJaeSoon/werft#3484). 끄면 그려지는 manifest는 위의 `preStop`과 유예 말고는 앞선 판과 같다. `values-aws.example.yaml`은 모두 켠다.
  - `api.autoscaling.enabled=true`: 클러스터에 metrics API(metrics-server)가 있어야 한다. 켜면 Deployment가 `replicas`를 적지 않고 `api.replicas`는 읽지 않으므로, 켜는 업그레이드에서 api가 잠깐 1개로 줄었다가 `minReplicas`로 돌아올 수 있다. 한가한 때에 켠다. api Pod 하나가 DB 연결을 15개까지 열므로 `maxReplicas` × 15를 DB의 `max_connections`와 견준다(기본 `maxReplicas: 4`는 `2`개일 때보다 30개 더). 목표 CPU 70%는 잰 값이 아니니 운영 중 보고 맞춘다. 끄면 `api.replicas`가 다시 수를 정한다.
  - `api.podDisruptionBudget.enabled`, `egressProxy.podDisruptionBudget.enabled`: 노드 비우기(`kubectl drain`)와 cluster autoscaler의 노드 줄이기가 한 번에 내보내는 Pod를 `maxUnavailable`개(기본 1)로 묶는다. rollout과 HPA의 줄이기는 묶지 않는다. egress proxy Pod는 내려갈 때 지나가던 worker 연결을 기다리지 않고 끊는다.
  - `api.topologySpread.enabled`, `egressProxy.topologySpread.enabled`: zone과 노드에 고르게 놓도록 선호만 준다. 흩을 수 없어도 Pod는 뜬다.
