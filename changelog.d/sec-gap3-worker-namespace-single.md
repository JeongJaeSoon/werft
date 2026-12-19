### 운영자가 할 일

- **새 Kubernetes 설치에서도 worker를 release namespace 하나에 두려면 `worker.namespace.name`에 release namespace 이름을 그대로 정한다.** 값은 #3530부터 있었고 이번에 문서에 적었다. chart는 namespace를 만들지 않고 worker 자원·scheduler Role·worker NetworkPolicy가 release namespace에 생기며, 격리 자가 점검도 그곳에서 돌아 첫 설치가 `unproven`이 되지 않는다. 대신 scheduler Role이 release namespace의 Secret(master key 포함)을 다시 읽고 지울 수 있다. 나누기가 막으려던 위험이다.
