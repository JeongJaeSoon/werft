### 운영자가 할 일

- **migration `0521_routine_queue_values`가 대화 턴의 두 CHECK(`conversation_turns.origin`, `conversation_turn_queue.priority_class`)를 넓힌다**(JeongJaeSoon/werft#3415). 이 판은 새 값의 행을 쓰지 않고 읽기만 한다. 다음 판이 routine 회차를 대화 칸 큐에 쓰므로, 그 판으로 갈 때는 이 판을 거쳐 올린다. 되돌려도 된다.
  - CHECK는 `NOT VALID`로 걸고 따로 `VALIDATE`한다. 표를 오래 잠그지 않는다.
  - `class` 라벨이 있는 metrics(`werft_conversation_turns_waiting` 등)에 `class="scheduled"` 줄이 더해진다. 등급으로 묶은 대시보드·monitor가 등급 수를 셋으로 가정하면 고친다.
