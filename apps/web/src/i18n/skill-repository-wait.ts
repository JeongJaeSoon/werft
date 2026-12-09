/** A skill repository waiting for GitHub to take requests again. */
export const skillRepositoryWaitKo = {
  "skills.repos.sync.github_waiting": "GitHub 한도로 기다림",
  "skills.repos.sync.github_waiting_until":
    "GitHub 한도로 기다림, {time} 뒤 다시 읽음(최대 10분 늦을 수 있음)",
  "skills.repos.syncAlert.github_waiting":
    "GitHub 한도로 기다립니다. 앞서 읽은 스킬 목록은 그대로 씁니다. 한도가 풀린 뒤 다시 읽습니다.",
  "skills.repos.syncAlert.github_waiting_until":
    "GitHub 한도로 기다림, {time} 뒤 다시 읽음(최대 10분 늦을 수 있음). 앞서 읽은 스킬 목록은 그대로 씁니다.",
  "skills.repos.refused.github_waiting":
    "GitHub 한도로 기다림, {time} 뒤에 다시 시도합니다. 넣은 값은 그대로 있습니다.",
};

export const skillRepositoryWaitEn: Record<
  keyof typeof skillRepositoryWaitKo,
  string
> = {
  "skills.repos.sync.github_waiting": "Waiting for GitHub (too many requests)",
  "skills.repos.sync.github_waiting_until":
    "Waiting for GitHub (too many requests), reading again after {time} (up to 10 minutes later)",
  "skills.repos.syncAlert.github_waiting":
    "Waiting for GitHub (too many requests). The skills listed before stay in use, and the repository is read again once GitHub accepts requests.",
  "skills.repos.syncAlert.github_waiting_until":
    "Waiting for GitHub (too many requests), reading again after {time} (up to 10 minutes later). The skills listed before stay in use.",
  "skills.repos.refused.github_waiting":
    "Waiting for GitHub (too many requests): try again after {time}. What you entered stays.",
};

export const skillRepositoryWaitJa: Record<
  keyof typeof skillRepositoryWaitKo,
  string
> = {
  "skills.repos.sync.github_waiting": "GitHub 待ち(リクエスト過多)",
  "skills.repos.sync.github_waiting_until":
    "GitHub 待ち(リクエスト過多)、{time} 以降に再読込(最大 10 分遅れることがあります)",
  "skills.repos.syncAlert.github_waiting":
    "GitHub 待ち(リクエスト過多)です。前に読んだスキル一覧はそのまま使います。GitHub が受け付けるようになったらもう一度読みます。",
  "skills.repos.syncAlert.github_waiting_until":
    "GitHub 待ち(リクエスト過多)、{time} 以降に再読込(最大 10 分遅れることがあります)。前に読んだスキル一覧はそのまま使います。",
  "skills.repos.refused.github_waiting":
    "GitHub 待ち(リクエスト過多)です。{time} 以降にもう一度試してください。入力した値はそのままです。",
};
