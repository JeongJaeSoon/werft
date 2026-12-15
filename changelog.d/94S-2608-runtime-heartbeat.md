### 운영자가 할 일

- **이 판의 conversation runtime은 쥔 턴의 lease를 2초마다 api에 알린다(`POST /internal/conversation-runtime/heartbeat`). api는 `v0.6.13` 이상이어야 하고, runtime을 올린 뒤 api만 그 아래 판으로 내리지 않는다**(JeongJaeSoon/werft#3411). 옛 api는 beat를 받지 못해 돌던 턴이 30초 안에 한 번 끊기고 다시 돈다. 이 판부터 runtime이 죽고 다시 뜨지 못하면 그 턴의 lease는 약 30초에 끝나, 정한 답은 약 30초에, "다시 해 볼게요" 안내와 다음 시도는 약 40초에 나간다(전에는 약 2분 30초와 2분 40초). api나 DB가 25초 넘게 닿지 않으면 그동안 돌던 턴이 한 번 끊기고 10초 뒤 다시 돈다. 올릴 때 migration은 없다. api를 먼저 올린다. 이 판의 runtime은 beat 응답에 모르는 칸이 더해져도 `lost`만 읽고 돌던 턴을 끊지 않는다.
