### 운영자가 할 일

- **scheduler pass의 길이와 처리 수를 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_scheduler_pass_duration_seconds`(histogram, 10초 칸 포함), `werft_scheduler_passes_total{outcome}`, 띄운 수·맞춰 본 실행 수·내린 쉬는 worker 수·훑은 volume 수의 counter, 단계별 시간 `werft_scheduler_pass_phase_seconds_total{phase}`, `werft_scheduler_last_pass_end_timestamp_seconds`다. scheduler 로그의 `Scheduling pass completed`에 `duration_ms`와 `phase_ms`가 붙고, 10초를 넘은 pass는 `Scheduling pass ran long`(warn)을 한 줄 남긴다. 새 env와 chart 값은 없다.
  - migration `0527_scheduler_pass_totals`가 한 행짜리 새 표 `scheduler_pass_totals`를 만든다. 다른 표는 건드리지 않는다. 옛 scheduler는 이 표에 쓰지 않으므로, scheduler를 이 판으로 올리기 전까지 새 지표는 series 없이 나온다.
