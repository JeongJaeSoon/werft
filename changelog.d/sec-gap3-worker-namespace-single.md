### 운영자가 할 일

- **새 Kubernetes 설치에서도 worker를 release namespace 하나에 두려면 `worker.namespace.name`에 release namespace 이름을 그대로 정한다**(JeongJaeSoon/werft#3698). 값은 JeongJaeSoon/werft#3530부터 있었고 이번에 문서에 적었다. chart는 namespace를 만들지 않고 worker 자원·scheduler Role·worker NetworkPolicy가 release namespace에 생긴다. 대신 나누기가 막으려던 것이 다시 열린다. scheduler Role이 release namespace의 Secret(master key 포함)을 읽고 지울 수 있고, 그 namespace에서 Pod를 만들고 지워 다른 ServiceAccount로 Pod를 띄울 수 있으며(`serviceAccounts.api`에 IRSA를 달았다면 api의 cloud IAM 역할까지), release namespace에서 worker label을 붙인 Pod도 worker 네트워크 길을 얻는다.
