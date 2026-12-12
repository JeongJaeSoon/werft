### 운영자가 할 일

- **turn trace에 `werft.worker_launch` span이 생긴다**(JeongJaeSoon/werft#3235). DB가 본 자리 잡기부터 claim까지가, 그 worker가 맡은 첫 turn의 `werft.turn` 아래 막대로 보인다. 새 env와 설정은 없다. 수집기에서 span 이름으로 거르는 규칙이 있으면 이 이름을 더한다.
  - 양 끝 모두 DB 시계로 찍으므로 control-host와 worker 호스트의 시계가 어긋나도 막대 길이는 틀리지 않는다. claim 응답이 worker에 돌아가는 왕복은 막대에 들어가지 않는다.
  - claim 시각을 DB에서 받지 못한 attempt(응답을 잃고 다시 보낸 claim 포함)는 막대를 만들지 않는다.
  - worker 자리를 잡은 행의 시각(`worker_launches.created_at`)도 이제 DB 시계로 찍힌다. 세션 상세의 turn 시간 나눔이 같은 시계끼리 비교하게 된다.
  - 앞선 api나 앞선 worker와 섞여 돌면 이 span만 생기지 않는다. 다른 동작은 같다.
