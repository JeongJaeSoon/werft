### 운영자가 할 일

- **routine(정해진 시간 실행)의 회차가 돌지 못한 까닭 여섯 가지를 이 판부터 읽는다**(JeongJaeSoon/werft#3393). 이 판은 그 값을 적지 않는다. 회차를 실제로 여는 것은 뒤의 판이다. migration이 `routine_runs`의 까닭 CHECK를 넓히고, 올릴 때 따로 할 일은 없다. 앞선 판으로 되돌려도 된다. 넓힌 CHECK는 그대로 남고, 새 값이 적힌 행은 아직 없다.
  - routine 회차가 실리는 판으로 올릴 때는 이 판을 거친다. v0.6.12 이하에서 바로 올리면 앞선 slack 역할이 routine의 Slack 글 행에서 그 pass의 Slack 보내기 단계를 통째로 멈추고, 앞선 pod가 내려갈 때까지 되풀이한다. 그동안 그 pod가 잡은 Slack 글이 밀린다.