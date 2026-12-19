### 운영자가 할 일

- **api가 egress proxy의 사용량 보고(`/usage`)와 ledger open(`/exchanges`)에서 과금 주체를 grant의 참조 하나(`billing_ref`)로 받는 모양도 받는다. 이 판에서는 받기만 하고 동작은 바뀌지 않는다**(JeongJaeSoon/werft#3681). grant는 앞 판처럼 id 필드로만 주고, 보고와 ledger open은 id 필드 모양도 그대로 받는다. 그래서 이 판은 proxy와 api 가운데 어느 쪽을 먼저 올리거나 되돌려도 사용량 보고를 잃지 않고, 올리는 동안 옛 판 api pod와 섞여도 같다.
  - 참조 모양 grant를 주는 켜는 판은 다음 판에서 따로 나온다. 켜는 판은 api 모든 pod가 이 판 이상이 된 뒤에 올린다.
