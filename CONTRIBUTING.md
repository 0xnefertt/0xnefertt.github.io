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

Run `python3 scripts/collect-digest.py` to refresh the two most recently completed Monday–Sunday weeks in Vancouver time. The collector merges the links still present in each feed into `_data/digest/archive.json` and retains previously collected articles. A publisher with a short feed may only expose a portion of the week.

The **Collect weekly digest** workflow runs on Mondays at 16:17 UTC and also supports manual runs. It saves the archive on the default branch and requests a verified site deployment. The pages and digest RSS build from the saved archive.
