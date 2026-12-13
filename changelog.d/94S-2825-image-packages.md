### 운영자가 할 일

- **worker 이미지가 자기 패키지 목록(Python 패키지, Debian 패키지, PATH의 명령)을 `/app/IMAGE_PACKAGES.json`에 적고, worker가 claim 때 그 digest를 알린다. API는 처음 보는 digest의 목록을 한 번 받아 둔다**(JeongJaeSoon/werft#3269). migration `0504_worker_image_packages`가 `worker_image_packages` 표를 만들고 `attempts`에 nullable 열 하나를 더한다.
  - API를 worker 이미지보다 먼저 올린다. 새 worker는 claim에 `image_packages`를 싣고, 이 필드를 모르는 옛 API는 그 claim을 `400`으로 거절한다(`image_runtime`과 같은 배포 순서).
  - 파생 worker 이미지도 빌드 끝에 `bun scripts/image-packages.ts >IMAGE_PACKAGES.json`을 돌리면 자기 목록을 알린다. 파일이 없거나 읽지 못하면 worker는 목록 없이 claim하고 세션은 그대로 돈다.
