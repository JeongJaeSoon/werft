### 운영자가 할 일

- **skill 자동 검사가 `scripts/` 아래 Python 스크립트가 import하는 모듈 가운데 worker 이미지에 없는 것을 '실행 환경에 없는 모듈' 안내로 보인다**(JeongJaeSoon/werft#TBD). 승인도 자동 승인도 막지 않는다. worker 이미지의 패키지 목록(`/app/IMAGE_PACKAGES.json`)에 새 칸 `python_modules`(그 이미지의 Python이 import할 수 있는 최상위 이름, 표준 라이브러리 포함)가 생기고, 검사는 가장 늦게 받아 둔 목록과 견준다.
  - api를 worker 이미지보다 먼저 올린다. 새 이미지의 목록은 이 칸을 모르는 옛 api가 `400`으로 받지 않는다. claim과 세션은 그대로 돌고 목록만 저장되지 않으며, api를 올린 뒤 다음 claim이 목록을 다시 보낸다.
  - 이 칸이 든 목록을 받기 전에는 검사가 모듈을 판정하지 않고 '실행 환경의 패키지 목록이 아직 없어 모듈을 판정하지 않음'으로 보인다. 파생 worker 이미지는 빌드 끝에 `bun scripts/image-packages.ts >IMAGE_PACKAGES.json`을 다시 돌리면 칸이 들어간다.
