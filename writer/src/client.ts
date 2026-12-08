import {
  MAX_PINNED_POSTS,
  PIN_LIMIT_MESSAGE,
  documentCollection,
  documentLanguage,
  documentTranslationKey,
  translationDraft,
  profileMetadata,
  renderPost,
  type Draft,
  type PostDocument,
  type ContentCollection,
} from "./model";
import { collectionEditor } from "./collection-editor";
import { previewBody, safeImage } from "./rich-content";
import { siteManager } from "./site-manager";
import { richEditor } from "./rich-editor";
import { IMAGE_LIMIT } from "./media-limits";
import { slugify } from "../../shared/slug";
import { configureCollection, contentLabels, element } from "./workspace-ui";
import { mediaManager } from "./media-manager";
import "../../astro/public/assets/styles/global.css";
import "./style.css";
import editor from "./editor.html?raw";

if (!document.getElementById("workspace")) document.body.insertAdjacentHTML("afterbegin", editor);
const library = element("library");
const libraryToggle = element<HTMLButtonElement>("library-toggle");
const libraryPreference = "writer.library-collapsed";
function setLibraryCollapsed(collapsed: boolean) {
  library.hidden = collapsed;
  libraryToggle.setAttribute("aria-expanded", String(!collapsed));
  libraryToggle.title = collapsed ? "목록 펼치기" : "목록 접기";
  libraryToggle.setAttribute("aria-label", libraryToggle.title);
}
setLibraryCollapsed(sessionStorage.getItem(libraryPreference) === "true");
libraryToggle.addEventListener("click", () => {
  setLibraryCollapsed(!library.hidden);
  sessionStorage.setItem(libraryPreference, String(library.hidden));
});
const apiBase = document.querySelector<HTMLMetaElement>('meta[name="writer-api"]')?.content ?? "";
const loginNonceKey = "writer.login-nonce";
const sessionKey = "writer.session";
const resumeKey = "writer.resume";
const returned = new URLSearchParams(location.hash.slice(1));
if (apiBase && returned.has("session")) {
  const candidate = returned.get("session") ?? "";
  const nonce = sessionStorage.getItem(loginNonceKey);
  if (nonce && returned.get("state") === nonce && /^[a-f0-9]{64}$/.test(candidate)) sessionStorage.setItem(sessionKey, candidate);
  sessionStorage.removeItem(loginNonceKey);
  history.replaceState(null, "", location.pathname);
}
let sessionToken = apiBase ? (sessionStorage.getItem(sessionKey) ?? "") : "";
const mediaUrls = new Map<string, Promise<string>>();

const title = element<HTMLInputElement>("title");
const author = element<HTMLInputElement>("book-author");
const projectLink = element<HTMLInputElement>("project-link");
const description = element<HTMLInputElement>("description");
const body = element<HTMLTextAreaElement>("body");
const category = element<HTMLSelectElement>("category");
const tags = element<HTMLInputElement>("tags");
const pinned = element<HTMLInputElement>("pinned");
const date = element<HTMLInputElement>("date");
const language = element<HTMLSelectElement>("content-language");
const translation = element<HTMLInputElement>("translation-key");
const languageFilter = element<HTMLSelectElement>("language-filter");
const slug = element<HTMLInputElement>("slug");
let csrf = "";
let current: Draft | null = null;
let dirty = false;
let conflict = false;
let locked = false;
let switching = false;
let checkingPinFor: string | null = null;
let saveFlight: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout>;
let drafts: {
  id: string;
  title: string;
  sourcePath: string | null;
  language?: string;
  updated: string;
  version: number;
  trashedAt?: string | null;
  published?: boolean;
}[] = [];
let posts: { path: string; sha: string; language: string; published?: boolean; pinned?: boolean }[] | null = null;
let showingPosts = false;
let showingTrash = false;
let listRevision = 0;
let selectedCollection: ContentCollection = "blog";

class ApiError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message);
  }
}
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json");
  if (csrf) headers.set("X-CSRF-Token", csrf);
  if (sessionToken) headers.set("Authorization", `Bearer ${sessionToken}`);
  const result = await fetch(`${apiBase}${path}`, { ...init, headers, credentials: apiBase ? "omit" : "same-origin" });
  const data = await result.json().catch(() => {
    throw new ApiError("서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.", result.status);
  });
  if (!result.ok) throw new ApiError(data.error ?? "요청을 처리하지 못했습니다.", result.status);
  return data as T;
}
const manager = siteManager(api, leave, selectCollection);
const composer = richEditor({
  onChange: scheduleSave,
  onComposition: (active) => {
    clearTimeout(timer);
    if (active) status("작성 중…");
  },
  upload: attach,
  imageSrc,
  report,
});
const details = collectionEditor(scheduleSave);
const attachments = mediaManager({
  api,
  current: () => current,
  isLocked: () => locked,
  lock: setLocked,
  save,
  accept: (draft) => {
    current = draft;
    status("미사용 첨부 이미지를 삭제했습니다.");
  },
  imageSrc,
  release: (source) => {
    void mediaUrls.get(source)?.then((url) => URL.revokeObjectURL(url));
    mediaUrls.delete(source);
  },
  report,
});

