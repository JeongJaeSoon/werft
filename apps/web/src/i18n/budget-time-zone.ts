/** The time zone budget months are cut in, on the execution settings page. */
export const budgetTimeZoneKo = {
  "limits.budgetTimeZone.title": "예산의 달 시간대",
  "limits.budgetTimeZone.hint":
    "에이전트, 팀, 사람 예산의 한 달을 이 시간대의 1일 0시에 나눕니다.",
  "limits.budgetTimeZone.label": "예산의 달을 나누는 시간대",
  "limits.budgetTimeZone.detail":
    "IANA 시간대 이름(예: Asia/Seoul)만 고를 수 있습니다.",
  "limits.budgetTimeZone.applies":
    "바꾸면 다음 달 1일부터 적용됩니다. 이번 달은 지금 경계 그대로 셉니다.",
  "limits.budgetTimeZone.pending":
    "{zone}은 {date}부터 달을 나눕니다. 그 전까지는 {previous} 기준입니다.",
  "limits.budgetTimeZone.refused":
    "예산 계정이 달을 정하지 못해 모델 호출이 거절됩니다.",
  "limits.budgetTimeZone.invalid":
    "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
  "limits.budgetTimeZone.saved": "예산의 달 시간대를 저장했습니다.",
};

export const budgetTimeZoneEn: Record<keyof typeof budgetTimeZoneKo, string> = {
  "limits.budgetTimeZone.title": "Budget month time zone",
  "limits.budgetTimeZone.hint":
    "Agent, team and person budgets start each month at 00:00 on the 1st in this time zone.",
  "limits.budgetTimeZone.label": "Time zone budget months start in",
  "limits.budgetTimeZone.detail":
    "Only IANA time zone names (such as Asia/Seoul) can be chosen.",
  "limits.budgetTimeZone.applies":
    "A change applies from the 1st of next month. This month keeps its current boundary.",
  "limits.budgetTimeZone.pending":
    "{zone} starts months from {date}. Until then, months follow {previous}.",
  "limits.budgetTimeZone.refused":
    "budget accounts cannot tell the month, so model calls are refused.",
  "limits.budgetTimeZone.invalid":
    "Choose an IANA time zone name this server knows.",
  "limits.budgetTimeZone.saved": "Saved the budget month time zone.",
};

export const budgetTimeZoneJa: Record<keyof typeof budgetTimeZoneKo, string> = {
  "limits.budgetTimeZone.title": "予算の月のタイムゾーン",
  "limits.budgetTimeZone.hint":
    "エージェント、チーム、人の予算の 1 か月を、このタイムゾーンの 1 日 0 時で区切ります。",
  "limits.budgetTimeZone.label": "予算の月を区切るタイムゾーン",
  "limits.budgetTimeZone.detail":
    "IANA のタイムゾーン名 (例: Asia/Seoul) だけを選べます。",
  "limits.budgetTimeZone.applies":
    "変更は翌月 1 日から適用されます。今月は今の区切りのまま数えます。",
  "limits.budgetTimeZone.pending":
    "{zone} は {date} から月を区切ります。それまでは {previous} が基準です。",
  "limits.budgetTimeZone.refused":
    "予算の口座が月を決められず、モデルの呼び出しが拒否されます。",
  "limits.budgetTimeZone.invalid":
    "このサーバーが知っている IANA のタイムゾーン名を選んでください。",
  "limits.budgetTimeZone.saved": "予算の月のタイムゾーンを保存しました。",
};
