### 운영자가 할 일

- **metrics 역할의 `/metrics`가 끝난 턴 지표를 턴 수와 상관없이 짧게 낸다. 올릴 때 한 번, migration이 턴 쓰기를 잠시 막는다.** 지금까지는 scrape마다 `turns` 표 전체를 읽어 끝난 턴의 수·시간·길이 histogram(`werft_turns_total`, `werft_turn_duration_seconds` 등)을 셌다. 턴이 150만 개쯤이면 이 쿼리 하나가 몇 초 걸려 scrape가 metrics pool의 10초 선에 닿았다. 이제 `turns`의 trigger가 턴을 쓰는 transaction에서 새 표 `turn_settled_totals`를 함께 올리고, scrape는 이 작은 표만 읽는다. 지표 이름·라벨·값은 그대로다. 새 env와 chart 값은 없다.
  - migration `0609_turn_settled_totals`가 표와 trigger를 만들고, 턴 저장 용량 과금 함수도 같은 잠금을 먼저 잡도록 다시 정의하며, 이미 있는 턴을 한 번 세어 채운다. 세는 동안 `turns` 쓰기를 막는다(읽기는 된다). 막는 시간은 턴 수에 비례한다. 잠금을 30초 안에 못 잡으면 migration이 실패하고, 다시 돌리면 된다. 턴이 아주 많은 설치는 사람이 적은 시간에 올린다.
  - 옛 판은 migration을 마친 DB에서 그대로 돈다. 옛 판이 쓰는 턴도 trigger가 센다.