async function selectCollection(kind: ContentCollection): Promise<boolean> {
  if (switching) return false;
  if (selectedCollection === kind) return true;
  switching = true;
  listRevision++;
  const menus = ["posts", "books", "projects", "about", "categories", "favorites"].map((item) => element<HTMLButtonElement>(`manage-${item}`));
  menus.forEach((button) => {
    button.disabled = true;
  });
  try {
    const result = await api<{ drafts: typeof drafts }>(`/api/drafts?collection=${kind}`);
    const existingAbout = result.drafts.find((draft) => draft.sourcePath === "_pages/about.md");
    const aboutDraft =
      kind === "about"
        ? existingAbout
          ? await api<Draft>(`/api/drafts/${existingAbout.id}`)
          : await api<Draft>("/api/posts/open", { method: "POST", body: JSON.stringify({ path: "_pages/about.md" }) })
        : null;
    selectedCollection = kind;
    current = null;
    dirty = false;
    conflict = false;
    clearTimeout(timer);
    drafts = result.drafts;
    posts = null;
    showingPosts = false;
    showingTrash = false;
    element("trash-tab").setAttribute("aria-pressed", "false");
    element<HTMLInputElement>("search").value = "";
    element("draft-tab").setAttribute("aria-pressed", "true");
    element("post-tab").setAttribute("aria-pressed", "false");
    element("editor").hidden = true;
    element("empty").hidden = false;
    configureCollection(kind, { category, description });
    details.load(kind, {});
    if (aboutDraft) showDraft(aboutDraft);
    renderList();
    status(aboutDraft ? "모든 변경사항 저장됨" : "연결됨");
    return true;
  } catch (error) {
    report(error);
    return false;
  } finally {
    switching = false;
    menus.forEach((button) => {
      button.disabled = false;
    });
  }
}
async function imageSrc(source: string): Promise<string> {
  if (source.startsWith("/assets/")) return `https://0xnefertt.github.io${source}`;
  if (!source.startsWith("/api/media/")) return source;
  if (!mediaUrls.has(source))
    mediaUrls.set(
      source,
      fetch(`${apiBase}${source}`, {
        headers: sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {},
        credentials: apiBase ? "omit" : "same-origin",
      }).then(async (response) => {
        if (!response.ok) throw new Error("이미지를 불러오지 못했습니다.");
        return URL.createObjectURL(await response.blob());
      })
    );
  return mediaUrls.get(source)!;
}

