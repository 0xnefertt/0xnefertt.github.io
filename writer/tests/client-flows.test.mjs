import { before, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { JSDOM } from "jsdom";

let markup,
  dom,
  scenario = 0;
const originalTimeout = globalThis.setTimeout;
const timers = new Set();
before(async () => {
  markup = await readFile("src/editor.html", "utf8");
  await mkdir(".test-build", { recursive: true });
  await build({
    entryPoints: ["src/client.ts"],
    outfile: ".test-build/client-flows.mjs",
    bundle: true,
    format: "esm",
    platform: "node",
    banner: { js: 'import {createRequire} from "node:module"; const require=createRequire(import.meta.url);' },
    plugins: [
      {
        name: "client-ui-fixture",
        setup(build) {
          build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" }));
          build.onResolve({ filter: /editor\.html\?raw$/ }, () => ({ path: "editor", namespace: "markup" }));
          build.onLoad({ filter: /.*/, namespace: "markup" }, () => ({ contents: `export default ${JSON.stringify(markup)}` }));
          build.onResolve({ filter: /^\.\/rich-editor$/ }, () => ({ path: "composer", namespace: "stub" }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `
        export function richEditor() {
          let body = '';
          return { load(value) {body=value}, getBody() {return body}, characters() {return body.length},
            isComposing() {return false}, isSource() {return false}, setLocked() {}, insertImage() {} };
        }`,
          }));
        },
      },
    ],
  });
});
afterEach(() => {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  globalThis.setTimeout = originalTimeout;
  dom?.window.close();
});
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup({ publishedNotices = [] } = {}) {
  dom = new JSDOM(markup, { url: "http://localhost/", pretendToBeVisual: true });
  for (const key of [
    "window",
    "document",
    "location",
    "history",
    "sessionStorage",
    "Option",
    "InputEvent",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLDetailsElement",
  ]) {
    Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true });
  }
  globalThis.setTimeout = (...args) => {
    const timer = originalTimeout(...args);
    timers.add(timer);
    return timer;
  };
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.HTMLDialogElement.prototype.close = function (value) {
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent(new dom.window.Event("close"));
  };
  const drafts = new Map(),
    media = new Map(),
    calls = [];
  let pendingSave,
    pendingList,
    pendingDrafts,
    id = 0;
  const response = (value) => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input, "http://localhost");
    const payload = init.body && !url.pathname.endsWith("/media") ? JSON.parse(init.body) : null;
    calls.push({ path: url.pathname, collection: url.searchParams.get("collection"), method: init.method ?? "GET", payload });
    if (url.pathname === "/api/session") return response({ csrf: "fixture" });
    if (url.pathname === "/api/site-settings")
      return response({
        settings: {
          categories: [
            {
              name: "Notes",
              name_ko: "기록",
              slug: "study-log",
              children: [
                { name: "Development", name_ko: "개발", slug: "dev" },
                { name: "English", name_ko: "영어", slug: "english" },
                { name: "Career", name_ko: "커리어", slug: "career" },
              ],
            },
          ],
          favorites: [],
        },
        sha: "fixture",
        usage: {},
      });
    if (url.pathname === "/api/posts/open" && payload.path.includes("about.md")) {
      const draft = {
        id: `draft-${++id}`,
        version: 1,
        updated: new Date().toISOString(),
        document: {
          collection: "about",
          title: "About",
          description: "About profile",
          date: "",
          slug: "about",
          category: "",
          tags: [],
          body: "## Introduction\n\nThe main introduction stays editable.",
          sourcePath: payload.path,
          sourceSha: "fixture",
          metadata: {
            lang: "en",
            subtitle: "Legacy subtitle",
            profile: { name: "Original name", bio: "Short bio", location: "Vancouver", more_info: "<p>Legacy extra information</p>" },
          },
        },
      };
      drafts.set(draft.id, draft);
      return response(draft);
    }
    if (url.pathname === "/api/posts") {
      const kind = url.searchParams.get("collection");
      if (pendingList?.kind === kind) await pendingList.promise;
      return response({
        posts: [
          ...(kind === "blog" ? publishedNotices : []),
          {
            path: kind === "books" ? "_books/book.md" : "_posts/study-log/post.md",
            sha: "fixture",
            title: kind === "books" ? "book title" : "post title",
            language: "en",
            published: true,
            contentHash: "original",
          },
        ],
      });
    }
    if (url.pathname === "/api/drafts" && !payload) {
      if (pendingDrafts?.kind === url.searchParams.get("collection")) await pendingDrafts.promise;
      return response({
        drafts: [...drafts.values()]
          .filter((d) => d.document.collection === url.searchParams.get("collection"))
          .filter((d) => Boolean(d.trashedAt) === (url.searchParams.get("trash") === "1"))
          .map((d) => ({
            id: d.id,
            title: d.document.title,
            language: d.document.metadata.lang,
            sourcePath: d.document.sourcePath,
            sourceSha: d.document.sourceSha,
            published: Boolean(d.document.sourcePath) && d.document.metadata.draft !== true,
            trashedAt: d.trashedAt,
            updated: d.updated,
            version: d.version,
          })),
      });
    }
    if (url.pathname === "/api/drafts") {
      const draft = { id: `draft-${++id}`, version: 1, updated: new Date().toISOString(), document: payload.document };
      drafts.set(draft.id, draft);
      return response(draft);
    }
    if (url.pathname.endsWith("/media")) {
      const draftId = url.pathname.split("/")[3];
      if ((init.method ?? "GET") === "GET")
        return response({
          media: [...media.values()]
            .filter((file) => file.draftId === draftId)
            .map((file) => ({
              ...file,
              used: JSON.stringify(drafts.get(draftId).document).includes(file.url),
            })),
        });
      const image = {
        id: "12345678-1234-1234-1234-123456789012",
        url: "/api/media/12345678-1234-1234-1234-123456789012",
        mime: "image/png",
        size: 1024,
        draftId,
      };
      media.set(image.id, image);
      return response({ url: image.url });
    }
    const draft = drafts.get(url.pathname.split("/")[3]);
    if (init.method === "DELETE" && url.pathname.includes("/media/")) {
      media.delete(url.pathname.split("/").at(-1));
      draft.version++;
      return response({ draft });
    }
    if (url.pathname.endsWith("/unpublish")) {
      draft.document = { ...draft.document, metadata: { ...draft.document.metadata, draft: true } };
      draft.version++;
      return response({ draft, workflowUrl: "https://example.com/build" });
    }
    if (init.method === "DELETE") {
      draft.trashedAt = new Date().toISOString();
      draft.version++;
      return response({ id: draft.id, trashedAt: draft.trashedAt });
    }
    if (url.pathname.endsWith("/restore")) {
      draft.trashedAt = null;
      draft.version++;
      return response(draft);
    }
    if (init.method === "PUT") {
      if (pendingSave) {
        const wait = pendingSave;
        pendingSave = null;
        await wait.promise;
      }
      draft.document = payload.document;
      draft.version++;
      return response(draft);
    }
    if (url.pathname.endsWith("/publish")) return response({ draft, workflowUrl: "https://example.com/build" });
    return response(draft);
  };
  await import(`../.test-build/client-flows.mjs?scenario=${scenario++}`);
  await settle();
  const click = async (id) => {
    document.getElementById(id).click();
    await settle();
  };
  const edit = (id, value) => {
    const input = document.getElementById(id);
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  return {
    calls,
    drafts,
    media,
    click,
    edit,
    holdList(kind) {
      pendingList = { kind, ...deferred() };
      return pendingList;
    },
    holdSave() {
      pendingSave = deferred();
      return pendingSave;
    },
    holdDrafts(kind) {
      pendingDrafts = { kind, ...deferred() };
      return pendingDrafts;
    },
  };
}

