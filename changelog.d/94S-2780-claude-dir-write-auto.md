### 보안

- **`auto` 권한 모드에서 Write·Edit 도구로 `.claude/` 아래에 쓰는 일을 사람 대신 자동 모드 분류기가 판정한다.** 셸 명령으로 쓰는 것과 같아졌다. `default` 등 다른 모드에서는 엔진이 지금처럼 사람에게 묻는다. `.git`·`.mcp.json`·`.aws`·`.ssh`·`.docker`·`.kube` 아래 쓰기와 비밀 설정 파일 쓰기는 그대로 모든 모드에서 사람에게 간다. 문서의 권한 승인 예시(quickstart)는 `.kube/hello.txt` 쓰기로 바뀌었다.
