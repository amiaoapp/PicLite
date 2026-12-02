"use client";

import { useEffect, useRef } from "react";

export function WorkbenchFooterHint({ message }: { message: string | null }) {
  const textRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const text = textRef.current;
    const layer = text?.parentElement;
    const footer = layer?.parentElement;
    const summary = footer?.querySelector(".result-summary");
    const actions = footer?.querySelector(".result-actions");
    if (!message || !text || !layer || !summary || !actions) return;

    const fit = () => {
      const origin = layer.getBoundingClientRect();
      const stats = summary.getBoundingClientRect();
      const buttons = actions.getBoundingClientRect();
      const centerY = (buttons.top + buttons.bottom) / 2;
      const line = text.getBoundingClientRect();
      const gap = buttons.left - stats.right;
      // Only use existing space on the same row. A mobile summary may have
      // display: contents; it then has no box alongside the controls.
      const fits = stats.width > 0 && buttons.width > 0
        && centerY >= stats.top && centerY <= stats.bottom
        && line.width + 16 <= gap
        && line.height <= buttons.height;
      text.style.left = `${stats.right - origin.left + gap / 2}px`;
      text.style.top = `${centerY - origin.top}px`;
      text.style.visibility = fits ? "visible" : "hidden";
    };

    const observer = new ResizeObserver(fit);
    for (const element of [layer, summary, actions, text]) observer.observe(element);
    fit();
    return () => {
      observer.disconnect();
      text.style.visibility = "hidden";
    };
  }, [message]);

  return <div className="operation-reminder" aria-live="polite">
    {message && <span ref={textRef}>{message}</span>}
  </div>;
}
