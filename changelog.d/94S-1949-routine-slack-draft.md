### 운영자가 할 일

- **Slack 채널에서 에이전트를 멘션해 정해진 시간 실행을 청하면, 에이전트가 이름·할 일·일정·시간대를 읽어 초안 카드를 그 스레드에 [시작]과 함께 올린다.** 카드는 아직 아무것도 켜지 않는다. 대화 runtime이 새 결정 도구 `propose_routine`을 안다고 알려야 받으므로, 앞선 worker 이미지의 대화 runtime은 이 도구를 받지 않고 지금처럼 돈다. 시간대를 모르거나 일정을 읽지 못하면 서버가 `bad_schedule`로 돌려보내고 모델이 같은 턴에서 사람에게 되묻는다. DM과 웹 입력, 콘솔의 시험 턴에서는 쓰지 않는다. migration `suggest_routine_mute`가 `routine_proposals` 표를 만들고, `conversation_turns`에 빈 열 `routine_draft`와 CHECK 하나를 더하며, `conversation_turns`의 결정·효과 CHECK와 `slack_outbox`의 kind CHECK 둘을 넓힌다. 행은 쓰지 않는다.
  - `propose_routine`을 결정한 턴이 있으면 옛 이미지로 되돌리지 않는다. 옛 `api`는 그 턴이 든 대화 턴 목록과 상세에 500을 낸다. 올리는 동안에도 옛 `api`가 답하면 이 목록이 잠시 실패할 수 있다.
  - 앞선 이미지로 되돌리려면 보내지 않은 `routine_proposal` outbox 행도 없어야 한다. 앞선 sender는 이 kind를 모른다.
  - ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다. 모든 문은 다시 돌려도 된다.
