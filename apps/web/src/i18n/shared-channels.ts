export const sharedChannelsKo = {
  "sharedChannels.title": "다른 조직과 함께 쓰는 채널",
  "sharedChannels.hint":
    "Slack에서 다른 조직과 공유한 채널입니다. 여기서 에이전트가 답하거나 올린 것은 그 조직 사람도 봅니다. 에이전트를 부르는 것은 우리 멤버만 할 수 있습니다.",
  "sharedChannels.calls": "에이전트 부르기",
  "sharedChannels.callsHint":
    "끄면 이 채널들에서는 모든 에이전트가 답하지 않고 루틴 결과도 올리지 않습니다.",
  "sharedChannels.tools": "연결한 도구 쓰기",
  "sharedChannels.toolsHint":
    "켜면 에이전트 관리자가 채널마다 켤 수 있습니다. 도구로 찾은 회사 자료를 다른 조직 사람도 보게 됩니다.",
  "sharedChannels.files": "파일 올리기",
  "sharedChannels.filesHint":
    "켜면 에이전트 관리자가 채널마다 켤 수 있습니다. 에이전트가 만든 파일을 다른 조직 사람도 받습니다.",
  "sharedChannels.needsCalls": "에이전트 부르기를 켜야 쓸 수 있습니다.",
  "sharedChannels.saved": "다른 조직과 함께 쓰는 채널의 설정을 저장했습니다.",
  "sharedChannels.badge": "다른 조직과 공유",
  "sharedChannels.row.off":
    "워크스페이스 설정에서 꺼져 있어 이 채널에서는 답하지 않습니다.",
  "sharedChannels.row.none": "멘션에 답합니다. 연결한 도구와 파일 올리기 꺼짐",
  "sharedChannels.row.tools": "멘션에 답합니다. 연결한 도구 켜짐",
  "sharedChannels.row.files": "멘션에 답합니다. 파일 올리기 켜짐",
  "sharedChannels.row.both": "멘션에 답합니다. 연결한 도구와 파일 올리기 켜짐",
  "sharedChannels.mentionsOnly":
    "다른 조직과 함께 쓰는 채널이라 멘션만 듣습니다.",
  "sharedChannels.channelToolsHint":
    "켜면 회사 자료를 찾거나 바꿀 수 있고, 그 답을 다른 조직 사람도 봅니다. 워크스페이스 계정으로만 씁니다.",
  "sharedChannels.channelFilesHint": "켜면 다른 조직 사람도 파일을 받습니다.",
  "sharedChannels.workspaceOff":
    "워크스페이스 설정에서 꺼져 있습니다. 오너만 바꿀 수 있습니다.",
  "sharedChannels.toWorkspace": "워크스페이스 설정에서 바꾸기",
  "sharedChannels.notShared": "지금은 다른 조직과 함께 쓰는 채널이 아닙니다.",
  "settingsTransfer.name.shared_channel_calls":
    "다른 조직과 함께 쓰는 채널: 에이전트 부르기",
  "settingsTransfer.name.shared_channel_tools":
    "다른 조직과 함께 쓰는 채널: 연결한 도구 쓰기",
  "settingsTransfer.name.shared_channel_files":
    "다른 조직과 함께 쓰는 채널: 파일 올리기",
} as const;

