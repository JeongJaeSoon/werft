### 운영자가 할 일

- **새 `POST /v1/task-proposals/{proposal_id}/skip`은 열린 작업 제안을 부른 사람 자신의 제안 목록에서만 내린다.** 제안 상태, Slack 카드의 [시작], 다른 사람의 목록은 그대로다.(JeongJaeSoon/werft#3852) migration `task_proposal_skips`가 새 표 `task_proposal_skips` 하나를 만들고, `task_proposals`와 `users`에 외래 키를 건다(`lock_timeout` 30초). 새 env와 chart 값은 없고, 옛 api에는 이 경로가 없어 404를 내므로 올리는 순서는 따로 없다.