function status(value: string) {
  element("save-status").textContent = value;
}
function notice(message: string) {
  const target = element("notice");
  target.textContent = message;
  target.hidden = false;
}
function report(error: unknown) {
  const message = error instanceof Error ? error.message : "요청을 처리하지 못했습니다.";
  if (error instanceof ApiError && error.status === 409) conflict = true;
  status(element("editor").hidden ? message : "저장 확인 필요");
  notice(message);
}
function read(): PostDocument {
  const doc = current!.document;
  if (selectedCollection === "projects") {
    const metadata = details.read(doc.metadata);
    if (projectLink.value.trim()) metadata.redirect = projectLink.value.trim();
    else delete metadata.redirect;
    return {
      ...doc,
      metadata,
      title: title.value,
      description: description.value,
      slug: doc.slug || (title.value.trim() ? `${slugify(title.value).replace(/^-|-$/g, "") || "project"}-${current!.id.slice(0, 8)}` : ""),
    };
  }
  const metadata: Record<string, unknown> = { ...details.read(doc.metadata), lang: language.value };
  if (selectedCollection === "books") {
    if (author.value.trim()) metadata.author = author.value.trim();
    else delete metadata.author;
  }
  if (selectedCollection === "blog") {
    if (pinned.checked) metadata.pinned = true;
    else delete metadata.pinned;
  }
  if (translation.value.trim()) metadata.translation_key = translation.value.trim();
  else delete metadata.translation_key;
  return {
    ...current!.document,
    collection: selectedCollection,
    metadata,
    title: title.value,
    description: description.value,
    body: composer.getBody(),
    category: selectedCollection === "blog" ? category.value : "",
    date: date.value,
    slug: slug.value,
    tags: tags.value
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
  };
}
function setLocked(value: boolean) {
  locked = value;
  composer.setLocked(value);
  details.setLocked(value);
  attachments.setLocked(value);
  for (const id of [
    "save",
    "publish",
    "unpublish",
    "delete-draft",
    "attach",
    "source-attach",
    "cover-attach",
    "new-post",
    "logout",
    "add-translation",
    "about-en",
    "about-ko",
  ])
    element<HTMLButtonElement>(id).disabled = value;
  element<HTMLButtonElement>("publish").disabled = value || (checkingPinFor !== null && checkingPinFor === current?.id);
  element<HTMLButtonElement>("add-translation").disabled = value || !current?.document.sourcePath;
  for (const field of [title, author, projectLink, description, body, category, tags, pinned, date, slug, language, translation])
    field.disabled = value;
  element<HTMLSelectElement>("category-parent").disabled = value;
  if (current?.document.sourcePath) {
    slug.disabled = true;
    language.disabled = value || selectedCollection !== "blog";
    date.disabled = true;
  }
}
function showDraft(value: Draft) {
  clearTimeout(timer);
  current = value;
  dirty = false;
  conflict = false;
  const doc = value.document;
  selectedCollection = documentCollection(doc);
  configureCollection(selectedCollection, { category, description });
  details.load(selectedCollection, doc.metadata);
  language.value = documentLanguage(doc);
  translation.value = documentTranslationKey(doc);
  language.disabled = locked || (Boolean(doc.sourcePath) && selectedCollection !== "blog");
  translation.disabled = false;
  element("add-translation").hidden = !doc.sourcePath || selectedCollection === "about";
  element<HTMLButtonElement>("add-translation").disabled = !doc.sourcePath;
  title.value = doc.title;
  description.value = doc.description;
  author.value = String(doc.metadata.author ?? "");
  if (selectedCollection === "projects") {
    projectLink.value = String(doc.metadata.redirect ?? "");
    element("rich-note").hidden = true;
  } else {
    composer.load(doc.body);
  }
  date.value = doc.date;
  checkingPinFor = null;
  element<HTMLButtonElement>("publish").disabled = locked;
  pinned.disabled = locked;
  pinned.checked = doc.metadata.pinned === true;
  tags.value = doc.tags.join(", ");
  slug.value = doc.slug;
  if (selectedCollection === "blog" && ![...category.options].some((item) => item.value === doc.category))
    category.add(new Option(doc.category, doc.category));
  category.value = doc.category;
  element("editor").hidden = false;
  manager.refreshCategories();
  slug.required = !doc.sourcePath;
  element("slug-label").textContent = slug.required ? "글 주소 *" : "글 주소";
  date.required = selectedCollection === "blog" && !doc.sourcePath;
  element("date-label").textContent = date.required ? "날짜 *" : "날짜";
  slug.disabled = Boolean(doc.sourcePath);
  date.disabled = Boolean(doc.sourcePath);
  category.disabled = false;
  element("empty").hidden = true;
  element("editor").hidden = false;
  element("notice").hidden = true;
  element("document-state").textContent = doc.sourcePath ? (doc.metadata.draft === true ? "발행 취소됨" : "발행본 편집 중") : "비공개 초안";
  element("unpublish").hidden = !doc.sourcePath || selectedCollection === "about" || doc.metadata.draft === true;
  element("publish").textContent = doc.sourcePath && doc.metadata.draft === true ? "다시 발행" : "발행하기";
  attachments.changed();
  status("모든 변경사항 저장됨");
  view(false);
  updatePreview();
  renderList();
}
async function save(): Promise<void> {
  if (saveFlight) {
    await saveFlight;
    if (dirty) return save();
    return;
  }
  if (!current || !dirty) return;
  if (conflict) throw new Error("다른 기기의 변경과 충돌했습니다. 먼저 내용을 내려받고 목록에서 초안을 다시 열어 주세요.");
  const snapshot = read();
  const id = current.id;
  const version = current.version;
  status("저장 중…");
  saveFlight = (async () => {
    const saved = await api<Draft>(`/api/drafts/${id}`, { method: "PUT", body: JSON.stringify({ document: snapshot, version }) });
    if (current?.id === id) {
      current = saved;
      details.acceptSaved(saved.document.metadata);
      dirty = JSON.stringify(read()) !== JSON.stringify(snapshot);
      status(dirty ? "저장 대기 중" : "모든 변경사항 저장됨");
    }
    const entry = drafts.find((item) => item.id === id);
    if (entry) {
      entry.title = snapshot.title;
      entry.language = documentLanguage(saved.document);
      entry.updated = saved.updated;
      renderList();
    }
  })();
  try {
    await saveFlight;
  } catch (error) {
    report(error);
    throw error;
  } finally {
    saveFlight = null;
  }
}
async function leave(): Promise<boolean> {
  if (locked) return false;
  if (conflict && dirty)
    return window.confirm("다른 기기의 변경과 충돌해 현재 내용이 저장되지 않았습니다. 내려받기로 내용을 보관한 뒤 이동하세요. 그래도 이동할까요?");
  try {
    await save();
    if (dirty) await save();
    return true;
  } catch {
    return false;
  }
}
function scheduleSave() {
  if (!current) return;
  dirty = true;
  status(composer.isComposing() ? "작성 중…" : "저장 대기 중");
  clearTimeout(timer);
  if (composer.isComposing()) return;
  timer = setTimeout(() => {
    void save().catch(() => {});
  }, 1500);
  updatePreview();
}
for (const input of [title, author, projectLink, description, body, category, tags, date, slug, language, translation])
  input.addEventListener("input", (event) => {
    if (event instanceof InputEvent && event.isComposing) {
      dirty = true;
      clearTimeout(timer);
      status("작성 중…");
      return;
    }
    scheduleSave();
  });
