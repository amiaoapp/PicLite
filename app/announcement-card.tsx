"use client";

import { createElement, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { ANNOUNCEMENT_FEED_URL, announcementLink, parseAnnouncementFeed, type Announcement } from "./announcement";
import "./announcement-card.css";

const DISMISSED_NOTICE_KEY = "piclite.dismissedAnnouncement.v1";
const REFRESH_MS = 10 * 60 * 1000;
const ALLOWED_TAGS = new Set(["p", "div", "br", "b", "strong", "i", "em", "ul", "ol", "li", "blockquote", "code"]);

function NoticeLink({ url, openExternal, children, className }: {
  url: string;
  openExternal?: (url: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return <a className={className} href={url} target="_blank" rel="noopener noreferrer"
    onClick={openExternal ? (event) => { event.preventDefault(); openExternal(url); } : undefined}>{children}</a>;
}

function renderNoticeHtml(body: string, openExternal?: (url: string) => void) {
  // Parse inside an inert template and rebuild only known tags. Never mount
  // remote markup, attributes, styles, or resources into the application.
  const template = document.createElement("template");
  template.innerHTML = body;
  function renderNode(node: Node, key: number, depth: number): ReactNode {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (!(node instanceof Element) || node.namespaceURI !== "http://www.w3.org/1999/xhtml" || depth >= 24) return null;
    const tag = node.localName;
    if (tag !== "a" && !ALLOWED_TAGS.has(tag)) return null;
    if (tag === "br") return <br key={key} />;
    const children = Array.from(node.childNodes, (child, index) => renderNode(child, index, depth + 1));
    if (tag === "a") {
      const url = announcementLink(node.getAttribute("href"));
      return url ? <NoticeLink key={key} url={url} openExternal={openExternal}>{children}</NoticeLink> : <span key={key}>{children}</span>;
    }
    return createElement(tag, { key }, children);
  }
  return Array.from(template.content.childNodes, (node, index) => renderNode(node, index, 0));
}

export function AnnouncementCard({ language, openExternal }: { language: "zh" | "en"; openExternal?: (url: string) => void }) {
  const titleId = useId();
  const [notice, setNotice] = useState<Announcement | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try { return window.localStorage.getItem(DISMISSED_NOTICE_KEY); } catch { return null; }
  });
  const chinese = language === "zh";

  useEffect(() => {
    let pending: AbortController | undefined;
    let lastFetch = -Infinity;
    let active = true;

    const refresh = async () => {
      if (document.visibilityState === "hidden" || pending || Date.now() - lastFetch < REFRESH_MS) return;
      lastFetch = Date.now();
      const controller = pending = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(ANNOUNCEMENT_FEED_URL, {
          signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache",
        });
        if (response.status === 404) { if (active) setNotice(null); return; }
        if (!response.ok) return;
        const { announcement } = parseAnnouncementFeed(await response.json());
        if (active) setNotice(announcement);
      } catch {
        // Offline or a malformed feed should not interrupt the workbench.
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === DISMISSED_NOTICE_KEY) setDismissed(event.newValue);
    };
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", onStorage);
    void refresh();
    return () => {
      active = false;
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const richBody = useMemo(() => notice?.format === "html" ? renderNoticeHtml(notice.body, openExternal) : null, [notice, openExternal]);
  if (!notice || dismissed === notice.id) return null;

  return <aside className="announcement-card" aria-labelledby={titleId}>
    <div className="announcement-copy">
      <span className="announcement-category">{notice.category === "update"
        ? (chinese ? "更新公告" : "Update notice") : (chinese ? "社群通知" : "Community notice")}</span>
      <h2 id={titleId}>{notice.title}</h2>
      <div className={notice.format === "html" ? "announcement-body" : "announcement-body announcement-text"}>
        {notice.format === "html" ? richBody : notice.body}
      </div>
      {notice.action && <NoticeLink className="announcement-action" url={notice.action.url} openExternal={openExternal}>{notice.action.label}</NoticeLink>}
    </div>
    <button type="button" className="announcement-close" aria-label={chinese ? "关闭公告" : "Dismiss announcement"} onClick={() => {
      setDismissed(notice.id);
      try { window.localStorage.setItem(DISMISSED_NOTICE_KEY, notice.id); } catch { /* dismiss for this session */ }
    }}>×</button>
  </aside>;
}
