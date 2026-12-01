import { parseAnnouncementFeed } from "../app/announcement.ts";

const { NOTICE_ID, NOTICE_CATEGORY, NOTICE_TITLE, NOTICE_FORMAT, NOTICE_BODY, NOTICE_ACTION_LABEL, NOTICE_ACTION_URL } = process.env;
const action = NOTICE_ACTION_LABEL?.trim() || NOTICE_ACTION_URL?.trim()
  ? { label: NOTICE_ACTION_LABEL, url: NOTICE_ACTION_URL?.trim() }
  : undefined;

try {
  const feed = parseAnnouncementFeed({
    announcement: NOTICE_CATEGORY === "clear" ? null : {
      id: NOTICE_ID, category: NOTICE_CATEGORY, title: NOTICE_TITLE, format: NOTICE_FORMAT, body: NOTICE_BODY, action,
    },
  });
  process.stdout.write(JSON.stringify(feed, null, 2) + "\n");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
