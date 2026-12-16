### 운영자가 할 일

- **API가 `HEARTBEAT_TTL_SEC`를 읽지 않고, worker lease를 코드에 고정된 30초로 준다**(JeongJaeSoon/werft#3490). 고정 값은 지금까지의 기본값과 같다. 이 이름을 env에 남겨 두면 그 프로세스가 기동 때 `Ignored removed settings: HEARTBEAT_TTL_SEC` 경고 한 줄에 이름만 적고(값은 적지 않는다) 값은 무시한 채 뜬다. 30초가 아닌 값을 주고 있었다면 올린 뒤에는 30초로 돈다.
  - reconciler는 이 이름이 있어도 더는 기동을 거부하지 않고, 같은 경고만 남긴다.
  - 올리기 전이나 뒤에 Compose env 파일과 Helm `extraEnv`에서 이 이름을 지운다. 지우지 않아도 동작은 같고 경고만 남는다.
  - Helm values에서 `config.heartbeatTtlSec` 키가 사라진다. 자기 values 파일에 남겨 두면 chart가 읽지 않는다.
  - 앞선 버전으로 되돌리면 env와 values에 이름이 없으므로 같은 기본값 30초로 돈다.
