import json
import runpy
import unittest
from datetime import date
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

    def test_week_boundary_retries_and_feed_outages(self):
        monday = date(2021, 1, 4)
        item = {"title": "A", "url": "https://example.com/a", "published": "2021-01-04T07:59:59Z",
                "source": source["name"], "category": source["category"]}
        other = {**source, "name": "Other"}

        def failed(_):
            raise ValueError("Unavailable")

        with TemporaryDirectory() as folder:
            path = Path(folder) / "archive.json"
            def collect(fetch):
                collector["collect"]([source, other], path, monday, fetch)
                return json.loads(path.read_text())

            def fetch(feed):
                return [item, item, {**item, "url": "https://example.com/b", "published": "2021-01-04T08:00:00Z"}] if feed == source else []

            result = collect(fetch)
            self.assertEqual(result["2020-W53"]["items"], [item])
            self.assertEqual(result["2020-W52"]["items"], [])
            self.assertEqual(result, collect(fetch))
            partial = collect(lambda feed: failed(feed) if feed == source else [])
            self.assertEqual(partial["2020-W53"]["items"], [item])
            self.assertEqual(partial["2020-W53"]["missingSources"], ["Example"])
            with self.assertRaises(RuntimeError):
                collect(failed)
            self.assertEqual(partial, json.loads(path.read_text()))
            self.assertEqual(result, collect(fetch))
            collector["collect"]([source], path, date(2021, 1, 11), lambda _: [{**item, "published": "2021-01-06T12:00:00Z"}])
            self.assertEqual(json.loads(path.read_text())["2021-W01"]["items"], [])
