### 보안

- **worker 자신의 git도 egress proxy에 attempt의 `egress_report` 토큰을 싣는다**(JeongJaeSoon/werft#3460). clone, 추가 저장소 붙이기, 복원 때 branch 지침 fetch처럼 밖으로 나가는 git 호출이 엔진처럼 proxy 변수의 userinfo로 토큰을 싣고, 첫 요청부터 보낸다. 그래서 목록 주소로 가는 worker의 git도 그 turn에 "밖에 닿음" 표시를 남긴다. bind에 실패한 attempt의 git은 토큰이 없어 지금처럼 나간다. 토큰은 git 오류 출력에서 가린다.
  - egress proxy의 "Egress allowed" 줄 가운데 이름을 싣지 못한 줄(`identity_missing`이 붙는 줄)에 `source`가 붙는다. `worker`는 이 proxy가 bind에 200을 답했거나 attempt 이름을 붙인 주소에서 10분 안에 온 요청이고, 그 밖은 `unknown`이다. 주소는 줄에 싣지 않는다. proxy가 다시 시작된 직후에는 기억이 비어, 그 worker의 줄도 한동안 `unknown`으로 남는다.
  - 올리는 순서는 상관없다.
