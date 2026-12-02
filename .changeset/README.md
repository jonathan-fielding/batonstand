# Changesets

A change that people will notice (a feature, a fix) gets a changeset: a small file here that
says which package changes, by how much, and what to tell people.

```sh
pnpm changeset
```

- `@batonstand/desktop` is the app. Its changesets make the release notes and the next version.
- The packages in `themes/` and `plugins/` are published to npm; each has its own version.
- The other packages are internal. Name `@batonstand/desktop` for a change to them.
- Changes nobody will notice (tests, CI, refactors) need no changeset.

Pick `patch` for a fix, `minor` for something new (and for anything breaking, until 1.0).

The Release workflow gathers the changesets into a "Version packages" pull request. Merging it
raises the versions, writes the changelog and, for the app, builds and publishes the release.

The version pull request is made by GitHub's own token, so no checks run on it. The workflow reports
the required ones as passed when it holds only versions, changelogs and used-up changesets
(`scripts/version-pr-changes.mjs`); if it holds anything else, they stay missing.
