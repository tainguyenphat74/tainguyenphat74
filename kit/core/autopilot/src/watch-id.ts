// Watch short IDs join the uppercased project slug and the issue number with a final dash.
export const WATCH_ISSUE_TOKEN = /[A-Z][A-Z0-9-]*-\d+/.source;
export const WATCH_ISSUE_ID = new RegExp(`^${WATCH_ISSUE_TOKEN}$`);
