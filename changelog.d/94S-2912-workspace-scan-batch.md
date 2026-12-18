### 운영자가 할 일

- **scheduler가 volume 6만5천 개를 넘게 나열해도 다 거둔다. 실패한 pass는 지표에서 `failed`로 센다. 할 일은 없다.**(JeongJaeSoon/werft#3658) 지금까지는 volume이 65,535개 가까이 되면 workspaces 단계의 세션 판정 쿼리가 실패해서, 그 pass는 volume을 하나도 거두지 않고 성공처럼 끝났다. 이제 id 수와 상관없이 쿼리 하나로 판정한다. 그 단계가 실패하면 로그 `Listing workspaces for reclaim failed; none reclaimed`의 `error`에 SQL과 id 목록 대신 DB가 낸 원인 글이 들어가고, `error_code`와 `session_count`가 붙는다. `werft_scheduler_passes_total{outcome}`에 `failed`가 더해진다. pass가 0 아닌 코드로 끝나는 조건(한 단계 실패, 설정을 못 읽음 등)과 같은 pass를 세고, `more`보다 앞선다. `Scheduling pass completed` 로그에는 `outcome` 칸이 붙고, 실패한 pass는 error 수준으로 남는다. 새 env와 chart 값은 없다.
  - migration `0581_scheduler_pass_failed`가 한 행짜리 표 `scheduler_pass_totals`에 `failed` 열(기본값 0)을 더한다(JeongJaeSoon/werft#3658). 행을 다시 쓰지 않는다. 옛 scheduler도 migration을 마친 DB에서 그대로 돈다.
