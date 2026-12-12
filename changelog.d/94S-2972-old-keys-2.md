### 운영자가 할 일

- **설정 키 `queue_long_share_percent`와 `timed_park_enabled`를 지웠다. `PATCH /v1/installation-config`에 둘 중 하나를 담으면 값과 상관없이 `400 BAD_REQUEST`다. 같은 요청에 담은 다른 키도 저장되지 않는다.**(JeongJaeSoon/werft#PR_NUMBER) 앞선 릴리스부터 두 키는 받아 저장만 하고 어디에도 읽지 않았다. 호출에서 두 키를 뺀다.
  - 응답에서도 두 칸이 빠졌다. `GET /v1/installation-config`(와 `PATCH` 응답)의 두 키다. 이 칸을 읽던 클라이언트는 고친다.
  - 이미 저장된 두 키의 값은 DB에 남지만 읽는 곳이 없고, 다른 설정을 막지도 않는다. `timed_park_enabled: false`를 저장해 둔 설치도 park는 켜져 있다. 지우지 않아도 된다.
  - api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정의 실행 설정 화면이 열리지 않는다.
