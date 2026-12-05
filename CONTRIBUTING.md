# Contributing

Thank you for contributing.

## Pull Requests

- Keep PRs focused to one concern.
- For feature work and bug fixes, open or reference an issue first.
- Include purpose, key file changes, and local verification steps in the PR description.

## Local checks

Run these before opening a PR:

```bash
npm run verify
```

## Issues

Use GitHub issues for bugs and feature requests.

- Confirm the issue is not already reported.
- Use the matching issue template.
- Include clear reproduction steps for bug reports.

## License

By contributing, you agree that your contributions are licensed under the repository `LICENSE`.

## Weekly Digest

Edit `_data/digest/sources.json` to select official RSS or Atom feeds with dated article links. For a bookmarked publisher, set `favorite` to its URL in Resources. The collector uses the bookmark’s current category and skips publishers whose bookmark was removed. Standalone sources use an explicit `category`.

Run `python3 scripts/collect-digest.py` to collect feed entries into `_data/digest/pending.json`. Daily checks include the current Vancouver week and the two preceding weeks. Links remain queued even after a publisher removes them from its feed.

The **Collect weekly digest** workflow runs every day at 16:17 UTC. On Mondays it moves completed weeks and late arrivals into `_data/digest/archive.json` and requests a verified site deployment. Manual runs follow the same weekday rules. Resources and RSS read only the published archive. Each edition keeps its own last-update time across daily collections and unrelated site builds.
