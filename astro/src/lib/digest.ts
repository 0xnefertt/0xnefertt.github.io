import archive from "../../../_data/digest/archive.json";

interface DigestArticle {
  title: string;
  url: string;
  source: string;
  category: string;
  published: string;
}

interface Edition {
  start: string;
  updatedAt: string;
  missingSources: string[];
  items: DigestArticle[];
}

const editions: Record<string, Edition> = archive;
export const digestWeeks = Object.entries(editions)
  .map(([key, edition]) => {
    const [year, week] = key.split("-W");
    return { ...edition, year, week, path: `/resources/digest/${year}/week-${week}/` };
  })
  .sort((a, b) => b.start.localeCompare(a.start));

export type DigestWeek = (typeof digestWeeks)[number];
