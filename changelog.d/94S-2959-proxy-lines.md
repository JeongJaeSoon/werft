### 운영자가 할 일

- **egress proxy의 forward proxy(3128)가 연결을 개수 256이 아니라 쓰는 자원으로 세고, worker가 control API로 보내는 요청을 따로 줄 세운다**(JeongJaeSoon/werft#0000). egress proxy 이미지를 올리면 된다. Compose와 chart는 따로 할 일이 없다.
  - 한 번에 처리하는 연결 수는 proxy 프로세스가 열 수 있는 파일 수의 4분의 1이다. 시작 로그 `Egress proxy listening`의 `max_connections`와 `open_files`로 확인한다. `open_files`가 1024이면 연결 수가 전과 같은 256이므로, 컨테이너의 열 수 있는 파일 수(nofile)를 올린다.
  - 느린 상대 때문에 쌓인 바이트는 모든 연결을 합쳐 2,048 MiB까지 둔다. 거기에 닿으면 거절하지 않고 읽기를 멈춘다. 메모리 설정은 바꿀 것이 없다.
  - 자리를 기다리던 연결이 20초 뒤 `503`을 받던 동작이 없어졌다. 이제 자리가 나거나 worker가 연결을 끊을 때까지 기다린다. `503`(`too many connections from this client`, `proxy is at its connection limit`)은 기다리는 줄까지 찬 뒤에 온 연결만 받는다. 20초 `503`을 세던 경보가 있으면 고친다.
  - proxy가 `WORKER_GATEWAY_URL`을 새로 읽는다. scheduler가 worker에게 주는 값과 같아야 한다. 자기 manifest나 Compose 파일로 proxy를 띄우는 설치는 이 값을 proxy에도 넘긴다. 없으면 전처럼 모든 요청이 한 줄에 서고 시작 로그에 경고가 남는다.
