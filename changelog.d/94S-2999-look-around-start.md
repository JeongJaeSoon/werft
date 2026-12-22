### 보안

- 둘러보기 제안 카드의 [시작]이 작업을 연다.(JeongJaeSoon/werft#3961) 누른 사람은 대화 제안과 같은 판정(연결한 Slack 계정, 그 채널 대화의 `task.spawn`, 비공개 채널 구성원)을 거치고, 카드가 있는 자리(한 건 카드의 글, 목록 카드의 목록 스레드)에서 누른 것만 받는다. 목록 카드에서 시작하면 Werft가 채널 맨 위에 작업 글 하나를 올리고, 시작한 사람이 다시 눌러도 그 글을 다시 쓴다.
- 둘러보기 카드의 [시작]은 에이전트의 대화 방식이 **끔**이나 **조용히 듣기**여도 작업을 연다. 대화 방식만 건너뛰고, 긴급 정지·멈춘 에이전트·꺼진 채널과 누를 수 있는 사람의 판정은 그대로다. 대화에서 나온 제안의 [시작]은 바뀌지 않는다.
- v0.6.16의 둘러보기 회차는 제안을 하나도 열지 못했다. `propose_task`가 회차의 도구 목록에 들지 않았고, 회차의 글이 이 도구가 요구하는 자리 id를 적지 않았다. 이제 회차가 연 세션에는 이 도구가 보이고, 글이 자리마다 id를 적는다. 부를 때마다 서버가 회차의 턴인지 다시 판정하는 것은 그대로다. 같은 세션에 사람이 보낸 턴이 부르면 거절한다.

### 운영자가 할 일

- 새 이미지 전에 migration `look_around_posts_and_stops`를 적용한다(`lock_timeout` 30초). `task_proposals`에 칸 `importance`·`start_post_ts`·`start_post_claimed_at`·`target_state`·`target_checked_at`·`pressed_at`을, `routines`에 칸 `resumed_at`을 더한다. 모두 기본값 없이 비어 있어 행을 다시 쓰지 않는다. `slack_outbox`의 종류 CHECK에 `look_around_post`와 `look_around_proposal`을, 거둔 까닭 CHECK에 `target_gone`과 `target_closed`를, routine 상태 CHECK에 `paused_reason = 'ignored'`(둘러보기 routine만)를 넣는다. Slack outbox의 카드 다시 그리기 색인 `slack_outbox_settle_idx`는 CONCURRENTLY로 다시 만든다. 새 env와 chart 값은 없다.
