// Why an outbox row waits, or never went out, as its `error_code` says it.

/** A progress update a newer one overtook before it went: never sent. */
export const SURFACE_PROGRESS_SUPERSEDED_CODE = "superseded";
/**
 * A progress message Slack lost after it was put up again: this update and
 * every later one are never sent.
 */
export const SURFACE_PROGRESS_STOPPED_CODE = "progress_stopped";
/**
 * Why a look-around's post or card never went up: another organization shares
 * its channel, or Slack would not say whether one does.
 */
export const LOOK_AROUND_CHANNEL_SHARED_CODE = "look_around_shared_channel";
export const LOOK_AROUND_SHARING_UNCONFIRMED_CODE = "sharing_unconfirmed";
/** The same of any other row that goes to no channel shared with another. */
export const CHANNEL_SHARED_CODE = "channel_shared";
/**
 * Why a row that is for members alone never went up: a guest or someone of
 * another organization is in its channel, or nobody could say.
 */
export const OUTSIDERS_PRESENT_CODE = "outsiders_present";
export const OUTSIDERS_UNCONFIRMED_CODE = "outsiders_unconfirmed";
/** Why a post its session's person was never shown did not go. */
export const POST_UNREVIEWED_CODE = "post_unreviewed";
/** Why a session's words did not go where someone could not read them. */
export const CODE_CHANNEL_AUDIENCE_CODE = "code_channel_audience";
/**
 * A send the channel turned away for its rate limit. Its row waits the time
 * asked, and so does every row of the install that limit covers; the call
 * does not count as an attempt, so a row never fails from 429s alone.
 */
export const SURFACE_RATE_LIMITED_CODE = "ratelimited";
/**
 * The same for an edit (chat.update): its limit is the install's, so it holds
 * the install's progress messages rather than one channel's posts.
 */
export const SURFACE_EDIT_RATE_LIMITED_CODE = "ratelimited_edit";
/**
 * What is done for a row before its send begins threw. While the row waits to
 * be tried again, the later rows of its thread wait behind it.
 */
export const SURFACE_ROW_ERROR_CODE = "row_error";
