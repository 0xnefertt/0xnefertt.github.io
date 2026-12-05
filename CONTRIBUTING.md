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

Edit `_data/digest/sources.json` to select RSS or Atom feeds. Run `python3 scripts/collect-digest.py` to refresh the two most recently completed Monday–Sunday weeks in Vancouver time. The collector merges the links still present in each feed into `_data/digest/archive.json` and retains previously collected articles.

The **Collect weekly digest** workflow runs on Mondays at 16:17 UTC and also supports manual runs. It saves the archive on the default branch and requests a verified site deployment. The pages and digest RSS build from the saved archive.
