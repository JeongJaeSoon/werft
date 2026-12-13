### 운영자가 할 일

- **api가 대화 runtime의 새 route `POST /internal/conversation-runtime/heartbeat`를 받고, lease가 끝난 턴의 진행 중인 모델 호출을 lease와 함께 닫는다**(JeongJaeSoon/werft#3343). api는 conversation runtime보다 먼저 올린다. 올릴 때 `conversation_turn_queue`에 null을 받는 열 하나(`lease_ends_by`)를 더하는 migration이 돈다. 이 판의 runtime은 아직 beat를 보내지 않으므로 lease는 150초 그대로이고, 이 판만으로 바뀌는 동작은 하나다: runtime이 모델 호출 도중 죽어 lease가 끝난 멘션은 실패 안내로 끝나지 않고 10초 뒤 다시 돈다. 그 호출의 예산은 끝을 모르는 것으로 쥔 채 남아, 모델의 늦은 보고나 reconciler가 정산한다.
  - beat를 보내는 runtime은 다음 판에 실린다. 그 판부터 runtime이 쥔 턴의 lease는 마지막 beat 뒤 30초에 끝나므로, api만 옛 판으로 내리지 않는다(옛 api는 beat를 받지 못한다).
