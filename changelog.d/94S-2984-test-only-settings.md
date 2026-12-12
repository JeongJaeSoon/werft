### 운영자가 할 일

- **운영 설치(`INSTALLATION_PROFILE`이 `production`이거나 비어 있음)는 시험 스택 전용 설정 넷 가운데 하나라도 값이 있으면 시작하지 않는다**(JeongJaeSoon/werft#3255). 넷은 `MOCK_SLACK_API_URL`·`MOCK_SLACK_OIDC_ISSUER`·`MOCK_GITHUB_API_URL`(api, slack은 `MOCK_SLACK_API_URL`)과 `EXECUTION_TEST_SHARED_NETWORK`(scheduler)다. 오류 글은 이름만 적는다. 운영 설정에 넷 가운데 하나가 있으면 올리기 전에 지운다([시험 전용 설정을 운영 설치에서 거절하는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#시험-전용-설정을-운영-설치에서-거절하는-릴리스)).
  - 시험 스택은 같은 서비스에 `INSTALLATION_PROFILE=test`를 준다. `test`에서는 전처럼 경고 한 줄만 남긴다.
  - chart는 등급을 api에만 넘긴다. slack pod에 `MOCK_SLACK_API_URL`을 넣으면 chart의 등급이 `test`여도 slack pod는 시작하지 않는다. chart로 시험 스택을 띄울 때는 `slack.extraEnv`로 `INSTALLATION_PROFILE=test`를 준다.
  - 운영자 CLI(`slack-install`, `slack-app`)도 운영 설치에서 `MOCK_SLACK_API_URL`이 있으면 Slack을 부르기 전에 거절한다.
