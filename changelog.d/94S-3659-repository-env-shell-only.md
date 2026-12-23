### 보안

- **저장소 `.werft/config.yaml`의 `env` 값은 에이전트가 돌리는 셸 명령에만 보인다.**(JeongJaeSoon/werft#4033) 엔진, MCP 서버, 훅의 환경에는 들어가지 않는다. 옛 worker는 값을 받지 않고, 세션이 새 worker로 옮겨진 뒤에 쓸 수 있다. `IFS`, `UID`, `EUID`, `PPID`, `RANDOM`, `SRANDOM`, `OPTIND`, `HISTCMD`는 저장소 파일과 API 연결에서 쓸 수 없는 이름에 더한다. 올릴 때 할 일은 없다.
