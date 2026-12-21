// Slack's terms give 14 business days to delete an uninstalled app's data.
export const SLACK_UNINSTALL_DUE_BUSINESS_DAYS = 14;

// Work starts early enough that the weekly session purge of a compose
// install still ends inside the deadline, and late enough for a reinstall.
export const SLACK_UNINSTALL_PURGE_BUSINESS_DAYS = 7;

/** `from` moved on by `days` weekdays in UTC; public holidays count. */
export function addBusinessDays(from: Date, days: number): Date {
  const at = new Date(from);
  for (let left = days; left > 0; ) {
    at.setUTCDate(at.getUTCDate() + 1);
    const day = at.getUTCDay();
    if (day !== 0 && day !== 6) left -= 1;
  }
  return at;
}
