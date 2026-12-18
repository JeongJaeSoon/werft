### 운영자가 할 일

- **worker가 뜰 때의 시작 종류와 단계별 시간을 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_worker_startups_total{start_kind}`와 `werft_worker_startup_duration_seconds{phase, start_kind}`(histogram, 단계는 `launch`·`workspace`·`engine`)다. 새 env와 chart 값은 없다.
  - migration `0599_worker_startup_totals`가 시작 종류마다 한 행인 새 표 `worker_startup_totals`를 만든다. 다른 표는 건드리지 않는다.
  - worker는 새 경로 `/internal/worker/startup`으로 알린다. api를 worker보다 먼저 올리지 않으면 그 사이 시작은 세지 않을 뿐(worker 로그에 `worker.startup.not_reported` warn 한 줄) 세션에는 영향이 없다. 옛 worker는 알리지 않으므로 그 시작은 지표에 없다.