test("late published-list responses cannot replace another collection's library", async () => {
  const ui = await setup();
  const wait = ui.holdList("blog");
  await ui.click("post-tab");
  await ui.click("manage-books");
  wait.resolve();
  await settle();
  await ui.click("post-tab");
  assert.match(document.getElementById("post-list").textContent, /book/);
  assert.doesNotMatch(document.getElementById("post-list").textContent, /post\.md|study-log/);
  assert.ok(ui.calls.some((call) => call.path === "/api/posts" && call.collection === "books"));
});

test("notice selection alerts at capacity, then saves and clears the flag when a slot opens", async () => {
  const publishedNotices = Array.from({ length: 5 }, (_, n) => ({ path: `notice-${n}`, published: true, pinned: true }));
  const ui = await setup({ publishedNotices });
  const messages = [];
  window.alert = (message) => messages.push(message);
  await ui.click("new-post");
  await ui.click("pinned");
  assert.deepEqual(messages, ["더 이상 고정글을 게시할 수 없다."]);
  assert.equal(document.getElementById("pinned").checked, false);
  publishedNotices.pop();
  await ui.click("pinned");
  await ui.click("save");
  assert.equal(ui.drafts.get("draft-1").document.metadata.pinned, true);
  await ui.click("pinned");
  await ui.click("save");
  assert.equal(ui.drafts.get("draft-1").document.metadata.pinned, undefined);
});

