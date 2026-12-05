import type { APIRoute } from "astro";
import { digestWeeks } from "../../../lib/digest";
import { escapeXml } from "../../../lib/xml";

export const GET: APIRoute = ({ site }) => {
  const items = digestWeeks.flatMap((week) => week.items).slice(0, 60);
  const rss = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0"><channel>',
    "<title>Weekly Digest</title>",
    `<link>${new URL("/resources/digest/", site).href}</link>`,
    "<description>Weekly links from technology blogs.</description>",
    ...items.map((item) =>
      [
        "<item>",
        `<title>${escapeXml(item.title)}</title>`,
        `<link>${escapeXml(item.url)}</link>`,
        `<guid>${escapeXml(item.url)}</guid>`,
        `<description>${escapeXml(item.source)}</description>`,
        `<category>${escapeXml(item.category)}</category>`,
        `<pubDate>${new Date(item.published).toUTCString()}</pubDate>`,
        "</item>",
      ].join("")
    ),
    "</channel></rss>",
  ].join("\n");
  return new Response(rss, { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } });
};