export const sharedChannelsEn: Record<keyof typeof sharedChannelsKo, string> = {
  "sharedChannels.title": "Channels shared with another organization",
  "sharedChannels.hint":
    "Channels shared with another organization in Slack. People there also see what agents answer or post in them. Only your own members can call an agent.",
  "sharedChannels.calls": "Call agents",
  "sharedChannels.callsHint":
    "While off, no agent answers in these channels, and routines post no results there.",
  "sharedChannels.tools": "Use connected tools",
  "sharedChannels.toolsHint":
    "While on, agent managers can turn this on channel by channel. People in the other organization will see the company data the tools find.",
  "sharedChannels.files": "Upload files",
  "sharedChannels.filesHint":
    "While on, agent managers can turn this on channel by channel. People in the other organization will get the files an agent makes.",
  "sharedChannels.needsCalls": "Turn on Call agents to use this.",
  "sharedChannels.saved":
    "Saved the settings for channels shared with another organization.",
  "sharedChannels.badge": "Shared with another organization",
  "sharedChannels.row.off":
    "Does not answer in this channel, because calling agents here is off in workspace settings.",
  "sharedChannels.row.none":
    "Answers mentions. Connected tools and file uploads are off.",
  "sharedChannels.row.tools": "Answers mentions. Connected tools are on.",
  "sharedChannels.row.files": "Answers mentions. File uploads are on.",
  "sharedChannels.row.both":
    "Answers mentions. Connected tools and file uploads are on.",
  "sharedChannels.mentionsOnly":
    "This channel is shared with another organization, so the agent listens to mentions only.",
  "sharedChannels.channelToolsHint":
    "While on, the agent can find or change company data, and people in the other organization see its answers. It uses the workspace's accounts only.",
  "sharedChannels.channelFilesHint":
    "While on, people in the other organization get the files too.",
  "sharedChannels.workspaceOff":
    "This is off in workspace settings. Only a workspace owner can change it.",
  "sharedChannels.toWorkspace": "Change it in workspace settings",
  "sharedChannels.notShared":
    "This channel is not shared with another organization now.",
  "settingsTransfer.name.shared_channel_calls":
    "Channels shared with another organization: call agents",
  "settingsTransfer.name.shared_channel_tools":
    "Channels shared with another organization: use connected tools",
  "settingsTransfer.name.shared_channel_files":
    "Channels shared with another organization: upload files",
};

export const sharedChannelsJa: Record<keyof typeof sharedChannelsKo, string> = {
  "sharedChannels.title": "他の組織と共有するチャンネル",
  "sharedChannels.hint":
    "Slack で他の組織と共有しているチャンネルです。ここでエージェントが答えた内容や投稿したものは、その組織の人にも見えます。エージェントを呼び出せるのは自社のメンバーだけです。",
  "sharedChannels.calls": "エージェントの呼び出し",
  "sharedChannels.callsHint":
    "オフにすると、これらのチャンネルではどのエージェントも答えず、ルーティンの結果も投稿しません。",
  "sharedChannels.tools": "接続したツールの使用",
  "sharedChannels.toolsHint":
    "オンにすると、エージェント管理者がチャンネルごとにオンにできます。ツールで見つけた会社の情報は、他の組織の人にも見えます。",
  "sharedChannels.files": "ファイルのアップロード",
  "sharedChannels.filesHint":
    "オンにすると、エージェント管理者がチャンネルごとにオンにできます。エージェントが作ったファイルは、他の組織の人も受け取れます。",
  "sharedChannels.needsCalls": "エージェントの呼び出しをオンにすると使えます。",
  "sharedChannels.saved": "他の組織と共有するチャンネルの設定を保存しました。",
  "sharedChannels.badge": "他の組織と共有",
  "sharedChannels.row.off":
    "ワークスペース設定でオフになっているため、このチャンネルでは答えません。",
  "sharedChannels.row.none":
    "メンションに答えます。接続したツールとファイルのアップロードはオフ",
  "sharedChannels.row.tools": "メンションに答えます。接続したツールはオン",
  "sharedChannels.row.files":
    "メンションに答えます。ファイルのアップロードはオン",
  "sharedChannels.row.both":
    "メンションに答えます。接続したツールとファイルのアップロードはオン",
  "sharedChannels.mentionsOnly":
    "他の組織と共有するチャンネルのため、メンションのみ聞きます。",
  "sharedChannels.channelToolsHint":
    "オンにすると会社の情報を探したり変更したりでき、その答えは他の組織の人にも見えます。ワークスペースのアカウントだけを使います。",
  "sharedChannels.channelFilesHint":
    "オンにすると、他の組織の人もファイルを受け取れます。",
  "sharedChannels.workspaceOff":
    "ワークスペース設定でオフになっています。変更できるのはワークスペースオーナーだけです。",
  "sharedChannels.toWorkspace": "ワークスペース設定で変更",
  "sharedChannels.notShared":
    "現在は他の組織と共有しているチャンネルではありません。",
  "settingsTransfer.name.shared_channel_calls":
    "他の組織と共有するチャンネル: エージェントの呼び出し",
  "settingsTransfer.name.shared_channel_tools":
    "他の組織と共有するチャンネル: 接続したツールの使用",
  "settingsTransfer.name.shared_channel_files":
    "他の組織と共有するチャンネル: ファイルのアップロード",
};
