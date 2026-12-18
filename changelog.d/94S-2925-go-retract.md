### 보안

- **Go 새 버전 대기가 upstream의 `retract` 신호를 가리지 않는다.** go 명령이 latest로 고르는 버전이 7일 대기로 `/@v/list`에서 빠지면 go 명령은 그 버전의 `go.mod`에 적힌 `retract`를 보지 못해, 이미 대기가 끝난 철회된 버전을 고를 수 있었다. 이제 가장 높은 버전이나 latest 버전(가장 높은 release, `+incompatible`이 아닌 것 먼저)이 대기 중이면 egress proxy가 그 `go.mod`를 대신 읽어 철회된 버전도 목록에서 뺀다(`go list -m -versions`에 보이지 않는다). 버전을 적은 받기는 그대로 된다. 목록이 비어 go가 `@latest`를 물을 때 대기 중인 버전이면 `403` 본문에 받을 수 있게 되는 시각과 버전을 적으면 받는다는 안내가 나간다. `go.mod`를 읽지 못하면 그 파일의 `retract` 없이 목록을 주고 proxy 로그에 `Credential route Go retractions unread` 경고를 남긴다(JeongJaeSoon/werft#3636).
