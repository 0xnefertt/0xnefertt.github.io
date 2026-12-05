import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseFragment } from "parse5";

const { parse: parseYaml } = createRequire(new URL("../writer/package.json", import.meta.url))("yaml");

function textContent(node) {
  return node.nodeName === "#text" ? node.value : (node.childNodes || []).map(textContent).join("");
}

const root = path.resolve("astro/dist");
async function contentFiles(folder, extension) {
  return (
    await Promise.all(
      (await fs.readdir(folder, { withFileTypes: true })).map((entry) => {
        const file = path.join(folder, entry.name);
        return entry.isDirectory() ? contentFiles(file, extension) : entry.name.endsWith(extension) ? [file] : [];
      })
    )
  ).flat();
}
const sourceTitles = { en: [], ko: [] };
for (const file of await contentFiles("_posts", ".md")) {
  const source = await fs.readFile(file, "utf8");
  const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  assert.ok(frontmatter, `Missing post frontmatter: ${file}`);
  const metadata = parseYaml(frontmatter[1]);
  if (metadata.draft === true) continue;
  // Match shared/content-language.ts, including older posts without explicit language.
  const folderLocale = file.replaceAll(path.sep, "/").match(/^_posts\/(en|ko)\//)?.[1];
  const locale =
    metadata.lang === "en" || metadata.lang === "ko"
      ? metadata.lang
      : (folderLocale ?? (/[가-힣]/.test(`${metadata.title ?? ""} ${source.slice(frontmatter[0].length)}`) ? "ko" : "en"));
  sourceTitles[locale].push(metadata.title);
}
for (const locale of ["en", "ko"]) {
  const prefix = locale === "ko" ? "ko/" : "";
  for (const page of [
    "",
    "about/",
    "blog/",
    "blog/search/",
    "books/",
    "projects/",
    "privacy/",
    "resources/",
    "resources/digest/",
    "resources/favorites/",
  ]) {
    const html = await fs.readFile(path.join(root, prefix, page, "index.html"), "utf8");
    assert.ok(html.includes(`<html lang="${locale}">`), `${prefix}${page} has the wrong HTML language`);
    assert.ok(!html.includes("site-language"), "The URL must control language independently of stored preferences");
    assert.ok(html.includes(`href="/${prefix}rss.xml"`), "Footer RSS must use the current language");
    assert.ok(html.includes('href="/admin/"'), "Both languages must use one admin page");
    assert.ok(html.includes(`href="/${prefix}about/"`), "About navigation must open the localized introduction page");
    const navigation = html.match(/<nav[^>]+id="primary-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(navigation?.includes(`href="/${prefix}resources/"`), "Primary navigation must include localized Resources");
    for (const match of navigation.matchAll(/<a\b[^>]*href="([^"]+)"/g)) {
      const href = new URL(match[1], "https://0xnefertt.github.io");
      if (href.pathname.includes("/blog/category/"))
        await fs.access(path.join(root, decodeURIComponent(href.pathname).replace(/^\//, ""), "index.html"));
    }
    const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1];
    assert.ok(footer?.includes(`href="/${prefix}resources/"`), "Footer Resources must use the current language");
    assert.ok(footer?.includes('href="/sitemap.xml"'), "Both languages must link to the shared XML sitemap");
    const footerLabels = [...footer.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((match) => textContent(parseFragment(match[1])).trim());
    assert.deepEqual(
      footerLabels,
      ["Privacy", "Sitemap", "RSS", "Email", "GitHub", "X", "Resources", "Login", "EN", "KR"].filter((label) => footerLabels.includes(label)),
      "Footer links must keep the requested order"
    );
    if (page === "") {
      assert.ok(!html.includes("data-useful-info") && !html.includes("data-favorite-disclosure"), "Homepage resource panels must move to Resources");
    }
    if (page.startsWith("resources/")) {
      if (page === "resources/favorites/") assert.ok(html.includes('class="resources-favorites"'), "Favorites must display the saved links");
      else assert.ok(html.includes('id="digest-heading"'), "Resources must open the weekly digest");
      assert.ok(!html.includes("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"), "Resources must stay ad-free");
    }
    if (page === "about/") {
      assert.ok(html.includes('class="about-page"') && html.includes('class="about-photo"'), "About must render the introduction and profile photo");
      assert.ok(!html.includes('class="post-list"') && !html.includes('class="feed-more"'), "About must not render the blog feed");
      assert.ok(
        html.includes(`href="https://0xnefertt.github.io/${prefix === "" ? "ko/" : ""}about/"`),
        "About must link to its translated counterpart"
      );
    }
  }
  const posts = JSON.parse(await fs.readFile(path.join(root, prefix, "blog/search-index.json"), "utf8"));
  assert.deepEqual(
    posts.map((post) => post.title).sort(),
    sourceTitles[locale].sort(),
    `${locale}: search must contain every published source post exactly once; check for content loader ID collisions`
  );
  for (const post of posts.filter((post) => !post.external)) {
    assert.ok(post.href.startsWith(`/${prefix}blog/`), `Search leaked a different language: ${post.href}`);
    const html = await fs.readFile(path.join(root, decodeURIComponent(post.href), "index.html"), "utf8");
    assert.ok(html.includes(`<html lang="${locale}">`), "Article language differs from search index");
  }
  const rss = await fs.readFile(path.join(root, prefix, "rss.xml"), "utf8");
  assert.ok(rss.includes(`<language>${locale}</language>`));
  for (const match of rss.matchAll(/<guid[^>]*>([^<]+)<\/guid>/g)) {
    assert.ok(new URL(match[1]).pathname.startsWith(`/${prefix}blog/`), "RSS leaked a different language");
  }
  console.log(`[verify-locales] ${locale}: ${posts.length} searchable posts; localized pages, navigation and RSS OK`);
}
for (const file of await contentFiles(root, ".html")) {
  const html = await fs.readFile(file, "utf8");
  const relative = path.relative(root, file).replaceAll(path.sep, "/");
  if (relative === "google00ac8e9b5e2f863a.html") {
    assert.equal(html.trim(), `google-site-verification: ${relative}`, "Google verification must retain its original payload");
    continue;
  }
  if (/http-equiv="refresh"|name="robots" content="noindex, nofollow"/.test(html)) continue;
  const expected = relative.startsWith("ko/") ? "ko" : "en";
  assert.ok(html.includes(`<html lang="${expected}">`), `Wrong page language: ${relative}`);
  for (const alternate of html.matchAll(/<link rel="alternate" hreflang="(en|ko)" href="([^"]+)"/g)) {
    const url = new URL(alternate[2]);
    await fs.access(path.join(root, decodeURIComponent(url.pathname), "index.html"));
    assert.equal(url.pathname.startsWith("/ko/"), alternate[1] === "ko", "hreflang points to the wrong language");
  }
}
console.log("[verify-locales] All generated page languages and translation alternatives OK");