test("late draft-list responses cannot replace another collection's library", async () => {
  const ui = await setup();
  await ui.click("new-post");
  ui.edit("title", "Blog draft");
  await ui.click("save");
  const wait = ui.holdDrafts("blog");
  await ui.click("draft-tab");
  await ui.click("manage-books");
  wait.resolve();
  await settle();
  assert.equal(document.getElementById("workspace").dataset.collection, "books");
  assert.doesNotMatch(document.getElementById("post-list").textContent, /Blog draft/);
});

test("publication locks the selected document before saving and reopening then cancelling cannot publish again", async () => {
  const ui = await setup();
  await ui.click("new-post");
  ui.edit("title", "Updated title");
  const wait = ui.holdSave();
  await ui.click("publish");
  const dialog = document.getElementById("publish-dialog");
  dialog.close("publish");
  await settle();
  assert.equal(document.getElementById("publish").disabled, true);
  await ui.click("manage-books");
  assert.equal(document.getElementById("workspace").dataset.collection, "blog");
  assert.equal(ui.calls.filter((call) => call.path.endsWith("/publish")).length, 0);
  wait.resolve();
  await settle();
  const published = ui.calls.filter((call) => call.path.endsWith("/publish"));
  assert.equal(published.length, 1);
  assert.equal(published[0].path, "/api/drafts/draft-1/publish");
  await ui.click("publish");
  assert.equal(dialog.returnValue, "");
  dialog.close();
  await settle();
  assert.equal(ui.calls.filter((call) => call.path.endsWith("/publish")).length, 1);
});

test("clearing an explicit translation key and changing a draft language survive saving and update library filters", async () => {
  const ui = await setup();
  await ui.click("new-post");
  ui.edit("translation-key", "custom-pair");
  await ui.click("save");
  assert.equal(ui.drafts.get("draft-1").document.metadata.translation_key, "custom-pair");
  ui.edit("translation-key", "");
  ui.edit("content-language", "ko");
  await ui.click("save");
  assert.ok(!("translation_key" in ui.drafts.get("draft-1").document.metadata));
  const filter = document.getElementById("language-filter");
  filter.value = "ko";
  filter.dispatchEvent(new dom.window.Event("change"));
  assert.equal(document.querySelectorAll("#post-list .post-item").length, 1);
  filter.value = "en";
  filter.dispatchEvent(new dom.window.Event("change"));
  assert.equal(document.querySelectorAll("#post-list .post-item").length, 0);
});

