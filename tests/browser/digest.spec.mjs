import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";

const archive = JSON.parse(await readFile(new URL("../../_data/digest/archive.json", import.meta.url), "utf8"));
const editions = Object.entries(archive).sort(([a], [b]) => b.localeCompare(a));

for (const [width, prefix] of [
  [390, "/ko"],
  [1280, ""],
]) {
  test(`Weekly Digest navigation and filtering at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
    await page.route("**/*", (route) => (new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort()));
    await page.goto(`${prefix}/resources/`);
    const articles = page.locator(".digest-list .article-title");
    const updateTime = page.locator(".edition-meta time");
    await expect(updateTime).toHaveAttribute("datetime", editions[0][1].updatedAt);
    await expect(updateTime).toBeVisible();
    const updated = new Intl.DateTimeFormat(prefix ? "ko" : "en", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Vancouver" });
    await expect(updateTime.locator("..")).toHaveText(
      `${prefix ? "마지막 업데이트" : "Last updated"} ${updated.format(new Date(editions[0][1].updatedAt))}`
    );
    await expect(articles).toHaveCount(editions[0][1].items.length);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await test.info().attach(`digest-${width}`, { body: await page.screenshot(), contentType: "image/png" });
    const [key, edition] = editions.findLast(([, week]) => new Set(week.items.map((item) => item.category)).size > 1);
    const [year, week] = key.split("-W");
    const path = `/resources/digest/${year}/week-${week}/`;
    await page.locator(".week-picker summary").click();
    await page.locator(`.week-picker a[href="${prefix}${path}"]`).click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    await expect(updateTime).toHaveAttribute("datetime", edition.updatedAt);
    await expect(page.locator(".language-option:not(.is-active)")).toHaveAttribute("href", (prefix ? "" : "/ko") + path);
    const category = edition.items[0].category;
    const button = page.locator(`button[data-category="${category}"]`);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    const visible = page.locator(".digest-list li:visible a");
    expect(await visible.evaluateAll((links) => links.map((link) => link.href))).toEqual(
      edition.items.filter((item) => item.category === category).map((item) => item.url)
    );
    await page.locator('button[data-category=""]').click();
    await expect(visible).toHaveCount(edition.items.length);
    await page.locator(`.resource-tabs a[href="${prefix}/resources/favorites/"]`).click();
    await expect(page.locator(".resources-favorites")).toBeVisible();
    const info = page.locator(`.resource-tabs a[href="${prefix}/resources/useful-info/"]`);
    if (await info.count()) {
      await info.click();
      await expect(page.locator("[data-useful-info]")).toBeVisible();
    }
    const rss = await page.request.get("/resources/digest/rss.xml");
    expect(rss.ok()).toBe(true);
    expect(await rss.text()).toContain("<rss ");
  });
}