pinned.addEventListener("click", (event) => {
  if (!pinned.checked) {
    scheduleSave();
    return;
  }
  event.preventDefault();
  const draft = current;
  if (!draft || locked) return;
  checkingPinFor = draft.id;
  pinned.disabled = true;
  element<HTMLButtonElement>("publish").disabled = true;
  void (async () => {
    try {
      const result = await api<{ posts: NonNullable<typeof posts> }>("/api/posts?collection=blog");
      if (checkingPinFor !== draft.id || current?.id !== draft.id || locked || switching) return;
      const others = result.posts.filter((post) => post.published && post.pinned && post.path !== draft.document.sourcePath);
      if (others.length >= MAX_PINNED_POSTS) {
        window.alert(PIN_LIMIT_MESSAGE);
        return;
      }
      pinned.checked = true;
      scheduleSave();
    } catch (error) {
      if (current?.id === draft.id) report(error);
    } finally {
      if (checkingPinFor === draft.id) {
        checkingPinFor = null;
        pinned.disabled = locked;
        element<HTMLButtonElement>("publish").disabled = locked;
      }
    }
  })();
});
body.addEventListener("compositionstart", () => clearTimeout(timer));
body.addEventListener("compositionend", scheduleSave);
title.addEventListener("blur", () => {
  if (selectedCollection !== "projects" && !current?.document.sourcePath && !slug.value && title.value.trim()) {
    slug.value = slugify(title.value) || `${selectedCollection === "books" ? "book" : "post"}-${current!.id.slice(0, 8)}`;
    scheduleSave();
  }
});
window.addEventListener("beforeunload", (event) => {
  if (dirty || saveFlight || locked || manager.isDirty()) {
    event.preventDefault();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && dirty) void save().catch(() => {});
});
window.addEventListener("online", () => {
  if (dirty && !conflict) void save().catch(() => {});
});

