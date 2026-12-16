### 운영자가 할 일

- **Kubernetes 설치에서 cluster autoscaler·Karpenter 축소가 worker가 있는 노드를 건드리지 않고, 선택하면 노드 비우기(`kubectl drain`)도 worker Pod를 내보내지 않는다**(JeongJaeSoon/werft#3481). scheduler가 만드는 worker Pod에 `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`와 `karpenter.sh/do-not-disrupt: "true"`가 붙는다. 노드 비우기까지 막으려면 `scheduler.workerDisruptionBudget.enabled=true`로 올린다(기본 `false`). 그러면 chart가 worker용 PodDisruptionBudget을 하나 더 그린다. 사용자에게 보이는 동작은 같다.
  - worker Pod에는 컨트롤러가 없어서 값과 상관없이 `kubectl drain`은 `--force`가 있어야 worker Pod 앞에서 멈추지 않는다. 기본(`false`)에서는 `--force`를 붙이면 drain이 앞선 판처럼 worker Pod를 내보내고 도는 턴은 끊긴다. 값을 올리면 `--force`로도 축출이 0이라 PDB가 막고, drain은 그 노드의 worker가 스스로 내려갈 때까지 선다. 노드를 막고(cordon), worker가 내려가기를 기다리고, 남은 Pod를 지운 뒤 drain하는 손 순서는 Kubernetes 업그레이드 문서의 "노드를 비울 때 도는 turn 지키기"에 있다.
  - PDB의 `disruptionsAllowed`가 늘 0이라, 켜 두는 동안 일부 클러스터 경보(PDB가 축출을 막는다는 경보)가 계속 울릴 수 있다.
  - 새 worker Pod는 이미 worker가 도는 노드에 먼저 놓인다(선호 끌림). 그래서 빈 노드가 생기고 autoscaler가 그 노드를 치운다.
  - 노드 고장, spot 회수, Pod 삭제는 축출이 아니므로 값과 상관없이 앞선 판과 같다.
  - 이 표시는 격리 stamp에 들지 않으므로 올릴 때 떠 있던 worker를 다시 만들지 않는다. 표시와 끌림은 다음에 새로 만드는 worker부터 붙는다.
