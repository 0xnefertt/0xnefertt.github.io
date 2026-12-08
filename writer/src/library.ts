export type LibraryTab = "draft" | "post" | "trash";

export interface DraftSummary {
  id: string;
  title: string;
  sourcePath: string | null;
  sourceSha: string | null;
  language: string;
  updated: string;
  version: number;
  trashedAt?: string | null;
  published: boolean;
  contentHash?: string;
}

export interface PostSummary {
  path: string;
  sha: string;
  title: string;
  language: string;
  published: boolean;
  pinned: boolean;
  contentHash: string;
}

export function changeLabel(post?: PostSummary, draft?: DraftSummary): string {
  if (!post || !draft) return "";
  if (draft.sourceSha && draft.sourceSha !== post.sha) return "원본 변경됨";
  return draft.contentHash && draft.contentHash !== post.contentHash ? "미발행 변경 있음" : "";
}

interface LibraryEntry {
  title: string;
  language: string;
  path?: string | null;
  draft?: DraftSummary;
  detail: string;
  change?: string;
}

export function libraryEntries(tab: LibraryTab, drafts: DraftSummary[], posts: PostSummary[] | null, trashedPaths: Set<string>): LibraryEntry[] {
  const byPath = new Map(drafts.filter((draft) => draft.sourcePath).map((draft) => [draft.sourcePath, draft]));
  const sources = new Map(posts?.map((post) => [post.path, post]));
  if (tab === "post")
    return (posts ?? [])
      .filter((post) => post.published)
      .map((post) => ({
        title: post.title,
        path: post.path,
        language: post.language,
        draft: byPath.get(post.path),
        detail: post.path
          .split("/")
          .slice(1, -1)
          .filter((folder) => folder !== "en" && folder !== "ko")
          .join(" / "),
        change: changeLabel(post, byPath.get(post.path)),
      }));

  const entries: LibraryEntry[] = [];
  for (const draft of drafts) {
    const source = draft.sourcePath ? sources.get(draft.sourcePath) : undefined;
    const orphan = Boolean(posts && draft.sourcePath && !source);
    if (tab === "draft" && !orphan && (source?.published ?? draft.published)) continue;
    const date = new Date((tab === "trash" && draft.trashedAt) || draft.updated).toLocaleDateString("ko-KR");
    const state = !draft.sourcePath ? "초안" : draft.published && tab === "trash" ? "발행 글의 수정본" : orphan ? "원본 확인 필요" : "발행 취소";
    entries.push({
      title: draft.title,
      path: draft.sourcePath,
      language: draft.language,
      draft,
      detail: tab === "trash" ? `${state} · 삭제일 ${date}` : [draft.sourcePath && state, date].filter(Boolean).join(" · "),
    });
  }
  if (tab === "draft") {
    for (const post of posts ?? []) {
      if (!post.published && !byPath.has(post.path) && !trashedPaths.has(post.path))
        entries.push({ title: post.title, path: post.path, language: post.language, detail: "발행 취소" });
    }
  }
  return entries;
}
