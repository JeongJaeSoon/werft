import { z } from "zod";
import { RESPONSE_LANGUAGE_VALUES } from "../agents/agents.ts";

/** What `runtime_config` says about the language to answer in. */
export const answerLanguageFields = {
  // The language the agent's release asks the engine to answer in; absent
  // for `follow-user` and for a release made before the field. Only sent to
  // a worker that announced `response_language`, and not part of any
  // fingerprint: a session must resume whichever worker built it.
  response_language: z.enum(RESPONSE_LANGUAGE_VALUES).optional(),
  // The release chose `follow-user`; a release made before the field sends
  // nothing. Only sent to a worker that announced `follow_user_language`,
  // and not part of any fingerprint.
  follow_user_language: z.literal(true).optional(),
};
