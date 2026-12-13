### 운영자가 할 일

- **api는 conversation runtime보다 먼저 올린다. api가 next-turn 요청의 새 칸 `first_poll`을 받는다**(JeongJaeSoon/werft#3320). 이 판의 runtime은 아직 그 칸을 싣지 않으므로 이 판만으로는 할 일도 바뀌는 동작도 없다. 그 칸을 싣는 다음 판 runtime이 옛 api에 물으면 `400`으로 거절된다. 그 판부터는 runtime이 죽었다 다시 뜰 때 죽은 runtime이 쥔 턴이 lease 끝(150초)을 기다리지 않고 곧 끝나, 부른 멘션이 10초 뒤 다시 돈다. 올릴 때 migration은 없다.
