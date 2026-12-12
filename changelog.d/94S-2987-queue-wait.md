### 운영자가 할 일

- **turn trace에 `werft.queue_wait` span이 생긴다**(JeongJaeSoon/werft#3229). 입력이 줄에 들어간 때부터 worker에 처음 건네진 때까지의 기다림이 `werft.turn` 아래 막대로 보인다. 두 시각 모두 DB 시계다. 새 env와 설정은 없다. 수집기에서 span 이름으로 거르는 규칙이 있으면 이 이름을 더한다.
  - 같은 turn이 다른 worker에 다시 건네지면 그 worker는 이 span을 만들지 않는다. 처음 건네진 때의 막대가 같은 trace에 이미 있다.
  - 앞선 api나 앞선 worker와 섞여 돌면 이 span만 생기지 않는다. 다른 동작은 같다.
