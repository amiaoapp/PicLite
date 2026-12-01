export const ANNOUNCEMENT_FEED_URL = "https://raw.githubusercontent.com/amiaoapp/PicLite/piclite-notices/announcement.json";

const ANNOUNCEMENT_LINK_HOSTS = new Set([
  "appmiao.com", "www.appmiao.com", "t.me", "qm.qq.com", "qun.qq.com", "weixin.qq.com", "mp.weixin.qq.com",
]);

export type Announcement = {
  id: string;
  category: "update" | "community";
  title: string;
  format: "text" | "html";
  body: string;
  action?: { label: string; url: string };
};

export function announcementLink(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const picliteGitHub = url.hostname === "github.com" && /^\/amiaoapp\/PicLite(?:\/|$)/.test(url.pathname);
    return picliteGitHub || ANNOUNCEMENT_LINK_HOSTS.has(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

function boundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength && value.trim().length > 0;
}

export function parseAnnouncementFeed(value: unknown): { announcement: Announcement | null } {
  if (!value || typeof value !== "object" || !("announcement" in value)) throw new Error("Invalid announcement feed");
  const notice = value.announcement as Partial<Announcement> | null;
  if (notice === null) return { announcement: null };
  if (!notice || typeof notice.id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(notice.id)
    || (notice.category !== "update" && notice.category !== "community")
    || (notice.format !== "text" && notice.format !== "html")
    || !boundedText(notice.title, 120) || !boundedText(notice.body, 4000)) {
    throw new Error("Invalid announcement: check the category, format, title (1–120) and message (1–4000)");
  }
  let action: Announcement["action"];
  if (notice.action !== undefined) {
    const url = announcementLink(notice.action?.url);
    if (!url || !boundedText(notice.action?.label, 40)) {
      throw new Error("Invalid button: supply a label (1–40) and an allowed HTTPS link");
    }
    action = { label: notice.action.label.trim(), url };
  }
  return { announcement: {
    id: notice.id, category: notice.category, format: notice.format,
    title: notice.title.trim(), body: notice.body.trim(), ...(action ? { action } : {}),
  } };
}
