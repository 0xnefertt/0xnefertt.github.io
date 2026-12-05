import json
import runpy
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

collector = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/collect-digest.py"))
source = {"name": "Example", "category": "Engineering", "feed": "https://example.com/feed.xml"}


class DigestTests(unittest.TestCase):
    def test_favorite_feeds_follow_resource_groups(self):
        linked = {"name": "Publisher", "favorite": "https://example.com/blog", "feed": "https://example.com/feed"}
        favorites = [{"name": "Reading", "items": [{"href": linked["favorite"], "title": "A new bookmark label"}]}]
        configured = collector["configured_sources"]
        self.assertEqual(configured([source, linked], favorites), [source, {**linked, "category": "Reading"}])
        self.assertEqual(configured([source, linked], []), [source])

    def test_rss_one_uses_the_article_link_and_dublin_core_date(self):
        xml = b'''<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
        xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <channel rdf:about="https://example.com/feed"/><item rdf:about="https://example.com/post">
        <title>A &amp; B</title><link>https://example.com/post</link><dc:date>2026-11-19T00:00:00Z</dc:date>
        </item></rdf:RDF>'''
        items = collector["read_feed"](xml, source)
        self.assertEqual([(i["title"], i["url"], i["published"]) for i in items],
                         [("A & B", "https://example.com/post", "2026-11-19T00:00:00Z")])

    def test_rss_atom_dates_and_article_links(self):
        rss = b"""<rss><channel><item><title>A &amp; B</title><link>/post?utm_medium=rss&amp;v=1#comments</link>
        <pubDate>Sun, 03 Jan 2027 17:00:00 -0800</pubDate></item></channel></rss>"""
        atom = b"""<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>A &amp; B</title>
        <link rel="self" href="/feed/1"/><link href="/post?v=1"/>
        <published>2027-01-04T01:00:00Z</published><updated>2027-01-06T13:00:00Z</updated></entry></feed>"""
        items = collector["read_feed"](rss, source)
        self.assertEqual(items, collector["read_feed"](atom, source))
        self.assertEqual(items[0]["url"], "https://example.com/post?v=1")
        self.assertEqual(items[0]["published"], "2027-01-04T01:00:00Z")
        self.assertEqual(items[0]["title"], "A & B")

class DailyPublicationTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.archive = Path(folder.name) / "archive.json"
        self.pending = self.archive.with_name("pending.json")
        self.other = {**source, "name": "Other"}

    def article(self, slug, published):
        return {"title": slug, "url": f"https://example.com/{slug}", "published": published,
                "source": source["name"], "category": source["category"]}

    def run_at(self, when, items=(), failing=()):
        def fetch(feed):
            if feed["name"] in failing:
                raise ValueError("Unavailable")
            return items if feed == source else []

        collector["collect"]([source, self.other], self.archive, datetime.fromisoformat(when).replace(tzinfo=timezone.utc), fetch)

    def test_daily_buffer_rotating_feed_and_monday_cutoff(self):
        early = self.article("early", "2020-12-31T08:00:00Z")
        sunday = self.article("sunday", "2021-01-04T07:59:59Z")
        monday = self.article("monday", "2021-01-04T08:00:00Z")
        self.run_at("2020-12-31T16:17:00", [early, early])
        self.run_at("2021-01-02T16:17:00", [], failing=["Example"])
        self.assertFalse(self.archive.exists())
        self.assertEqual(json.loads(self.pending.read_text()), [early])

        self.run_at("2021-01-04T16:16:59", [sunday, monday])
        self.assertFalse(self.archive.exists())
        self.run_at("2021-01-04T16:17:00")
        published = json.loads(self.archive.read_text())
        self.assertEqual(published["2020-W53"]["items"], [sunday, early])
        self.assertEqual(published["2020-W53"]["updatedAt"], "2021-01-04T16:17:00Z")
        self.assertEqual(json.loads(self.pending.read_text()), [monday])

        original = self.archive.read_bytes()
        late = self.article("late", "2021-01-03T09:00:00Z")
        self.run_at("2021-01-04T18:00:00", [late])
        self.run_at("2021-01-08T16:17:00", [{**early, "published": monday["published"]}])
        self.assertEqual(original, self.archive.read_bytes())
        self.run_at("2021-01-11T16:17:00")
        updated = json.loads(self.archive.read_text())
        self.assertEqual(updated["2020-W53"]["items"], [sunday, late, early])
        self.assertEqual(updated["2020-W53"]["updatedAt"], "2021-01-11T16:17:00Z")
        self.assertEqual(updated["2021-W01"]["items"], [monday])
        self.assertEqual(updated["2020-W52"], published["2020-W52"])
        self.assertEqual(json.loads(self.pending.read_text()), [])
        self.run_at("2021-01-18T16:17:00")
        self.assertEqual(json.loads(self.archive.read_text())["2021-W01"], updated["2021-W01"])

    def test_total_outage_preserves_queue_and_missed_monday_catches_up(self):
        item = self.article("saved", "2020-12-31T08:00:00Z")
        self.run_at("2020-12-31T16:17:00", [item])
        with self.assertRaises(RuntimeError):
            self.run_at("2021-01-02T16:17:00", failing=["Example", "Other"])
        self.assertEqual(json.loads(self.pending.read_text()), [item])
        self.run_at("2021-01-12T16:17:00")
        self.assertFalse(self.archive.exists())
        self.run_at("2021-01-18T16:17:00", failing=["Example", "Other"])
        archive = json.loads(self.archive.read_text())
        self.assertEqual(archive["2020-W53"]["items"], [item])
        self.assertEqual(archive["2020-W53"]["missingSources"], ["Example", "Other"])
        self.assertEqual(json.loads(self.pending.read_text()), [])