test("project details save and publish while retaining legacy data across collection switches", async () => {
  const ui = await setup();
  await ui.click("manage-projects");
  const filter = document.getElementById("language-filter");
  filter.value = "ko";
  await ui.click("new-post");
  const visibleInputs = () =>
    [...document.querySelectorAll("#editor input, #editor select, #editor textarea")]
      .filter((field) => !field.closest("[hidden]"))
      .map((field) => field.id);
  assert.deepEqual(visibleInputs(), [
    "title",
    "project-link",
    "description",
    "metadata-stack",
    "metadata-lessons",
    "metadata-review",
    "metadata-highlights",
  ]);
  const link = document.getElementById("project-link");
  ui.edit("title", "새 프로젝트");
  await ui.click("publish");
  assert.equal(link.validity.valueMissing, true);
  assert.equal(document.getElementById("publish-dialog").open, false);
  ui.edit("project-link", "https://example.com/one");
  ui.edit("description", "첫 번째 설명");
  await ui.click("save");
  const first = ui.drafts.get("draft-1");
  assert.equal(first.document.metadata.lang, "ko");
  assert.match(first.document.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.equal(first.document.metadata.redirect, "https://example.com/one");
  assert.equal(first.document.body, "");
  first.document.body = "## Legacy body";
  Object.assign(first.document.metadata, { img: "assets/img/cover.jpg", stack: ["Astro"], importance: 1 });
  await ui.click("manage-books");
  await ui.click("new-post");
  assert.ok(visibleInputs().includes("metadata-cover"));
  assert.equal(document.getElementById("write-panel").hidden, false);
  await ui.click("manage-projects");
  document.querySelector("#post-list button.post-item").click();
  await settle();
  assert.deepEqual(visibleInputs(), [
    "title",
    "project-link",
    "description",
    "metadata-stack",
    "metadata-lessons",
    "metadata-review",
    "metadata-highlights",
  ]);
  assert.equal(link.value, "https://example.com/one");
  assert.equal(document.getElementById("metadata-stack").value, "Astro");
  ui.edit("metadata-stack", "Astro, Cloudflare Workers");
  ui.edit("metadata-review", "다음 프로젝트에도 적용할 계획이다.");
  ui.edit("metadata-lessons", "첫 번째 교훈\n두 번째 교훈");
  ui.edit("metadata-highlights", "배포 시간을 줄였다.");
  ui.edit("description", "새 설명");
  ui.edit("project-link", "https://example.com/two");
  await ui.click("publish");
  document.getElementById("publish-dialog").close("publish");
  await settle();
  assert.ok(ui.calls.some((call) => call.path === "/api/drafts/draft-1/publish"));
  assert.equal(first.document.body, "## Legacy body");
  assert.equal(first.document.description, "새 설명");
  assert.equal(first.document.metadata.redirect, "https://example.com/two");
  assert.equal(first.document.metadata.importance, 1);
  assert.deepEqual(first.document.metadata.stack, ["Astro", "Cloudflare Workers"]);
  assert.deepEqual(first.document.metadata.lessons, ["첫 번째 교훈", "두 번째 교훈"]);
  assert.deepEqual(first.document.metadata.highlights, ["배포 시간을 줄였다."]);
  assert.equal(first.document.metadata.review, "다음 프로젝트에도 적용할 계획이다.");
  assert.equal(first.document.metadata.img, "assets/img/cover.jpg");
});

test("a custom book publication date survives saving and reopening without restoring removed inputs", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  ui.edit("title", "Book review");
  ui.edit("book-author", "Paul Graham");
  ui.edit("metadata-date", "2024-11-20");
  await ui.click("save");
  assert.equal(ui.drafts.get("draft-1").document.metadata.date, "2024-11-20");
  document.querySelector("#post-list button.post-item").click();
  await settle();
  assert.equal(document.getElementById("metadata-date").value, "2024-11-20");
  assert.equal(document.getElementById("book-author").value, "Paul Graham");
  ui.edit("book-author", "");
  assert.equal(document.getElementById("metadata-categories"), null);
  ui.edit("metadata-date", "");
  await ui.click("save");
  assert.ok(!("date" in ui.drafts.get("draft-1").document.metadata));
  assert.ok(!("author" in ui.drafts.get("draft-1").document.metadata));
});

test("cover thumbnails appear while writing, report failures, and can be cleared after saving", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  assert.equal(document.getElementById("cover-status").textContent, "");
  ui.edit("metadata-cover", "assets/img/cover.jpg");
  await settle();
  const thumbnail = document.getElementById("cover-thumbnail");
  assert.equal(thumbnail.src, "https://0xnefertt.github.io/assets/img/cover.jpg");
  assert.equal(thumbnail.hidden, false);
  assert.equal(document.getElementById("preview-panel").hidden, true);
  thumbnail.dispatchEvent(new dom.window.Event("load"));
  assert.equal(document.getElementById("cover-status").textContent, "");
  await ui.click("save");
  ui.edit("metadata-cover", "");
  await ui.click("save");
  assert.ok(!("cover" in ui.drafts.get("draft-1").document.metadata));
  assert.equal(thumbnail.hidden, true);
  ui.edit("metadata-cover", "https://example.com/missing.jpg");
  await settle();
  thumbnail.dispatchEvent(new dom.window.Event("error"));
  assert.equal(thumbnail.hidden, true);
  assert.match(document.getElementById("cover-status").textContent, /불러올 수 없습니다/);
});

