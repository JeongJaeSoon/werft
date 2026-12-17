### 운영자가 할 일

- **Slack 채널에 올라온 정해진 시간 실행 초안 카드의 [시작]을 누르면, 누른 사람의 routine으로 켜지고 카드는 켠 사람을 적은 꼴로 바뀐다.** 누른 사람은 그 채널에서 에이전트에게 일을 맡길 때와 같은 판정을 받는다. 권한이 없으면 누른 사람에게만 그렇게 알리고 아무것도 켜지지 않는다. 두 번 눌러도 routine은 하나다. 제안은 작업 제안과 같이 설치 설정 `task_proposal_open_sec`만큼 열려 있다. 그 시간이 지난 [시작]은 아무것도 켜지 않으며, reconciler가 작업 제안을 닫는 같은 pass에서 닫고 카드에서 [시작]을 지운다. migration `0547_routine_proposal_card_settle`(병합 때 번호를 옮긴다)은 `slack_outbox_settle_idx`를 `routine_proposal` kind까지 넓혀 `CONCURRENTLY`로 다시 만든다. 행은 쓰지 않는다.
  - 다시 만들기가 중간에 끊기면 그 index가 INVALID로 남을 수 있다. migrate를 다시 돌리면 지우고 새로 만든다.
