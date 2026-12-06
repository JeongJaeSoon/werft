### 운영자가 할 일

- **worker를 띄울 자리가 없어도 입력을 실패시키지 않고 자리가 날 때까지 기다린다**(JeongJaeSoon/werft#2902). 지금까지는 Kubernetes node에 자리가 없거나 Docker daemon의 worker 망(`EXECUTION_NETWORK_LIMIT`)이 다 찬 채 15분이 지나면, 기다리던 입력이 `NO_CAPACITY`로 실패하고 resume 중이던 세션은 `paused`로 돌아갔다. 이제는 기다리는 launch가 실행 자리를 쥔 채 순서를 지키고, 자리가 나면 그대로 돈다. 사용자에게는 지금처럼 "작업 자리를 기다리는 중"이 보인다.
  - Kubernetes에서 15분이 지나도 worker Pod를 둘 node가 없으면, scheduler는 그 Pod를 내리고 실행 자리만 줄에 돌려준다. 그 세션은 이미 기다리던 세션들 뒤에 다시 서서 차례가 오면 새 Pod로 다시 해 본다. 입력은 실패하지 않고, resume 중이던 세션은 `resuming`으로 남는다. 세션 PVC와 checkpoint는 지우지 않는다. 그 Pod만 놓일 곳이 없을 때(세션 PVC가 자리 없는 zone이나 사라진 node에 묶임) 다른 세션이 막히지 않게 하려는 것이다. 이때 warn 로그 `Execution waited long for a node with room; its slot goes back to the line`이 남는다.
  - 자리를 돌려준 세션은 그 뒤 15분 동안 다음 Pod를 위해 다른 세션의 idle worker를 내리지 않고, 실행 자리가 모두 찼을 때 idle worker를 내려 자리를 받지도 않고, 다른 세션이 turn을 끝낼 때 그 자리를 넘겨받지도 않는다. 아무도 쥐지 않은 빈 실행 자리가 있으면 그대로 다시 해 본다. 그래서 어디에도 node 자리가 없으면 기다리는 세션마다 15분에 Pod 하나를 만들었다 지운다. 실행 자리가 많으면 Pod 생성도 그만큼 는다.
  - 15분이 지나면 그 세션은 다른 세션과 똑같이 줄에서 기다린다. 그래서 그 Pod만 놓일 곳이 계속 없으면 30분마다 다시 해 보고, 실행 자리가 모두 차 있으면 그때 쉬는 worker 하나가 내려가 그 worker 세션의 다음 입력이 최대 15분 기다린다. 반대로 돌려준 뒤 15분 동안은 쉬지 않는 worker가 실행 자리를 모두 쥐면 node가 생겨도 그 세션은 기다린다.
  - 지표 `werft_session_no_capacity_failures_total`과 error 로그 `Execution found no capacity in time; queued input failed with NO_CAPACITY`가 없어졌다. 그 지표에 경보를 걸었다면 `max_over_time(werft_sessions_waiting_for_capacity[5m]) > 0`이 15분 이어질 때(`for: 15m`) 알리는 규칙으로 바꾼다. 자리를 돌려줄 때 gauge가 잠깐 0이 되므로 짧은 창의 최댓값을 본다. node가 영영 오지 않는 설정 오류는 이 규칙으로 알 수 있다.
  - 오류 코드 `NO_CAPACITY`와 turn 끝 이유 `no_capacity`는 지난 기록을 읽는 데 남겨 둔다. 새로 생기지는 않는다.
  - 이 판에서 앞 판으로 되돌리면, 옛 scheduler가 15분 넘게 기다린 launch를 다음 pass에 한꺼번에 포기한다. 그 대기 입력은 `NO_CAPACITY`로 실패하고, resume 중이던 세션은 `paused`로 돌아간다.
