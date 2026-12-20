/** The scheduled Slack channel kind check, on the execution settings page. */
export const slackChannelKindCheckKo = {
  "limits.channelKind.title": "Slack 채널 종류 맞춤",
  "limits.channelKind.description":
    "Slack에서 공개·비공개를 바꾼 채널을 놓쳤을 때, 이 시각에 다시 확인해 세션을 채널에 맞춥니다.",
  "limits.channelKind.time.title": "확인 시각",
  "limits.channelKind.time.hint": "UTC 기준 HH:MM",
  "limits.channelKind.time.label": "확인 시각 (UTC, HH:MM)",
  "limits.channelKind.time.invalid": "00:00부터 23:59까지 HH:MM으로 적으세요.",
  "limits.channelKind.hours.title": "확인 주기",
  "limits.channelKind.hours.hint": "몇 시간마다 다시 확인할지 정합니다.",
  "limits.channelKind.hours.label": "확인 주기 (시간)",
  "limits.channelKind.hours.unit": "시간",
  "limits.channelKind.hours.value": "{value}시간",
  "limits.channelKind.hours.invalid": "1부터 168까지의 정수(시간)를 적으세요.",
  "limits.channelKind.applies": "바꾼 값은 다음 확인부터 적용됩니다.",
  "limits.channelKind.dirty": "저장하지 않은 변경이 있습니다.",
  "limits.channelKind.saved": "Slack 채널 종류 맞춤을 저장했습니다.",
};

export const slackChannelKindCheckEn: Record<
  keyof typeof slackChannelKindCheckKo,
  string
> = {
  "limits.channelKind.title": "Slack channel kind check",
  "limits.channelKind.description":
    "If a channel's public or private change was missed, Werft checks again at this time and matches its sessions to the channel.",
  "limits.channelKind.time.title": "Check time",
  "limits.channelKind.time.hint": "HH:MM in UTC",
  "limits.channelKind.time.label": "Check time (UTC, HH:MM)",
  "limits.channelKind.time.invalid": "Enter HH:MM from 00:00 to 23:59.",
  "limits.channelKind.hours.title": "Check interval",
  "limits.channelKind.hours.hint": "How many hours between checks.",
  "limits.channelKind.hours.label": "Check interval (hours)",
  "limits.channelKind.hours.unit": "hours",
  "limits.channelKind.hours.value": "{value} hours",
  "limits.channelKind.hours.invalid":
    "Enter a whole number of hours from 1 to 168.",
  "limits.channelKind.applies": "A change applies from the next check.",
  "limits.channelKind.dirty": "You have unsaved changes.",
  "limits.channelKind.saved": "Saved the Slack channel kind check.",
};

export const slackChannelKindCheckJa: Record<
  keyof typeof slackChannelKindCheckKo,
  string
> = {
  "limits.channelKind.title": "Slack チャンネル種別の確認",
  "limits.channelKind.description":
    "Slack で公開・非公開の切り替えを見逃した場合、この時刻にもう一度確認してセッションをチャンネルに合わせます。",
  "limits.channelKind.time.title": "確認時刻",
  "limits.channelKind.time.hint": "UTC の HH:MM",
  "limits.channelKind.time.label": "確認時刻（UTC、HH:MM）",
  "limits.channelKind.time.invalid":
    "00:00 から 23:59 までを HH:MM で入力してください。",
  "limits.channelKind.hours.title": "確認間隔",
  "limits.channelKind.hours.hint": "何時間ごとに確認するかを決めます。",
  "limits.channelKind.hours.label": "確認間隔（時間）",
  "limits.channelKind.hours.unit": "時間",
  "limits.channelKind.hours.value": "{value} 時間",
  "limits.channelKind.hours.invalid":
    "1 から 168 までの整数（時間）を入力してください。",
  "limits.channelKind.applies": "変更は次の確認から反映されます。",
  "limits.channelKind.dirty": "未保存の変更があります。",
  "limits.channelKind.saved": "Slack チャンネル種別の確認を保存しました。",
};
