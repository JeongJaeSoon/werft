### 운영자가 할 일

- **admin이 가격표에 없는 모델에 직접 단가를 넣는다**(JeongJaeSoon/werft#3433, `POST /v1/installation/settings/connections/{id}/model-billing`의 `rates`, 설정 문서의 `connections.<id>.model_rates`). 단가는 백만 토큰당 USD를 문자열로 쓴다(`0`부터 `10000`까지, 소수 6자리까지). `input`·`output`은 꼭 넣고, 캐시 칸은 비우면 `input`에서 채운다: `cache_read`는 `input`과 같게, `cache_write`는 `input`의 1.25배, `cache_write_long`은 2.5배다. 넣은 값도 `cache_write`는 `input`보다, `cache_write_long`은 `cache_write`·`cache_read`보다 낮게 세지 않는다. 단가는 `per_token`과 함께만 받고, Claude·OpenAI 가격표가 아는 모델에는 받지 않는다. 단가는 `provider_connections.billing_overrides`의 모델 항목에 들어간다.
  - 호출은 다음 열기부터 이 단가로 예약하고 정산한다(JeongJaeSoon/werft#3436). 요청한 모델에 운영자 단가가 있으면, 응답 이름이 단가 미상이어도 그 단가로 센다. 응답 이름에 가격표 단가가 있으면 둘 중 비싼 쪽으로 센다. 공개 주소 연결에서 요청·응답 이름 어디에도 표 단가나 운영자 단가가 없으면 그대로 단가 미상이라 거절한다. 요청 모델이 값 없음이고 응답 이름만 값이 있어도(표 단가든 운영자 단가든) 공개 끝점은 단가 미상(`unknown`)이다. 사설망에서 둘 다 없으면 그대로 0원이다.
  - 운영자 단가로 센 호출은 ledger에 `priced_by=admin`, `price_version=admin@<단가를 넣은 시각>`으로 적힌다. 가격표가 더 비싸 이긴 호출은 지금처럼 표의 `price_version`이다. migration 0524가 `provider_usage`와 `conversation_calls`의 `priced_by` 검사에 `admin`을 더한다(검사를 넓히기만 하고 row를 고치지 않는다).
  - api를 web보다 먼저 올린다. 요청 body에 새 칸이 생겨, 새 web이 옛 api에 보내면 400이 된다.
  - api·worker를 모두 새 판으로 올린 뒤 단가를 넣는다. 옛 판은 이 칸을 읽지 않는다.
  - 웹 콘솔 **설정 > 연결·도구 > 모델 프로바이더**의 ⋯ 메뉴 **모델별 비용**에서도 단가를 보고 넣는다(JeongJaeSoon/werft#3444). 단가 칸은 단가 표에 없는 모델, LiteLLM 단가 snapshot이 값을 주는 모델, 이미 단가가 있는 모델에만 있다. 관리자가 0원으로 바꾼 모델에는 없다. 단가를 지우는 단추는 없다. 단가를 넣은 모델을 다시 막으려면 연결의 모델 목록에서 뺀다. 그 모델로 돌고 있는 turn은 끝까지 가고, 그 뒤로 새 turn과 대화 호출은 나가지 않는다.