function updateCoverThumbnail() {
  if (!current || selectedCollection === "blog") return;
  const metadata = details.read(current.document.metadata);
  const profile = profileMetadata(metadata);
  const image = element<HTMLImageElement>("cover-thumbnail");
  const label = element("cover-status");
  let source = String(selectedCollection === "about" ? (profile.image ?? "") : (metadata[selectedCollection === "books" ? "cover" : "img"] ?? ""));
  if (source.startsWith("assets/")) source = "/" + source;
  if (source && !source.includes("/")) source = "/assets/img/" + source;
  if (image.dataset.source === source && image.dataset.kind === selectedCollection) return;
  image.dataset.kind = selectedCollection;
  image.dataset.source = source;
  image.hidden = true;
  image.removeAttribute("src");
  if (!source) {
    label.textContent = "";
    return;
  }
  if (!safeImage(source)) {
    label.textContent = "이미지 주소를 확인하거나 첨부 버튼으로 다시 등록해 주세요.";
    return;
  }
  label.textContent = "이미지를 불러오는 중…";
  image.onload = () => {
    if (image.dataset.source === source) label.textContent = "";
  };
  image.onerror = () => {
    if (image.dataset.source === source) {
      image.hidden = true;
      label.textContent = "이미지를 불러올 수 없습니다. 주소를 확인하거나 다시 첨부해 주세요.";
    }
  };
  void imageSrc(source)
    .then((url) => {
      if (image.dataset.source === source) {
        image.src = url;
        image.hidden = false;
      }
    })
    .catch(() => {
      if (image.dataset.source === source) label.textContent = "이미지를 불러올 수 없습니다. 다시 첨부해 주세요.";
    });
}
function updatePreview() {
  if (!current || selectedCollection === "projects") return;
  element("word-count").textContent = `${composer.characters().toLocaleString()}자`;
  updateCoverThumbnail();
  if (element("preview-panel").hidden) return;
  element("preview-title").textContent = title.value || `제목 없는 ${contentLabels[selectedCollection]}`;
  const metadata = details.read(current.document.metadata);
  const profile = profileMetadata(metadata);
  if (selectedCollection === "about") element("preview-title").textContent = String(profile.name ?? manager.siteTitle());
  element("preview-date").textContent =
    selectedCollection === "blog"
      ? date.value
      : selectedCollection === "books"
        ? String(metadata.date || "발행 시 날짜가 저장됩니다.")
        : selectedCollection === "about"
          ? String(profile.location ?? "")
          : [metadata.category, metadata.status, metadata.period, metadata.role].filter(Boolean).join(" · ");
  const cover = element<HTMLImageElement>("preview-cover");
  cover.alt = selectedCollection === "about" ? "프로필 사진 미리보기" : "표지 미리보기";
  let image = String(selectedCollection === "about" ? (profile.image ?? "") : (metadata[selectedCollection === "books" ? "cover" : "img"] ?? ""));
  if (image.startsWith("assets/")) image = "/" + image;
  if (image && !image.includes("/")) image = "/assets/img/" + image;
  cover.hidden = selectedCollection === "blog" || !safeImage(image);
  cover.classList.toggle("preview-avatar", selectedCollection === "about");
  cover.classList.toggle("preview-avatar--square", selectedCollection === "about" && profile.image_circular !== true);
  cover.dataset.source = image;
  if (!cover.hidden)
    void imageSrc(image)
      .then((url) => {
        if (cover.dataset.source === image) cover.src = url;
      })
      .catch(() => {
        cover.hidden = true;
      });
  element("preview-bio").hidden = selectedCollection !== "about";
  element("preview-bio").textContent = String(profile.bio ?? "개발하며 배운 것, 캐나다에서의 일상, 관심 있는 것들을 기록합니다.");
  element("preview-tags").replaceChildren(
    ...tags.value
      .split(",")
      .filter((tag) => tag.trim())
      .map((tag) => {
        const span = document.createElement("span");
        span.textContent = `#${tag.trim()}`;
        return span;
      })
  );
  // Markdown is untrusted; raw scripts, event handlers, and unsafe links must never run.
  element("preview-body").replaceChildren(previewBody(composer.getBody()));
  for (const img of element("preview-body").querySelectorAll("img")) {
    const source = img.getAttribute("src") ?? "";
    if (source.startsWith("/api/media/")) img.removeAttribute("src");
    void imageSrc(source)
      .then((url) => {
        if (img.isConnected) img.src = url;
      })
      .catch(() => {
        img.alt = "이미지를 불러오지 못했습니다.";
      });
  }
}
function view(preview: boolean) {
  element("write-panel").hidden = preview || selectedCollection === "projects";
  element("source-attach").hidden = preview || !composer.isSource();
  element("preview-panel").hidden = !preview || selectedCollection === "projects";
  element("write-tab").setAttribute("aria-pressed", String(!preview && !composer.isSource()));
  element("source-tab").setAttribute("aria-pressed", String(!preview && composer.isSource()));
  element("preview-tab").setAttribute("aria-pressed", String(preview));
  if (preview) updatePreview();
}
element("write-tab").addEventListener("click", () => view(false));
element("source-tab").addEventListener("click", () => view(false));
element("preview-tab").addEventListener("click", () => view(true));
element("save").addEventListener("click", () => void save().catch(() => {}));
element("download").addEventListener("click", () => {
  if (!current) return;
  const doc = read();
  const content = renderPost(doc, new Map(), true);
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${selectedCollection === "blog" ? doc.date + "-" : ""}${doc.slug || "draft"}.md`;
  link.click();
  URL.revokeObjectURL(url);
  notice("본문을 내려받았습니다. 첨부 이미지는 비공개 초안에 보관됩니다.");
});

async function refreshDrafts() {
  const kind = selectedCollection;
  const trash = showingTrash;
  const revision = ++listRevision;
  let result: { drafts: typeof drafts };
  try {
    result = await api<{ drafts: typeof drafts }>(`/api/drafts?collection=${kind}${trash ? "&trash=1" : ""}`);
  } catch (error) {
    if (revision === listRevision && kind === selectedCollection && trash === showingTrash) throw error;
    return;
  }
  if (revision !== listRevision || kind !== selectedCollection || trash !== showingTrash) return;
  drafts = result.drafts;
  renderList();
}
function renderList() {
  element<HTMLInputElement>("search").placeholder = showingPosts ? `${contentLabels[selectedCollection]} 주소로 검색` : "제목으로 검색";
  const search = element<HTMLInputElement>("search").value.toLowerCase();
  const container = element("post-list");
  container.replaceChildren();
  const items = showingPosts
    ? (posts ?? []).map((post) => ({
        label: post.path.split("/").at(-1)!.replace(/\.md$/, ""),
        language: post.language,
        detail: `${post.language === "ko" ? "한국어" : "English"} · ${post.published === false ? "발행 취소 · " : ""}${post.path.split("/").slice(1, -1).join(" / ")}`,
        action: () => openPost(post.path),
        selected: current?.document.sourcePath === post.path,
      }))
    : drafts.map((draft) => ({
        label: draft.title || `제목 없는 ${contentLabels[selectedCollection]}`,
        language: draft.language,
        detail: [
          showingTrash && "복원",
          languageFilter.value === "all" && (draft.language === "ko" ? "한국어" : draft.language === "en" ? "English" : "언어 미지정"),
          draft.sourcePath && (draft.published === false ? "발행 취소" : "발행본"),
          new Date(draft.updated).toLocaleDateString("ko-KR"),
        ]
          .filter(Boolean)
          .join(" · "),
        action: () => (showingTrash ? restoreDraft(draft.id, draft.version) : openDraft(draft.id)),
        selected: current?.id === draft.id,
      }));
  for (const item of items.filter(
    (item) =>
      (languageFilter.value === "all" || item.language === languageFilter.value) && `${item.label} ${item.detail}`.toLowerCase().includes(search)
  )) {
    const button = document.createElement("button");
    button.className = "post-item";
    button.setAttribute("aria-current", String(item.selected));
    const label = document.createElement("strong");
    label.textContent = item.label;
    const detail = document.createElement("small");
    detail.textContent = item.detail;
    button.append(label, detail);
    button.addEventListener("click", () => void item.action().catch(report));
    container.append(button);
  }
  if (!container.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = search
      ? "검색 결과가 없습니다."
      : showingTrash
        ? "휴지통이 비어 있습니다."
        : showingPosts
          ? "불러온 글이 없습니다."
          : "아직 초안이 없습니다.";
    container.append(empty);
  }
}
async function openDraft(id: string) {
  if (switching) return;
  switching = true;
  try {
    if (!(await leave())) return;
    showDraft(await api<Draft>(`/api/drafts/${id}`));
  } finally {
    switching = false;
  }
}
async function restoreDraft(id: string, version: number) {
  if (switching || locked) return;
  switching = true;
  setLocked(true);
  try {
    const restored = await api<Draft>(`/api/drafts/${id}/restore`, { method: "POST", body: JSON.stringify({ version }) });
    showingTrash = false;
    element("trash-tab").setAttribute("aria-pressed", "false");
    element("draft-tab").setAttribute("aria-pressed", "true");
    showDraft(restored);
    await refreshDrafts();
    status("초안을 복원했습니다.");
  } finally {
    setLocked(false);
    switching = false;
  }
}
async function openPost(path: string) {
  if (switching) return;
  switching = true;
  try {
    if (!(await leave())) return;
    showDraft(await api<Draft>("/api/posts/open", { method: "POST", body: JSON.stringify({ path }) }));
    await refreshDrafts();
  } finally {
    switching = false;
  }
}
languageFilter.addEventListener("change", renderList);
language.addEventListener("change", () => {
  manager.refreshCategories();
});
for (const locale of ["en", "ko"])
  element(`about-${locale}`).addEventListener("click", () => void openPost(locale === "ko" ? "_pages/ko/about.md" : "_pages/about.md").catch(report));
element("add-translation").addEventListener(
  "click",
  () =>
    void (async () => {
      if (!current?.document.sourcePath || switching || locked) return;
      switching = true;
      try {
        if (!(await leave())) return;
        const document = translationDraft(read());
        const target = documentLanguage(document);
        showDraft(await api<Draft>("/api/drafts", { method: "POST", body: JSON.stringify({ document }) }));
        showingPosts = false;
        showingTrash = false;
        element("trash-tab").setAttribute("aria-pressed", "false");
        element("draft-tab").setAttribute("aria-pressed", "true");
        element("post-tab").setAttribute("aria-pressed", "false");
        await refreshDrafts();
        const locale = target === "ko" ? "한국어" : "English";
        notice(
          selectedCollection === "projects"
            ? `${locale} 프로젝트 초안을 만들었습니다. 제목과 한 줄 설명을 번역한 뒤 발행하세요.`
            : `${locale} 번역 초안을 만들었습니다. 원문 본문과 이미지를 가져왔습니다. 제목·요약·본문을 번역한 뒤 별도로 발행하세요.`
        );
        title.focus();
      } finally {
        switching = false;
      }
    })().catch(report)
);
element("search").addEventListener("input", renderList);
element("trash-tab").addEventListener(
  "click",
  () =>
    void (async () => {
      if (switching || locked) return;
      switching = true;
      try {
        if (!(await leave())) return;
        current = null;
        dirty = false;
        clearTimeout(timer);
        showingPosts = false;
        showingTrash = true;
        element("editor").hidden = true;
        element("empty").hidden = false;
        element("empty-heading").textContent = "휴지통";
        element("empty-description").textContent = "목록에서 초안을 클릭하면 본문과 첨부 이미지를 함께 복원합니다.";
        element("draft-tab").setAttribute("aria-pressed", "false");
        element("post-tab").setAttribute("aria-pressed", "false");
        element("trash-tab").setAttribute("aria-pressed", "true");
        await refreshDrafts();
      } finally {
        switching = false;
      }
    })().catch(report)
);
element("draft-tab").addEventListener("click", () => {
  showingPosts = false;
  showingTrash = false;
  element("trash-tab").setAttribute("aria-pressed", "false");
  element("draft-tab").setAttribute("aria-pressed", "true");
  element("post-tab").setAttribute("aria-pressed", "false");
  void refreshDrafts().catch(report);
});
element("post-tab").addEventListener("click", () => {
  const kind = selectedCollection;
  const revision = ++listRevision;
  showingPosts = true;
  showingTrash = false;
  element("trash-tab").setAttribute("aria-pressed", "false");
  element("draft-tab").setAttribute("aria-pressed", "false");
  element("post-tab").setAttribute("aria-pressed", "true");
  void (async () => {
    if (!posts) {
      status(`기존 ${contentLabels[selectedCollection]} 불러오는 중…`);
      let result: { posts: NonNullable<typeof posts> };
      try {
        result = await api<{ posts: NonNullable<typeof posts> }>(`/api/posts?collection=${kind}`);
      } catch (error) {
        if (revision === listRevision && kind === selectedCollection && showingPosts) throw error;
        return;
      }
      if (revision !== listRevision || kind !== selectedCollection || !showingPosts) return;
      posts = result.posts;
      status(`기존 ${selectedCollection === "projects" ? "프로젝트를" : contentLabels[selectedCollection] + "을"} 불러왔습니다`);
    }
    renderList();
  })().catch(report);
});
element("new-post").addEventListener(
  "click",
  () =>
    void (async () => {
      if (switching) return;
      if (selectedCollection === "blog" && !category.value) {
        status("카테고리를 추가한 뒤 새 글을 작성해 주세요.");
        return;
      }
      switching = true;
      try {
        if (!(await leave())) return;
        const today = new Date();
        const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
        const document: PostDocument = {
          collection: selectedCollection,
          title: "",
          description: "",
          date,
          slug: "",
          category: selectedCollection === "blog" ? category.value : "",
          tags: [],
          body: "",
          metadata: { lang: languageFilter.value === "ko" ? "ko" : "en" },
          sourcePath: null,
          sourceSha: null,
        };
        showDraft(await api<Draft>("/api/drafts", { method: "POST", body: JSON.stringify({ document }) }));
        showingPosts = false;
        showingTrash = false;
        element("trash-tab").setAttribute("aria-pressed", "false");
        element("draft-tab").setAttribute("aria-pressed", "true");
        element("post-tab").setAttribute("aria-pressed", "false");
        await refreshDrafts();
        view(false);
        title.focus();
      } finally {
        switching = false;
      }
    })().catch(report)
);

async function attach(input: File | File[], target: "body" | "cover" | "img" | "profile.image" = "body") {
  if (!current || locked) return;
  const files = Array.isArray(input) ? input : [input];
  if (files.length > 2) throw new Error("한 번에 이미지를 두 장까지 선택해 주세요.");
  if (files.some((file) => !/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > IMAGE_LIMIT))
    throw new Error(`${IMAGE_LIMIT / 1024 / 1024}MB 이하의 PNG, JPG, WebP, GIF 이미지를 선택해 주세요.`);
  setLocked(true);
  status("이미지 저장 중…");
  try {
    await save();
    const images = [];
    for (const file of files) {
      const result = await api<{ url: string }>(`/api/drafts/${current.id}/media`, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      });
      images.push({ src: result.url, alt: file.name.replace(/[\[\]\\\n]/g, "") });
    }
    if (images.length === 2) composer.insertImagePair(images);
    else if (target === "body") composer.insertImage(images[0].src, images[0].alt);
    else details.setImage(target, images[0].src);
    scheduleSave();
    await save();
  } finally {
    attachments.changed();
    setLocked(false);
  }
}
element("attach").addEventListener("click", () => element<HTMLInputElement>("image-file").click());
element("source-attach").addEventListener("click", () => element<HTMLInputElement>("image-file").click());
element("cover-attach").addEventListener("click", () => element<HTMLInputElement>("cover-image-file").click());
element("cover-image-file").addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.files?.[0])
    void attach(input.files[0], selectedCollection === "books" ? "cover" : selectedCollection === "about" ? "profile.image" : "img").catch(report);
  input.value = "";
});
element("image-file").addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.files?.length) void attach(Array.from(input.files)).catch(report);
  input.value = "";
});
body.addEventListener("paste", (event) => {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (files.length) {
    event.preventDefault();
    void attach(files).catch(report);
  }
});
body.addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
});
body.addEventListener("drop", (event) => {
  if (event.dataTransfer?.files.length) {
    event.preventDefault();
    void attach(Array.from(event.dataTransfer.files)).catch(report);
  }
});
const dialog = element<HTMLDialogElement>("publish-dialog");
const deleteDialog = element<HTMLDialogElement>("delete-dialog");
const unpublishDialog = element<HTMLDialogElement>("unpublish-dialog");
let pendingUnpublishId: string | null = null;
element("unpublish").addEventListener("click", () => {
  if (!current?.document.sourcePath || locked || switching || selectedCollection === "about") return;
  pendingUnpublishId = current.id;
  unpublishDialog.returnValue = "";
  unpublishDialog.showModal();
});
unpublishDialog.addEventListener("close", () => {
  const id = pendingUnpublishId;
  pendingUnpublishId = null;
  if (unpublishDialog.returnValue !== "unpublish" || !id || current?.id !== id || locked) return;
  void (async () => {
    setLocked(true);
    try {
      await save();
      if (dirty) await save();
      status("발행 취소 중…");
      const result = await api<{ draft: Draft; workflowUrl: string }>(`/api/drafts/${id}/unpublish`, {
        method: "POST",
        body: JSON.stringify({ version: current!.version }),
      });
      showDraft(result.draft);
      posts = null;
      notice("발행을 취소했습니다. 배포가 끝나면 사이트에서 숨겨집니다. ");
      const link = document.createElement("a");
      link.href = result.workflowUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "배포 상태 확인";
      element("notice").append(link);
      showingPosts = false;
      showingTrash = false;
      element("post-tab").setAttribute("aria-pressed", "false");
      element("draft-tab").setAttribute("aria-pressed", "true");
      element("trash-tab").setAttribute("aria-pressed", "false");
      await refreshDrafts();
      status("발행 취소 완료 · 사이트 반영 대기");
    } finally {
      setLocked(false);
    }
  })().catch(report);
});
let pendingTrashId: string | null = null;
element("delete-draft").addEventListener("click", () => {
  if (!current || locked || switching) return;
  pendingTrashId = current.id;
  element("delete-draft-title").textContent = current.document.title || "제목 없는 초안";
  deleteDialog.returnValue = "";
  deleteDialog.showModal();
});
deleteDialog.addEventListener("close", () => {
  const id = pendingTrashId;
  pendingTrashId = null;
  if (deleteDialog.returnValue !== "trash" || !id || current?.id !== id || locked) return;
  void (async () => {
    setLocked(true);
    try {
      await save();
      if (dirty) await save();
      await api(`/api/drafts/${id}`, { method: "DELETE", body: JSON.stringify({ version: current!.version }) });
      current = null;
      dirty = false;
      clearTimeout(timer);
      element("editor").hidden = true;
      element("empty").hidden = false;
      configureCollection(selectedCollection, { category, description });
      showingPosts = false;
      showingTrash = false;
      element("draft-tab").setAttribute("aria-pressed", "true");
      element("post-tab").setAttribute("aria-pressed", "false");
      element("trash-tab").setAttribute("aria-pressed", "false");
      await refreshDrafts();
      status("초안을 휴지통으로 옮겼습니다. 휴지통에서 복원할 수 있습니다.");
    } finally {
      setLocked(false);
    }
  })().catch(report);
});
element("publish").addEventListener("click", () => {
  if (selectedCollection === "projects" && (!title.reportValidity() || !projectLink.reportValidity())) return;
  dialog.returnValue = "";
  dialog.showModal();
});
dialog.addEventListener("close", () => {
  if (dialog.returnValue !== "publish" || !current || locked) return;
  const draftId = current.id;
  void (async () => {
    setLocked(true);
    try {
      await save();
      if (dirty) await save();
      status("발행 중…");
      const result = await api<{ draft: Draft; workflowUrl: string }>(`/api/drafts/${draftId}/publish`, {
        method: "POST",
        body: JSON.stringify({ version: current!.version }),
      });
      showDraft(result.draft);
      posts = null;
      notice(
        selectedCollection === "about"
          ? "소개와 프로필을 발행했습니다. 소개 페이지에 반영되는 중입니다. "
          : `${
              selectedCollection === "projects" ? "프로젝트를" : contentLabels[selectedCollection] + "을"
            } 발행했습니다. 사이트에 반영되는 중입니다. `
      );
      const link = document.createElement("a");
      link.href = result.workflowUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "배포 상태 확인";
      element("notice").append(link);
      showingPosts = false;
      showingTrash = false;
      element("trash-tab").setAttribute("aria-pressed", "false");
      element("draft-tab").setAttribute("aria-pressed", "true");
      element("post-tab").setAttribute("aria-pressed", "false");
      await refreshDrafts();
      status("발행 완료 · 사이트 반영 대기");
    } catch (error) {
      if (error instanceof ApiError && error.message === PIN_LIMIT_MESSAGE) window.alert(PIN_LIMIT_MESSAGE);
      throw error;
    } finally {
      setLocked(false);
    }
  })().catch(report);
});
element("logout").addEventListener(
  "click",
  () =>
    void (async () => {
      if (!manager.canLogout() || !(await leave())) return;
      await api("/api/logout", { method: "POST" });
      sessionStorage.removeItem(sessionKey);
      if (apiBase) window.localStorage.removeItem(resumeKey);
      sessionToken = "";
      current = null;
      dirty = false;
      location.reload();
    })().catch(report)
);

function openSiteLogin(resume = false) {
  const nonce = crypto.randomUUID();
  sessionStorage.setItem(loginNonceKey, nonce);
  const params = new URLSearchParams({ editor: "site", client_state: nonce });
  if (resume) {
    params.set("resume", "1");
    location.replace(`${apiBase}/auth/login?${params}`);
  } else {
    location.href = `${apiBase}/auth/login?${params}`;
  }
}

async function start() {
  const link = element<HTMLAnchorElement>("login-link");
  link.href = `${apiBase}/auth/login`;
  try {
    const session = await api<{ csrf: string }>("/api/session");
    csrf = session.csrf;
  } catch (error) {
    if (apiBase && error instanceof ApiError && error.status === 401) {
      sessionStorage.removeItem(sessionKey);
      if (window.localStorage.getItem(resumeKey)) {
        window.localStorage.removeItem(resumeKey);
        openSiteLogin(true);
        return;
      }
    }
    document.querySelector<HTMLElement>(".writer-header")!.hidden = true;
    element("login-screen").hidden = false;
    const login = new URLSearchParams(location.search).get("login");
    const message = element("login-message");
    if (login) {
      message.textContent = login === "owner-only" ? "사이트 소유자 계정으로 로그인해 주세요." : "로그인을 완료하지 못했습니다. 다시 시도해 주세요.";
      history.replaceState(null, "", location.pathname);
    }
    if (!(error instanceof ApiError) || error.status !== 401) {
      message.textContent = error instanceof Error ? error.message : "서버에 연결할 수 없습니다.";
      if (error instanceof ApiError && error.status === 503) link.hidden = true;
    }
    return;
  }
  if (apiBase) window.localStorage.setItem(resumeKey, "1");
  element("workspace").hidden = false;
  element("admin-nav").hidden = false;
  element("logout").hidden = false;
  status("연결됨");
  await refreshDrafts().catch(report);
  void manager.load();
}
element("login-link").addEventListener("click", (event) => {
  if (!apiBase) return;
  event.preventDefault();
  openSiteLogin();
});
void start();
