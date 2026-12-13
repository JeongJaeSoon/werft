### 운영자가 할 일

- **`werft.turn` 막대가 입력이 줄에 들어간 순간부터 그려진다**(JeongJaeSoon/werft#3323). 그래서 "turn 걸린 시간"(`werft.turn` span 길이) 값이 줄에서 기다린 만큼 커진다. turn 길이로 저장해 둔 검색·대시보드·경보가 있으면 기준을 다시 본다. 새 env와 설정은 없다.
  - 기다린 시간은 `werft.turn.queue_wait_ms`(밀리초) 속성에 실린다. 일한 시간만 보려면 turn 길이에서 이 값을 뺀다.
  - 막대 시작은 DB 시계, 끝은 worker 호스트 시계다. 두 시계가 어긋나면 막대 길이가 그만큼 틀린다. `werft.turn.queue_wait_ms`는 두 끝이 모두 DB 시계라 어긋나지 않는다.
  - 다른 worker에 다시 건네진 turn과 앞선 api와 섞여 도는 동안의 turn은 보낸 시각을 몰라 지금처럼 worker가 시작한 때부터 그려지고, 이 속성이 없다.
