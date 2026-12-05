"""Collect dated RSS and Atom links for completed Vancouver calendar weeks."""

import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

DATA = Path(__file__).resolve().parents[1] / "_data" / "digest"
ZONE = ZoneInfo("America/Vancouver")
ATOM = "{http://www.w3.org/2005/Atom}"
RSS1 = "{http://purl.org/rss/1.0/}"
DC_DATE = "{http://purl.org/dc/elements/1.1/}date"


def configured_sources(feeds, favorites):
    categories = {item["href"]: group["name"] for group in favorites for item in group["items"]}
    sources = []
    for feed in feeds:
        if "favorite" in feed:
            category = categories.get(feed["favorite"])
            if category is None:
                continue
            feed = {**feed, "category": category}
        sources.append(feed)
    return sources


def article_url(value, base):
    if not value:
        return None
    url = urlsplit(urljoin(base, value.strip()))
    if url.scheme not in ("http", "https") or not url.hostname or url.username or url.password:
        return None
    query = [(k, v) for k, v in parse_qsl(url.query, keep_blank_values=True) if not k.lower().startswith("utm_")]
    return urlunsplit((url.scheme, url.netloc.lower(), url.path, urlencode(query), ""))


def read_feed(xml, source):
    root = ET.fromstring(xml)
    rss_namespace = ""
    if root.tag == ATOM + "feed":
        entries = root.findall(ATOM + "entry")
    elif root.tag == "rss" and root.find("channel") is not None:
        entries = root.findall("channel/item")
    elif root.tag == "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}RDF" and root.find(RSS1 + "channel") is not None:
        rss_namespace = RSS1
        entries = root.findall(RSS1 + "item")
    else:
        raise ValueError("Unrecognized feed format")

    items = []
    for entry in entries:
        if entry.tag == ATOM + "entry":
            title = entry.findtext(ATOM + "title")
            href = next((link.get("href") for link in entry.findall(ATOM + "link") if link.get("rel", "alternate") == "alternate"), None)
            when = entry.findtext(ATOM + "published") or entry.findtext(ATOM + "updated")
        else:
            title = entry.findtext(rss_namespace + "title")
            href = entry.findtext(rss_namespace + "link")
            when = entry.findtext("pubDate") or entry.findtext(DC_DATE)
        if not title or not when:
            continue
        try:
            url = article_url(href, source["feed"])
            try:
                published = datetime.fromisoformat(when.strip().replace("Z", "+00:00"))
            except ValueError:
                published = parsedate_to_datetime(when)
        except (TypeError, ValueError, OverflowError):
            continue
        if not url or not published or published.tzinfo is None:
            continue
        items.append({
            "title": " ".join(title.split()), "url": url, "source": source["name"], "category": source["category"],
            "published": published.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        })
    if entries and not items:
        raise ValueError("Feed has entries but none have a usable title, link and date")
    return items


def fetch_feed(source):
    result = subprocess.run(
        ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--connect-timeout", "8", "--max-time", "30",
         "--retry", "1", "--max-filesize", "16777216", source["feed"]],
        stdout=subprocess.PIPE, check=True,
    )
    return read_feed(result.stdout, source)


def collect(sources, archive_path, today, fetch=fetch_feed):
    # Revisit the previous edition too, to catch delayed or temporarily unavailable feeds.
    this_monday = today - timedelta(days=today.weekday())
    starts = [this_monday - timedelta(weeks=n) for n in (2, 1)]
    by_source = {}
    # Preserve source order when two feeds publish the same link.
    with ThreadPoolExecutor(max_workers=8) as pool:
        pending = [(source["name"], pool.submit(fetch, source)) for source in sources]
        for name, future in pending:
            try:
                by_source[name] = future.result()
            except (subprocess.CalledProcessError, ET.ParseError, ValueError) as exc:
                print(f"{name}: {exc}", file=sys.stderr)
    if not by_source:
        raise RuntimeError("All feeds failed. The archive was preserved.")

    archive = json.loads(archive_path.read_text()) if archive_path.exists() else {}
    known_weeks = {item["url"]: key for key, edition in archive.items() for item in edition["items"]}
    for start in starts:
        year, week, _ = start.isocalendar()
        key = f"{year}-W{week:02}"
        previous = archive.get(key, {"items": []})
        items = {item["url"]: item for item in previous["items"]}
        end = start + timedelta(weeks=1)
        for articles in by_source.values():
            for article in articles:
                local_day = datetime.fromisoformat(article["published"].replace("Z", "+00:00")).astimezone(ZONE).date()
                url = article["url"]
                if start <= local_day < end and known_weeks.get(url, key) == key:
                    items[url] = article
                    known_weeks[url] = key
        edition = {
            "start": start.isoformat(),
            "missingSources": [s["name"] for s in sources if s["name"] not in by_source],
            "items": sorted(items.values(), key=lambda item: (item["published"], item["url"]), reverse=True),
        }
        archive[key] = edition
        print(f"{key}: {len(items)} articles")

    content = json.dumps(archive, ensure_ascii=False, indent=2) + "\n"
    if not archive_path.exists() or archive_path.read_text() != content:
        temporary = archive_path.with_suffix(".tmp")
        temporary.write_text(content)
        temporary.replace(archive_path)


if __name__ == "__main__":
    feeds = json.loads((DATA / "sources.json").read_text())
    favorites = json.loads((DATA.parent / "site-settings.json").read_text())["favorites"]
    collect(configured_sources(feeds, favorites), DATA / "archive.json", datetime.now(ZONE).date())
