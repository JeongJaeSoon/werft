### 운영자가 할 일

- **Slack에서 시작한 작업의 turn trace가 그 Slack 이벤트를 받은 API 요청 trace를 link로 가리킨다**(JeongJaeSoon/werft#3240). 묶인 스레드의 글, 멘션이 연 작업(spawn_task), 멘션이 기존 작업으로 보낸 글(route_to_task)이 모두 해당된다. 수집기의 `werft.turn` span에 `POST /v1/slack/events/:agent_id` span으로 가는 link가 하나 더 보인다. migration `0500`이 `slack_inbound_events`와 `conversation_turns`에 빈 열 하나씩을 더한다(표를 다시 쓰지 않는다). 새 env와 새 설정은 없다. migration 전에 받은 이벤트와 옛 image가 받은 이벤트는 지금처럼 link 없이 돈다. 옛 image로 되돌려도 된다. 옛 image는 두 열을 읽지도 쓰지도 않는다.
