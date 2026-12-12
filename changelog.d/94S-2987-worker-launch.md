### 운영자가 할 일

- **turn trace에 `werft.worker_launch` span이 생긴다**(JeongJaeSoon/werft#3235). scheduler가 worker 자리를 잡은 때부터 그 worker의 claim이 응답받은 때까지가, 그 worker가 맡은 첫 turn의 `werft.turn` 아래 막대로 보인다. 새 env와 설정은 없다. 수집기에서 span 이름으로 거르는 규칙이 있으면 이 이름을 더한다.
  - 시작은 control-host(scheduler)의 시계, 끝은 worker 호스트의 시계다. 두 시계가 어긋나면 막대 길이가 그만큼 틀리고, 끝이 시작보다 앞서면 span을 만들지 않는다.
  - 앞선 api나 앞선 worker와 섞여 돌면 이 span만 생기지 않는다. 다른 동작은 같다.
