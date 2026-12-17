### 운영자가 할 일

- **자리가 모두 찼을 때 사람이 기다리면, 배경 작업을 남긴 채 쉬는 worker가 그 작업을 멈추고 저장한 뒤 자리를 넘긴다. 올릴 때 api(control-host)와 scheduler를 같은 판으로 올린다.** 넘김은 scheduler가 요청을 적고 api가 worker의 다음 poll에 알리는 일이라, 한쪽만 새 판이면 넘김이 일어나지 않을 뿐 다른 동작은 그대로다. 옛 worker 이미지는 알림을 읽지 않아 전처럼 제 대기 시간을 다 채운다. 되돌릴 때는 옛 판으로 내리면 되고, 새 칸과 index는 남아도 옛 판이 읽지 않는다.
  - 전에는 배경 작업(`nohup`이나 `&`로 띄운 빌드, 개발 서버)이 턴이 끝난 뒤에도 쉬는 worker 대기 시간과 배경 대기 시간을 다 채울 때까지 돌았다. 이제 자리가 모두 차고 사람이 10초 넘게 기다리면, 쉰 지 쉬는 worker 대기 시간(`worker_idle_sec`)이 지난 worker 가운데 가장 오래 쉰 것부터 멈춘다. API key, routine, 허용한 Slack 봇이 연 세션은 넘김을 부르지 않는다.
  - 멈춘 세션은 닫히지 않고 다음 입력에서 checkpoint로 이어 간다. 세션 화면에는 멈춘 명령 이름이 나온다. 저장이 실패한 worker는 내려가지 않고 그 자리에서 이어 가며, scheduler는 다음 worker에 요청한다. 알림을 받은 worker의 자리가 2분 안에 돌아오지 않을 때도 다음 worker에 요청하고, 먼저 알림을 받은 worker는 하던 저장을 마치고 내려간다.
  - migration `launch_seat_handover`는 `worker_launches`에 null 칸 둘을 더하고(`lock_timeout` 30초, 다시 돌려도 된다) 작은 index 하나를 `CONCURRENTLY`로 만든다. 행을 다시 쓰지 않는다.
  - 로그는 scheduler의 `Background work asked to stop; a person waits for the seat`와 pass 요약의 `seat_handovers_asked_count`, 지표는 `werft_seat_handover_requested_total`, `werft_seat_handover_duration_seconds`, `werft_seat_handover_late_total`(알림 뒤 2분을 넘겨 돌아온 자리 수)이다. 알림을 받고도 자리를 지킨 worker는 제 로그에 `worker.handover.kept`(`metric: seat_handover_kept_total`, `reason`은 `capture_failed`나 `not_stopped`)를 남긴다. 차례와 조건은 용량 문서의 slot 절에 있다.
