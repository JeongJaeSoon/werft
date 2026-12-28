/**
 * Carries the time zone the sender's browser is in, by its IANA name. A header
 * and not a field: a request body refuses a field it does not know, and a
 * message is taken whatever is said of its zone.
 */
export const TIME_ZONE_HEADER = "x-time-zone";
