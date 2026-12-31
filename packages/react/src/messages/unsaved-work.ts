import {
  CONSOLE_NAMES,
  workspacePathOf,
} from "@werft-ai/contracts/console-menu";

const LIMITS = CONSOLE_NAMES.limits;
const MODELS = workspacePathOf("models");

/**
 * What the timeline says once a worker went without what it could not save,
 * by why it went; `neverSaved` for a session with no save to go on from, and
 * `noRepository` for one with nowhere to commit or push to.
 */
export const unsavedWorkKo = {
  "session.event.unsavedWorkDropped":
    "저장이 계속 실패해서 이 작업을 멈춰 두었습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.neverSaved":
    "저장이 계속 실패해서 이 작업을 멈춰 두었습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.sessionLimit":
    "이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 워크스페이스 오너가 " +
    LIMITS.ko +
    "에서 닿은 한도를 올린 뒤 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved":
    "이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었습니다. 저장된 것이 없어서, 워크스페이스 오너가 " +
    LIMITS.ko +
    "에서 닿은 한도를 올린 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.modelRemoved":
    "이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 워크스페이스 오너가 " +
    MODELS.ko +
    "에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved":
    "이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었습니다. 저장된 것이 없어서, 워크스페이스 오너가 " +
    MODELS.ko +
    "에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.modelRemoved.noRepository":
    "이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 워크스페이스 오너가 " +
    MODELS.ko +
    "에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved.noRepository":
    "이 세션이 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈춰 두었습니다. 저장된 것이 없어서, 워크스페이스 오너가 " +
    MODELS.ko +
    "에서 그 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
  "session.event.unsavedWorkDropped.workerReplaced":
    "서버를 교체하느라 이 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved":
    "서버를 교체하느라 이 작업을 멈춰 두었습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.noRepository":
    "저장이 계속 실패해서 이 작업을 멈춰 두었습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.neverSaved.noRepository":
    "저장이 계속 실패해서 이 작업을 멈춰 두었습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
  "session.event.unsavedWorkDropped.sessionLimit.noRepository":
    "이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 워크스페이스 오너가 " +
    LIMITS.ko +
    "에서 닿은 한도를 올린 뒤 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved.noRepository":
    "이 세션이 비용이나 토큰 한도에 닿아 작업을 멈춰 두었습니다. 저장된 것이 없어서, 워크스페이스 오너가 " +
    LIMITS.ko +
    "에서 닿은 한도를 올린 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
  "session.event.unsavedWorkDropped.workerReplaced.noRepository":
    "서버를 교체하느라 이 작업을 멈춰 두었습니다. 마지막에 한 일은 저장하지 못했습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved.noRepository":
    "서버를 교체하느라 이 작업을 멈춰 두었습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
  "session.event.unsavedWorkDropped.serverStopped":
    "서버가 내려가면서 이 작업이 멈췄습니다. 마지막에 한 일은 저장하지 못했습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved":
    "서버가 내려가면서 이 작업이 멈췄습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.serverStopped.noRepository":
    "서버가 내려가면서 이 작업이 멈췄습니다. 마지막에 한 일은 저장하지 못했습니다. 다시 말을 걸면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved.noRepository":
    "서버가 내려가면서 이 작업이 멈췄습니다. 저장된 것이 없어서, 다시 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
  "session.event.unsavedWorkDropped.emergencyStopped":
    "긴급 정지로 바로 끊겨 마지막에 한 일은 저장하지 못했습니다. 정지를 푼 뒤 [다시 시작]을 누르면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일과 커밋, 나눈 이야기는 에이전트에게 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved":
    "긴급 정지로 바로 끊겼고 저장된 것이 없습니다. 정지를 푼 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.event.unsavedWorkDropped.emergencyStopped.noRepository":
    "긴급 정지로 바로 끊겨 마지막에 한 일은 저장하지 못했습니다. 정지를 푼 뒤 [다시 시작]을 누르면 마지막으로 저장한 때({savedAt})부터 이어 갑니다. 그 뒤에 바꾼 파일, 나눈 이야기는 에이전트에게 남아 있지 않습니다.",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved.noRepository":
    "긴급 정지로 바로 끊겼고 저장된 것이 없습니다. 정지를 푼 뒤 말을 걸면 새로 시작합니다. 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다.",
};

