### 운영자가 할 일

- **버전을 올린 뒤에도 배경 빌드가 돌던 worker는 최대 약 32분 옛 이미지로 남는다.** 전에는 scheduler가 turn이 없는 worker를 곧바로 내렸고, worker는 배경 작업(`nohup`이나 `&`로 띄운 빌드, 개발 서버)을 그 자리에서 멈춘 뒤 저장을 한 번만 시도했다. 저장이 종료 유예 안에 끝나지 않으면 세션이 `recovery_required`로 섰다. 이제 마지막 turn이 checkpoint에 담기지 않은 worker는 스스로 저장하고 내려갈 때까지 기다렸다가 바꾼다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다(JeongJaeSoon/werft#3654).
  - 기다리는 것은 급하지 않은 교체뿐이다: 새 worker 이미지로 옮기기, 격리 설정 변경(`isolation_settings`), turn 시간·재시도 변경(`worker_limits`). 격리 계약 버전 상승, egress proxy 주소·credential 포트 변경, 철회된 이미지(`retracted_image`)는 전처럼 곧바로 바꾼다.
  - 기다리는 동안 그 세션에 온 turn은 그 worker가 옛 이미지로 돌리고, turn이 끝나면 바뀐다. 마지막 turn이 checkpoint에 담긴 worker는 전처럼 곧바로 바뀐다.
  - 마지막 turn이 끝난 때부터 쉬는 worker 대기 시간(`worker_idle_sec`) + 30분 + 5분이 지나도 남아 있는 worker(저장이 계속 실패하는 worker)는 그때 전처럼 바꾼다. 이 시간은 scheduler가 지금 읽은 `worker_idle_sec`로 세므로, worker를 띄운 뒤 값을 바꿨다면 그만큼 어긋난다.
  - 올릴 때 turn이 돌고 있던 worker는 전과 같다. 그 turn이 끝나면 바뀌고, turn이 남긴 배경 작업은 그때 멈춘다.
  - 기다리는 worker 수는 scheduler pass 요약 로그의 `replacement_waiting_count`에, worker마다 로그 `Claimed execution left to checkpoint before its replacement`에 남는다.
