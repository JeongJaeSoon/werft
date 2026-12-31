import {
  DEFAULT_USER_LOCALE,
  type ModelCutCause,
  type UserLocale,
} from "@werft-ai/contracts";
import { workspacePathOf } from "@werft-ai/contracts/console-menu";

const MODELS = workspacePathOf("models");

/**
 * One post in the session's thread per message that met the stop: `turnId`
 * is the newest one waiting when a claim gave the session up, so the same
 * message is told of once and the next one again. Without it (an attempt the
 * proxy cut), one post however many attempts are cut.
 */
export function modelCutDedupeKey(
  workspaceId: string,
  sessionId: string,
  sessionLinkId: string,
  turnId?: string | null,
): string {
  const thread = `model-not-allowed:${workspaceId}:${sessionId}:${sessionLinkId}`;
  return turnId ? `${thread}:${turnId}` : thread;
}

/** `connection` is the id the settings list it under; null when unknown. */
type Copy = (model: string, connection: string | null) => string;

const COPY: Record<UserLocale, Record<ModelCutCause, Copy>> = {
  ko: {
    model_removed: (model, connection) =>
      `이 세션이 쓰던 모델 ${model}이(가) ${connection === null ? "연결" : `연결 ${connection}`}의 사용할 모델에서 빠져 멈췄어요. 보낸 메시지는 지워지지 않고 기다려요. 오너가 ${MODELS.ko}에서 그 모델을 다시 켠 뒤, 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 돌아요. 에이전트의 모델을 다른 모델로 바꿔 저장했을 때도 메시지를 한 번 더 보내면 새 모델로 이어서 돌아요.`,
    connection_removed: (model) =>
      `세션이 멈췄어요. 모델 ${model}을(를) 쓰던 모델 연결이 꺼지거나 없어져 모델 요청이 막혔어요. 연결을 되살리거나, 에이전트 설정에서 다른 연결을 골라 저장한 뒤 새 세션을 시작해 주세요.`,
  },
  ja: {
    model_removed: (model, connection) =>
      `このセッションが使っていたモデル ${model} が${connection === null ? "接続" : `接続 ${connection} `}の「使用するモデル」から外れたため、止まりました。送ったメッセージは消えずに待機します。オーナーが「${MODELS.ja}」でそのモデルをもう一度オンにしたあと、メッセージをもう一度送ったときに、待機していたメッセージから順に再開します。エージェントのモデルを別のモデルに変えて保存した場合も、メッセージをもう一度送ると新しいモデルで続きから再開します。`,
    connection_removed: (model) =>
      `セッションが止まりました。モデル ${model} を使っていたモデル接続が無効になったかなくなったため、モデルへのリクエストがブロックされました。接続を戻すか、エージェントの設定で別の接続を選んで保存してから、新しいセッションを始めてください。`,
  },
  en: {
    model_removed: (model, connection) =>
      `This session stopped: its model ${model} was taken off the models in use of ${connection === null ? "its connection" : `connection ${connection}`}. The messages you sent are kept and wait. After an owner turns the model back on under ${MODELS.en}, send one more message: only then does the session run again, starting with the ones that waited. If the agent was saved with another model instead, one more message runs them on that model.`,
    connection_removed: (model) =>
      `The session stopped. The model connection that served ${model} was disabled or is gone, so its model requests were blocked. Restore the connection, or choose another one in the agent's settings, save, and start a new session.`,
  },
};

/**
 * The notice's words in the reader's language (English when unknown). `model`
 * and `connection` are ids from the settings; the outbox escapes Slack
 * controls anyway. The session link goes in the row's `link_url`.
 */
export function modelCutNoticeText(
  locale: UserLocale | null | undefined,
  model: string,
  cause: ModelCutCause = "model_removed",
  connection: string | null = null,
): string {
  return COPY[locale ?? DEFAULT_USER_LOCALE][cause](model, connection);
}

/** The `error` event's own message, in the language API errors use. */
export function modelCutEventMessage(
  model: string,
  cause: ModelCutCause,
): string {
  return cause === "model_removed"
    ? `The model ${model} is no longer on its connection's model list, so the session takes no new turn; the messages sent wait, and run once the model is listed again and one more message is sent`
    : `The model connection that served ${model} is gone, so its model requests were blocked`;
}
