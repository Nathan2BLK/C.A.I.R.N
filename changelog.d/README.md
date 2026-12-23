# Changelog lines waiting for the next release

One file per pull request, so that two pull requests never conflict on `CHANGELOG.md`. Name it after the change, for example `workspace-projects.md`, and write the same lines you would have put in the changelog:

```markdown
### Why update
- **Your sessions, sorted by project.** What the person gets, in one or two sentences.

### Added
- **Projects in the Workspace.** What they will notice, then the details.
```

- Sections: `Why update`, `Compatibility`, `Added`, `Fixed`, `Changed`, `Security`, `Removed`. Use the ones you need; a small change needs one.
- For a feature behind a switch, start the file with `## [Upcoming 1.2.0]` (its target): the lines join that section.
- `npm run release` moves every file into `CHANGELOG.md` and deletes it. `node scripts/changelog-fragments.mjs` does the same by hand.
