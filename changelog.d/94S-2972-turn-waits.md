### 운영자가 할 일

- **자리가 없는 대화 turn을 실패로 끝내지 않고 줄에서 기다리게 한다**(JeongJaeSoon/werft#2907). runtime이 다른 turn으로 다 찼거나, 대화 칸이 다 찼거나, 같은 스레드에서 다른 호출이 도는 동안 들어온 turn은 차례가 오면 돈다. 전에는 30초 뒤 실패로 끝나 멘션에는 `세 번 시도했지만 답하지 못했어요`가 나가고, 사람이 부르지 않은 turn은 버려졌다. 이제 그 문구는 turn을 받을 runtime이 마지막으로 turn을 물은 뒤 15~30초 안에 다시 묻지 않을 때만 나간다.
  - 기다리는 동안 멘션 스레드는 처리 중으로 보인다. 새 화면과 새 Slack 문구는 없다.
  - 채널 글에 끼어들기로 한 turn은 글이 올라온 때부터 3분 안에 시작하지 못하면 답 없이 버린다. 버린 수는 `judgment_channel_tallies.stale_count`와 slack 역할의 `Slack mention turns pass` 로그(`stale`)에 쌓인다. 화면에는 아직 보이지 않는다.
  - migration 하나가 `judgment_channel_tallies`에 `stale_count` 칸을 더한다. 옛 image는 그 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다.
  - runtime이 turn을 쥔 채 죽으면, 기다리던 멘션의 실패 안내가 최대 150초 늦게 나간다.
  - api와 slack 역할을 모두 올린 뒤에야 온전하다. 옛 api가 섞인 동안 그 api가 내준 turn은 오래 기다렸으면 모델 호출이 거절될 수 있고, 옛 slack 역할은 180초 넘게 기다린 turn을 실패로 끝낸다.
