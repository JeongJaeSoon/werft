### 운영자가 할 일

- **admin이 가격표에 없는 모델에 직접 단가를 넣는다**(JeongJaeSoon/werft#3433, `POST /v1/installation/settings/connections/{id}/model-billing`의 `rates`, 설정 문서의 `connections.<id>.model_rates`). 단가는 백만 토큰당 USD를 문자열로 쓴다(`0`부터 `10000`까지, 소수 6자리까지). `input`·`output`은 꼭 넣고, 캐시 칸(`cache_read`·`cache_write`·`cache_write_long`)은 비우면 `input`에서 채운다. 단가는 `per_token`과 함께만 받고, Claude·OpenAI 가격표가 아는 모델에는 받지 않는다. migration은 없다(`provider_connections.billing_overrides`의 모델 항목에 더한다).
  - 이 판은 단가를 저장하고 목록(`model_billing[].rates`)과 내보내기에 보이기만 한다. 호출 정산에는 아직 쓰지 않는다.
  - api를 web보다 먼저 올린다. 요청 body에 새 칸이 생겨, 새 web이 옛 api에 보내면 400이 된다.
  - api·worker를 모두 새 판으로 올린 뒤 단가를 넣는다. 옛 판은 이 칸을 읽지 않는다.
