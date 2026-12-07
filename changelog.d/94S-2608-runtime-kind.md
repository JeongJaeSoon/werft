### 운영자가 할 일

- **runtime 종류(`runtime.kind`)의 `pi_coding_agent`는 이번 릴리스에서도 계약에 남고, 다음 릴리스에서 빠진다**(JeongJaeSoon/werft#3015). 이번에 올릴 때 할 일은 없다.
  - 이 값을 쓰는 엔진은 없다. 이번 판은 그 값을 읽기만 하고 실행하지 않는다. 웹 콘솔에서 이 값으로만 닿던 화면 갈래는 지웠다.
  - 다음 릴리스에서는 API와 worker protocol의 열거값에서 이 값이 빠진다. 이 값을 열거형으로 받는 API 클라이언트는 그때 새 `docs/openapi.json`으로 다시 생성한다.
