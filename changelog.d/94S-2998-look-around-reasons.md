### 운영자가 할 일

- **둘러보기 routine 회차의 새 까닭 세 가지(`unchanged`·`source_unreadable`·`awaited_input`)를 이 판부터 읽는다**(JeongJaeSoon/werft#3885). 이 판은 그 값을 적지 않고, 둘러보기 회차를 실제로 여는 것은 뒤의 판이다. migration이 `routine_runs`에 `marks` 칸(빈 값 허용, 기본값 없음)을 더하고 까닭 CHECK를 넓힌다(NOT VALID로 더한 뒤 VALIDATE). 올릴 때 따로 할 일은 없고 앞선 판으로 되돌려도 된다. 넓힌 CHECK와 빈 칸은 그대로 남고, 새 값이 적힌 행은 아직 없다.
  - 둘러보기 회차가 실리는 판으로 올릴 때는 이 판을 거친다. 바로 올리면 앞선 API pod가 새 까닭이 적힌 회차를 응답 검증에서 거절해, 그 routine의 상세 화면이 500으로 열리지 않는다.
