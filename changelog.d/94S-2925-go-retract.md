### 보안

- **Go 새 버전 대기가 upstream의 `retract` 신호를 가리지 않는다.** 가장 높은 버전이 7일 대기로 `/@v/list`에서 빠지면 go 명령은 그 버전의 `go.mod`에 적힌 `retract`를 보지 못해, 이미 대기가 끝난 철회된 버전을 고를 수 있었다. 이제 egress proxy가 그 `go.mod`를 대신 읽어 철회된 버전도 목록에서 뺀다(`go list -m -versions`에 보이지 않는다). `go.mod`를 읽지 못하면 대기 버전만 뺀 목록을 그대로 주고 proxy 로그에 `Credential route Go retractions unread` 경고를 남긴다.
