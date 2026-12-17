### 운영자가 할 일

- **worker는 더 이상 `user_env`를 알리지 않고, claim 실행 설정에 사용자 변수 칸이 실려 오면 claim을 거절한다**([JeongJaeSoon/werft#3571](https://github.com/JeongJaeSoon/werft/pull/3571)). v0.6.13 이전 api(control-host)와 이 판의 worker 이미지를 섞어 올리지 않는다. 그 api는 시작 때 변수를 복사해 둔 세션을 `user_env`를 알리지 않는 worker에게 넘기지 않아, 섞인 동안 그런 세션이 시작되지 않는다. v0.6.13 이후 api는 그 칸을 싣지 않으므로 이 판의 worker와 어느 순서로 올려도 된다.
