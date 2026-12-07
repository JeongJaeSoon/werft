### 운영자가 할 일

- **egress proxy의 요청 본문 칸이 컨테이너 메모리에서 정해진다**. 지금까지는 object store 512 MiB, 모델 호출 512 MiB, 그 밖 128 MiB로 고정이었다.
  - proxy가 시작할 때 cgroup 메모리를 읽어 세 칸을 4:4:1로 낸다. Compose `mem_limit: 5120m`과 chart 기본 `5120Mi`에서는 605 MiB, 605 MiB, 151 MiB로 조금 커진다. 메모리가 정해지지 않았거나 읽을 수 없으면 예전 값 그대로다.
  - 메모리를 낮춘 설치는 칸이 작아진다(예: 3072 MiB에서 object store 512 MiB, 모델 호출 154 MiB, 그 밖 38 MiB). 칸마다 그 route 본문 하나의 가장 큰 크기(object store 512 MiB, 그 밖 32 MiB) 아래로는 내려가지 않는다. 이 때문에 칸이 메모리를 넘으면 시작 로그에 경고가 남는다.
  - 칸을 직접 정하려면 `EGRESS_BODY_ROOM_OBJECT_STORE_MIB`, `EGRESS_BODY_ROOM_MODEL_MIB`, `EGRESS_BODY_ROOM_OTHER_MIB`를 MiB 양의 정수로 준다. 준 칸만 바뀌고 나머지는 계산값이다.
