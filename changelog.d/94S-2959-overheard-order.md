### 운영자가 할 일

- **채널 글 판단은 덜 판단받은 채널·새 글 먼저 하고, 3분 넘게 기다린 묶음은 버린다**(JeongJaeSoon/werft#PR).
  - 판단을 기다리는 사이 묶음의 가장 새 글이 3분을 넘기면 판단 없이 버린다. 전에는 글마다 10분까지 기다렸다. 버린 글 수는 `judgment_channel_tallies.crowded_count`에 쌓인다. 화면에는 아직 보이지 않는다.
  - API가 몇 분 멈췄다 살아나도 3분 넘은 묶음은 몰려서 버린 것으로 센다.
  - 에이전트가 참여한 스레드에 멘션 없이 단 답글은 판단을 2분까지 기다린다(전에는 10분).
  - migration 하나가 `judgment_channel_tallies`에 `crowded_count` 칸을 더한다. 옛 image는 그 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다.
