### 보안

- `GET /v1/task-proposals`가 둘러보기 회차의 제안도 낸다(JeongJaeSoon/werft#3987). 볼 수 있는 사람은 대화의 제안과 같다(워크스페이스 관리자, 에이전트 관리자, 관리 팀 구성원). 제안이 올라간 채널의 대화를 볼 수 없는 사람에게는 내용이 null이고 `withheld`가 참이며, 콘솔의 [시작]도 거절된다. 줄에 붙는 routine의 id와 이름은 그 routine을 읽을 수 있는 사람에게만 나온다. 채널에 아직 올라가지 않은 제안은 나오지 않는다.

### 운영자가 할 일

- api를 web보다 먼저 올린다(JeongJaeSoon/werft#3987). 새 web은 둘러보기 routine의 쪽에서 `GET /v1/task-proposals?routine_id=`를 부르는데, 앞선 api는 이 거르개를 몰라 다른 제안까지 낸다. `GET /v1/routines/{id}`의 회차에는 `proposals`(제안 수, 채널에 올라가지 못한 수 `unposted` 포함)가, 응답에는 `this_month`가 더해진다. migration, 새 env, chart 값은 없다.
