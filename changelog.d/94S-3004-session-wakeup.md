### 운영자가 할 일

- **migration `0595_events_wakeup_idx`가 `events`에 부분 색인 하나를 만든다. 행은 다시 쓰지 않는다.**(JeongJaeSoon/werft#3668) 세션 목록과 상세가 새 칸 `wakeup`(에이전트가 스스로 건 다시 확인)을 읽는 데 쓴다. `wakeup_*` 알림 행만 담아 작다. transaction 없이 `CONCURRENTLY`로 만들고 `lock_timeout`은 30초다. 잠금을 30초 안에 얻지 못하면 실패하니, 그때는 migrate를 다시 돌린다. 다시 돌려도 안전하다. migrate를 새 이미지 배포보다 먼저 돌리는 평소 순서면 된다.
  - 아직 그 알림을 쓰는 worker가 없어 이 판에서 `wakeup`은 늘 `null`이다.
