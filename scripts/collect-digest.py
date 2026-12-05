"""Collect RSS and Atom links daily and publish completed Vancouver weeks on Mondays."""

import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from datetime import datetime, time, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

DATA = Path(__file__).resolve().parents[1] / "_data" / "digest"
ZONE = ZoneInfo("America/Vancouver")
ATOM = "{http://www.w3.org/2005/Atom}"
RSS1 = "{http://purl.org/rss/1.0/}"
DC_DATE = "{http://purl.org/dc/elements/1.1/}date"
SUBSTACK_REQUEST = Lock()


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
    is_substack = (urlsplit(source["feed"]).hostname or "").endswith(".substack.com")
    headers = []
    if is_substack:
        headers = [
            "--user-agent", "WeeklyDigest/1.0 (+https://0xnefertt.github.io/resources/digest/)",
            "--header", "Accept: application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1",
        ]
    # These publications share one RSS service across their subdomains.
    with SUBSTACK_REQUEST if is_substack else nullcontext():
        result = subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--connect-timeout", "8", "--max-time", "30",
             "--retry", "1", "--max-filesize", "16777216", *headers, "--write-out",
             "%{onerror}%{stderr}HTTP %{response_code}, server=%header{server}, cf-mitigated=%header{cf-mitigated}, cf-ray=%header{cf-ray}",
             source["feed"]],
            capture_output=True,
        )
    if result.returncode:
        raise ValueError(" ".join(result.stderr.decode(errors="replace").splitlines()) or f"curl exited with status {result.returncode}")
    return read_feed(result.stdout, source)


def fetch_sources(sources, fetch):
    by_source = {}
    # Preserve source order when two feeds publish the same link.
    with ThreadPoolExecutor(max_workers=8) as pool:
        pending = [(source["name"], pool.submit(fetch, source)) for source in sources]
        for name, future in pending:
            try:
                by_source[name] = future.result()
            except (subprocess.CalledProcessError, ET.ParseError, ValueError) as exc:
                print(f"{name}: {exc}", file=sys.stderr)
    return by_source


def week_start(day):
    return day - timedelta(days=day.weekday())


def week_key(start):
    year, week, _ = start.isocalendar()
    return f"{year}-W{week:02}"


def published_at(item):
    return datetime.fromisoformat(item["published"].replace("Z", "+00:00")).astimezone(ZONE)


def write_json(path, data):
    content = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if not path.exists() or path.read_text() != content:
        temporary = path.with_suffix(".tmp")
        temporary.write_text(content)
        temporary.replace(path)


def publish_completed(archive, pending, monday, now, missing_sources):
    # Include queued weeks even if a previous Monday's workflow was missed.
    ready = defaultdict(list)
    ready[monday - timedelta(weeks=1)] = []
    ready[monday - timedelta(weeks=2)] = []
    for item in pending.values():
        start = week_start(published_at(item).date())
        if start < monday:
            ready[start].append(item)

    for start, additions in sorted(ready.items()):
        key = week_key(start)
        previous = archive.get(key, {})
        items = {item["url"]: item for item in previous.get("items", [])}
        for item in additions:
            items[item["url"]] = item
            del pending[item["url"]]
        ordered = sorted(items.values(), key=lambda item: (item["published"], item["url"]), reverse=True)
        if previous.get("items") != ordered or previous.get("missingSources") != missing_sources:
            archive[key] = {
                "start": start.isoformat(),
                "updatedAt": now.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
                "missingSources": missing_sources,
                "items": ordered,
            }
            print(f"{key}: published {len(ordered)} articles")


def collect(sources, archive_path, now, fetch=fetch_feed):
    now = now.astimezone(ZONE)
    monday = week_start(now.date())
    oldest = monday - timedelta(weeks=2)
    archive = json.loads(archive_path.read_text()) if archive_path.exists() else {}
    published = {item["url"]: item for edition in archive.values() for item in edition["items"]}
    pending_path = archive_path.with_name("pending.json")
    saved = json.loads(pending_path.read_text()) if pending_path.exists() else []
    pending = {item["url"]: item for item in saved if item != published.get(item["url"])}
    scheduled = datetime.combine(monday, time(16, 17), tzinfo=timezone.utc)
    release_window = now.date() == monday and now >= scheduled
    release_due = release_window and week_key(monday - timedelta(weeks=1)) not in archive

    by_source = fetch_sources(sources, fetch)
    if not by_source and not (release_due and any(published_at(item).date() < monday for item in pending.values())):
        raise RuntimeError("All feeds failed. The archive and pending articles were preserved.")

    for articles in by_source.values():
        for item in articles:
            when = published_at(item)
            if when.date() < oldest or when > now:
                continue
            url = item["url"]
            known = published.get(url) or pending.get(url)
            if known and week_start(published_at(known).date()) != week_start(when.date()):
                continue
            if item == published.get(url):
                pending.pop(url, None)
            else:
                pending[url] = item

    if release_due:
        missing_sources = [source["name"] for source in sources if source["name"] not in by_source]
        publish_completed(archive, pending, monday, now, missing_sources)
        write_json(archive_path, archive)

    write_json(pending_path, sorted(pending.values(), key=lambda item: item["url"]))
    print(f"{len(by_source)}/{len(sources)} feeds checked; {len(pending)} articles queued")
    return release_window


if __name__ == "__main__":
    feeds = json.loads((DATA / "sources.json").read_text())
    favorites = json.loads((DATA.parent / "site-settings.json").read_text())["favorites"]
    now = datetime.now(ZONE)
    release_window = collect(configured_sources(feeds, favorites), DATA / "archive.json", now)
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a") as file:
            print(f"release_window={str(release_window).lower()}", file=file)
