### 운영자가 할 일

- **홈 시간축이 읽을 색인 셋을 `0464_home_timeline_indexes`가 `CONCURRENTLY`로 만든다**(JeongJaeSoon/werft#2925). `turns`, `pending_requests`, `conversation_turns`에 색인을 더하고 표를 다시 쓰지 않는다. 도중에 끊기면 migrate를 다시 돌려 남은 무효 색인을 지우고 다시 만든다. 오래 도는 transaction이 없을 때 올린다. 앞선 control-host는 이 색인을 읽지 않으므로 되돌릴 때 따로 할 일은 없다.