export const unsavedWorkEn = {
  "session.event.unsavedWorkDropped":
    "This work was stopped because it kept failing to save. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.neverSaved":
    "This work was stopped because it kept failing to save. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.sessionLimit":
    "This work was stopped because the session reached its cost or token limit, and the last of it could not be saved. Once a workspace owner raises the limit it reached under " +
    LIMITS.en +
    ", send a message and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved":
    "This work was stopped because the session reached its cost or token limit. Nothing was saved, so once a workspace owner raises the limit it reached under " +
    LIMITS.en +
    ", your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.modelRemoved":
    "This work was stopped because the model this session used was taken off its model connection, and the last of it could not be saved. Once a workspace owner turns that model back on or the agent's model is changed, send a message and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved":
    "This work was stopped because the model this session used was taken off its model connection. Nothing was saved, so once a workspace owner turns that model back on or the agent's model is changed, your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.modelRemoved.noRepository":
    "This work was stopped because the model this session used was taken off its model connection, and the last of it could not be saved. Once a workspace owner turns that model back on or the agent's model is changed, send a message and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved.noRepository":
    "This work was stopped because the model this session used was taken off its model connection. Nothing was saved, so once a workspace owner turns that model back on or the agent's model is changed, your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
  "session.event.unsavedWorkDropped.workerReplaced":
    "This work was stopped because its server was being replaced, and the last of it could not be saved. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved":
    "This work was stopped because its server was being replaced. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.noRepository":
    "This work was stopped because it kept failing to save. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.neverSaved.noRepository":
    "This work was stopped because it kept failing to save. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
  "session.event.unsavedWorkDropped.sessionLimit.noRepository":
    "This work was stopped because the session reached its cost or token limit, and the last of it could not be saved. Once a workspace owner raises the limit it reached under " +
    LIMITS.en +
    ", send a message and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved.noRepository":
    "This work was stopped because the session reached its cost or token limit. Nothing was saved, so once a workspace owner raises the limit it reached under " +
    LIMITS.en +
    ", your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
  "session.event.unsavedWorkDropped.workerReplaced.noRepository":
    "This work was stopped because its server was being replaced, and the last of it could not be saved. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved.noRepository":
    "This work was stopped because its server was being replaced. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
  "session.event.unsavedWorkDropped.serverStopped":
    "This work stopped because its server shut down, and the last of it could not be saved. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved":
    "This work stopped because its server shut down. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.serverStopped.noRepository":
    "This work stopped because its server shut down, and the last of it could not be saved. Send a message and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved.noRepository":
    "This work stopped because its server shut down. Nothing was saved, so your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
  "session.event.unsavedWorkDropped.emergencyStopped":
    "An emergency stop cut this work off at once, so the last of it was not saved. Once the stop is lifted, press [Resume] and it goes on from the last save ({savedAt}). The agent no longer has the files and commits changed or the conversation held after that. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved":
    "An emergency stop cut this work off at once, before anything was saved. Once the stop is lifted, your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone. Anything already pushed to GitHub is still there.",
  "session.event.unsavedWorkDropped.emergencyStopped.noRepository":
    "An emergency stop cut this work off at once, so the last of it was not saved. Once the stop is lifted, press [Resume] and it goes on from the last save ({savedAt}). The agent no longer has the files changed or the conversation held after that.",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved.noRepository":
    "An emergency stop cut this work off at once, before anything was saved. Once the stop is lifted, your next message makes a new start. The agent won't remember what it was doing, and the files it changed may be gone.",
};

export const unsavedWorkJa = {
  "session.event.unsavedWorkDropped":
    "保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.neverSaved":
    "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.sessionLimit":
    "このセッションが費用またはトークンの上限に達したため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが" +
    LIMITS.ja +
    "で達した上限を上げたあとに話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved":
    "このセッションが費用またはトークンの上限に達したため、作業を止めました。保存されたものがないため、ワークスペースオーナーが" +
    LIMITS.ja +
    "で達した上限を上げたあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.modelRemoved":
    "このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが「" +
    MODELS.ja +
    "」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved":
    "このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。保存されたものがないため、ワークスペースオーナーが「" +
    MODELS.ja +
    "」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.modelRemoved.noRepository":
    "このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが「" +
    MODELS.ja +
    "」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.modelRemoved.neverSaved.noRepository":
    "このセッションが使っていたモデルが接続の「使用するモデル」から外れたため、作業を止めました。保存されたものがないため、ワークスペースオーナーが「" +
    MODELS.ja +
    "」でそのモデルをもう一度オンにするか、エージェントのモデルを変えたあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  "session.event.unsavedWorkDropped.workerReplaced":
    "サーバーを入れ替えるため、この作業を止めました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved":
    "サーバーを入れ替えるため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.noRepository":
    "保存に失敗し続けたため、この作業を止めました。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.neverSaved.noRepository":
    "保存に失敗し続けたため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  "session.event.unsavedWorkDropped.sessionLimit.noRepository":
    "このセッションが費用またはトークンの上限に達したため、作業を止めました。最後に行った作業は保存できませんでした。ワークスペースオーナーが" +
    LIMITS.ja +
    "で達した上限を上げたあとに話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.sessionLimit.neverSaved.noRepository":
    "このセッションが費用またはトークンの上限に達したため、作業を止めました。保存されたものがないため、ワークスペースオーナーが" +
    LIMITS.ja +
    "で達した上限を上げたあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  "session.event.unsavedWorkDropped.workerReplaced.noRepository":
    "サーバーを入れ替えるため、この作業を止めました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.workerReplaced.neverSaved.noRepository":
    "サーバーを入れ替えるため、この作業を止めました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  "session.event.unsavedWorkDropped.serverStopped":
    "サーバーの停止にともない、この作業は止まりました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved":
    "サーバーの停止にともない、この作業は止まりました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.serverStopped.noRepository":
    "サーバーの停止にともない、この作業は止まりました。最後に行った作業は保存できませんでした。もう一度話しかけると、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.serverStopped.neverSaved.noRepository":
    "サーバーの停止にともない、この作業は止まりました。保存されたものがないため、もう一度話しかけると新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
  "session.event.unsavedWorkDropped.emergencyStopped":
    "緊急停止ですぐに中断されたため、最後に行った作業は保存できませんでした。停止を解除したあとに [再開] を押すと、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイルとコミット、やり取りした内容はエージェントに残っていません。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved":
    "緊急停止ですぐに中断され、保存されたものはありません。停止を解除したあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。GitHub に push 済みのものがあれば、そのまま残っています。",
  "session.event.unsavedWorkDropped.emergencyStopped.noRepository":
    "緊急停止ですぐに中断されたため、最後に行った作業は保存できませんでした。停止を解除したあとに [再開] を押すと、最後に保存した時点（{savedAt}）から続けます。その後に変更したファイル、やり取りした内容はエージェントに残っていません。",
  "session.event.unsavedWorkDropped.emergencyStopped.neverSaved.noRepository":
    "緊急停止ですぐに中断され、保存されたものはありません。停止を解除したあとに話しかけると、新しく始めます。これまでの作業は覚えておらず、変更したファイルは残っていないことがあります。",
};
