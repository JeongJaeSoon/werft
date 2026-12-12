### 운영자가 할 일

- **migration `0497_session_cleanup_deferred`가 `session_cleanups`에 nullable 칸 둘(`deferred_at`, `deferred_reason`)과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이)**(JeongJaeSoon/werft#3222). 정리 기간을 정하는 설정이 아직 없어 이 판에서도 정리는 꺼져 있고, 되돌리는 세션은 생기지 않는다.
  - 섞인 판: 새 reconciler를 먼저 올리세요. 섞여 있는 동안에는 정리 failed 수가 늘 수 있습니다. 옛 reconciler는 정리가 되돌린 세션을 다시 알릴 때 `deferred_at`과 `deferred_reason`을 비우지 않아 검사에 걸린다.