test("draft trash confirmation resets on cancel and restores the same saved document", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  ui.edit("title", "Saved review");
  await ui.click("delete-draft");
  document.getElementById("delete-dialog").close("trash");
  await settle();
  assert.ok(ui.drafts.get("draft-1").trashedAt);
  assert.equal(document.getElementById("editor").hidden, true);
  await ui.click("trash-tab");
  assert.match(document.getElementById("post-list").textContent, /Saved review.*복원/s);
  document.querySelector("#post-list .post-item").click();
  await settle();
  assert.ok(ui.drafts.get("draft-1").trashedAt);
  document.querySelector('#post-list button[aria-label="Saved review 복원"]').click();
  await settle();
  assert.equal(document.getElementById("draft-tab").getAttribute("aria-pressed"), "true");
  assert.equal(ui.drafts.get("draft-1").trashedAt, null);
  assert.equal(document.getElementById("title").value, "Saved review");
  assert.equal(document.getElementById("editor").hidden, false);
  await ui.click("delete-draft");
  assert.equal(document.getElementById("delete-dialog").returnValue, "");
  document.getElementById("delete-dialog").close();
  await settle();
  assert.equal(ui.calls.filter((call) => call.method === "DELETE").length, 1);
});

test("book cover uploads accept 5 MiB, save the preview reference, and reject larger files before upload", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  const input = document.getElementById("cover-image-file");
  const select = async (size) => {
    const file = new dom.window.File([new Uint8Array(size)], "cover.png", { type: "image/png" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();
  };
  await select(5 * 1024 * 1024);
  assert.equal(ui.calls.filter((call) => call.method === "POST" && call.path.endsWith("/media")).length, 1);
  assert.equal(ui.drafts.get("draft-1").document.metadata.cover, "/api/media/12345678-1234-1234-1234-123456789012");
  await ui.click("preview-tab");
  assert.equal(document.getElementById("preview-cover").hidden, false);
  assert.equal(document.getElementById("preview-cover").dataset.source, ui.drafts.get("draft-1").document.metadata.cover);
  await select(5 * 1024 * 1024 + 1);
  assert.equal(ui.calls.filter((call) => call.method === "POST" && call.path.endsWith("/media")).length, 1);
  assert.match(document.body.textContent, /5MB 이하/);
});

test("adding another language retains the original book body, image positions and cover in the saved draft and preview", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  const original = ui.drafts.get("draft-1");
  const originalBody =
    '## 한국어 기록\n\n![첫 사진](/assets/img/photo.png)\n\n중간 문단\n\n<img src="https://example.com/second.png" alt="두 번째 사진">';
  original.document = {
    ...original.document,
    title: "원문",
    slug: "original",
    body: originalBody,
    metadata: { lang: "ko", cover: "/assets/img/cover.png" },
    sourcePath: "_books/ko/original.md",
    sourceSha: "fixture",
  };
  document.querySelector("#post-list .post-item").click();
  await settle();
  await ui.click("add-translation");
  const translated = ui.drafts.get("draft-2").document;
  assert.equal(translated.body, originalBody);
  assert.equal(translated.metadata.cover, original.document.metadata.cover);
  assert.equal(translated.metadata.lang, "en");
  assert.equal(translated.metadata.translation_key, "original");
  assert.equal(translated.sourcePath, null);
  assert.equal(translated.title, "");
  assert.equal(original.document.body, originalBody);
  assert.equal(ui.calls.filter((call) => call.method === "POST" && call.path.endsWith("/media")).length, 0);
  await ui.click("preview-tab");
  const images = [...document.querySelectorAll("#preview-body img")].map((img) => img.getAttribute("src"));
  assert.deepEqual(images, ["https://0xnefertt.github.io/assets/img/photo.png", "https://example.com/second.png"]);
  assert.equal(document.getElementById("preview-cover").dataset.source, "/assets/img/cover.png");
  assert.match(document.body.textContent, /원문 본문과 이미지를 가져왔습니다/);
});

