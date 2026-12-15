### 운영자가 할 일

- **Kubernetes 설치에서 노드 비우기(`kubectl drain`)와 cluster autoscaler·Karpenter 축소가 worker Pod를 내보내지 않고, worker가 스스로 내려갈 때까지 기다린다**(JeongJaeSoon/werft#PR). chart가 worker용 PodDisruptionBudget을 하나 더 그리고(scheduler가 켜졌을 때), scheduler가 만드는 worker Pod에 `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`와 `karpenter.sh/do-not-disrupt: "true"`를 붙인다. 도는 턴이 노드 비우기로 끊기지 않는다. 사용자에게 보이는 동작은 같다.
  - 노드 업그레이드는 그 노드의 worker가 다 내려갈 때까지 기다린다. 쉬는 worker는 쉬는 시간이 지나면 내려간다. 관리형 노드 업그레이드가 이 기다림에 기한을 두고 기한 뒤 강제로 내보내면, 그때 도는 턴은 앞선 판처럼 끊긴다.
  - 새 worker Pod는 이미 worker가 도는 노드에 먼저 놓인다(선호 끌림). 그래서 빈 노드가 생기고 autoscaler가 그 노드를 치운다.
  - 노드 고장, spot 회수, Pod 삭제는 축출이 아니므로 앞선 판과 같다.
  - 이 표시는 격리 stamp에 들지 않으므로 올릴 때 떠 있던 worker를 다시 만들지 않는다. 표시와 끌림은 다음에 새로 만드는 worker부터 붙는다.
