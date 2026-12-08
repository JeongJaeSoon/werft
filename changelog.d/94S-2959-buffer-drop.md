### 운영자가 할 일

- **엿들은 글은 판단 없이 지우지 않고, Slack 본문은 판단이 끝날 때(보통 1분 안)까지만 둔다**(JeongJaeSoon/werft#3048). 올릴 때 할 일은 DB 디스크에 맞춰 `JUDGMENT_BUFFER_DISK_MB`(chart는 `config.judgmentBufferDiskMb`, 기본 1024 MiB)를 api와 reconciler에 같은 값으로 주고, `Judgment buffer over limit` 로그에 건 monitor를 치우는 것이다. 마이그레이션은 없다. 되돌리면 앞 판처럼 3분 지난 묶음과 10분 지난 글을 판단 없이 지운다.
  - 판단 버퍼의 글은 채널당 몇 개든, 시간이 얼마나 지났든 판단이나 따라잡기가 읽을 때까지 남는다. 받은 지 3분이 지난 글은 끼어들지 않고 채널 요약에만 읽어 넣는다(따라잡기, 호출 종류 `summary`). 판단이 실패한 묶음의 글도 1분 뒤 따라잡기가 읽는다. 3분 뒤에 끝난 판단은 끼어들지 않고 요약에만 넣는다.
  - 버퍼에 담긴 글 본문이 `JUDGMENT_BUFFER_DISK_MB`의 절반을 넘으면 모든 채널을 곧바로 따라잡는다. 전부를 넘을 때만 reconciler가 판단 중이 아닌 가장 오래된 글부터 판단 없이 지우고, 그 수를 `Judgment buffer purged` 로그의 `disk_dropped_count`와 `judgment_channel_tallies.unjudged_count`에 남긴다. 버퍼의 양을 읽지 못한 pass는 지우지 않고 `Judgment buffer size not read; no overheard message removed for the disk` 경고를 남긴다. 값이 1 이상의 정수가 아니면 api가 뜨지 않는다.
  - 3분이 지나 몰려 버린 글 수를 세던 `judgment_channel_tallies.crowded_count`는 더 늘지 않는다. 이 칸에 건 monitor는 `unjudged_count`로 옮긴다.
  - 설치 설정 `judgment_buffer_limit_per_channel`은 이번 판에서 받고 저장하지만 어디에도 쓰지 않는다. `GET /v1/installation-config`도 값을 보이기만 한다. 다음 판에서 이 키를 계약에서 지우고, 그 뒤 버린 글 수를 적던 `judgment_buffer_overflows` 표를 migration으로 지운다. 이 키를 쓰는 스크립트는 그 전에 치운다.
  - `Judgment buffer over limit` 로그는 더 나오지 않고, `judgment_buffer_overflows` 표에도 새 줄이 생기지 않는다.