test("about editing and preview omit removed fields while saves retain legacy metadata and the main introduction", async () => {
  const ui = await setup();
  await ui.click("manage-about");
  assert.equal(document.getElementById("metadata-subtitle"), null);
  assert.equal(document.getElementById("metadata-profile-more_info"), null);
  ui.edit("metadata-profile-name", "Updated name");
  await ui.click("save");
  const saved = ui.drafts.get("draft-1").document;
  assert.equal(saved.metadata.profile.name, "Updated name");
  assert.equal(saved.metadata.subtitle, "Legacy subtitle");
  assert.equal(saved.metadata.profile.more_info, "<p>Legacy extra information</p>");
  assert.equal(saved.body, "## Introduction\n\nThe main introduction stays editable.");
  await ui.click("preview-tab");
  assert.match(document.getElementById("preview-panel").textContent, /Updated name.*Short bio.*The main introduction stays editable/s);
  assert.doesNotMatch(document.getElementById("preview-panel").textContent, /Legacy subtitle|Legacy extra information/);
});

test("blog drafts save one child category path and keep its parent selection through language changes and reopening", async () => {
  const ui = await setup();
  await ui.click("new-post");
  assert.equal(ui.drafts.get("draft-1").document.category, "study-log/dev");
  const child = document.getElementById("category");
  assert.equal(document.getElementById("category-parent").value, "study-log");
  assert.ok(![...child.options].some((option) => option.value === "study-log"));
  ui.edit("category", "study-log/career");
  await ui.click("save");
  assert.equal(ui.drafts.get("draft-1").document.category, "study-log/career");
  ui.edit("content-language", "ko");
  document.getElementById("content-language").dispatchEvent(new dom.window.Event("change"));
  await ui.click("save");
  assert.equal(child.selectedOptions[0].textContent, "커리어");
  assert.equal(document.getElementById("category-parent").value, "study-log");
  document.querySelector("#post-list .post-item").click();
  await settle();
  assert.equal(child.value, "study-log/career");
});

test("unpublish confirmation resets on cancel, keeps the working copy and exposes republishing", async () => {
  const ui = await setup();
  await ui.click("new-post");
  const working = ui.drafts.get("draft-1");
  working.document.sourcePath = "_posts/en/study-log/dev/2026-01-01-existing.md";
  working.document.sourceSha = "fixture";
  document.querySelector("#post-list button").click();
  await settle();
  assert.equal(document.getElementById("unpublish").hidden, false);
  await ui.click("unpublish");
  document.getElementById("unpublish-dialog").close("cancel");
  await settle();
  assert.equal(ui.calls.filter((call) => call.path.endsWith("/unpublish")).length, 0);
  await ui.click("unpublish");
  document.getElementById("unpublish-dialog").close("unpublish");
  await settle();
  assert.equal(ui.calls.filter((call) => call.path.endsWith("/unpublish")).length, 1);
  assert.equal(working.document.metadata.draft, true);
  assert.equal(document.getElementById("unpublish").hidden, true);
  assert.equal(document.getElementById("publish").textContent, "다시 발행");
  assert.match(document.getElementById("document-state").textContent, /발행 취소/);
  assert.ok(document.querySelector('#notice a[href="https://example.com/build"]'));
  assert.equal(working.trashedAt, undefined);
});

test("attachment management protects used covers and deletes unused images only after confirmation with the saved revision", async () => {
  const ui = await setup();
  await ui.click("manage-books");
  await ui.click("new-post");
  const file = {
    id: "12345678-1234-1234-1234-123456789012",
    url: "/api/media/12345678-1234-1234-1234-123456789012",
    draftId: "draft-1",
    mime: "image/png",
    size: 1024,
  };
  ui.media.set(file.id, file);
  ui.edit("metadata-cover", file.url);
  await ui.click("media-refresh");
  assert.match(document.getElementById("media-count").textContent, /1\/20/);
  assert.equal(document.querySelector("#media-list button").disabled, true);
  ui.edit("metadata-cover", "");
  await ui.click("media-refresh");
  assert.equal(document.querySelector("#media-list button").disabled, false);
  document.querySelector("#media-list button").click();
  document.getElementById("media-delete-dialog").close("cancel");
  await settle();
  assert.equal(ui.media.size, 1);
  const expectedVersion = ui.drafts.get("draft-1").version;
  document.querySelector("#media-list button").click();
  document.getElementById("media-delete-dialog").close("delete");
  await settle();
  assert.equal(ui.media.size, 0);
  const deletion = ui.calls.find((call) => call.method === "DELETE" && call.path.includes("/media/"));
  assert.equal(deletion.payload.version, expectedVersion);
  assert.equal(ui.drafts.get("draft-1").version, expectedVersion + 1);
  assert.equal(document.getElementById("media-manager").hidden, true);
});
