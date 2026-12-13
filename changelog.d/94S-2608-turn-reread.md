### 운영자가 할 일

- **api는 conversation runtime보다 먼저 올린다. api가 next-turn 요청의 새 칸 `takes`를 받고, 그 칸에 `reads_first`를 적은 runtime에만 다시 도는 턴에 앞 시도가 쓴 읽기 도구 이름(`reads_first`)을 싣는다**(JeongJaeSoon/werft#3351). 이 판의 runtime은 아직 그 칸을 싣지 않으므로 이 판만으로는 할 일도 바뀌는 동작도 없다. 그 칸을 싣는 다음 판 runtime이 옛 api에 물으면 `400`으로 거절된다. 그 판부터는 다시 도는 멘션 턴이 앞 시도가 읽던 것을 시작할 때 지금 시점으로 다시 읽어 받는다. 올릴 때 migration은 없다.
