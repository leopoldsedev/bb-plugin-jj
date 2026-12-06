---
name: jj-graph
description: Explain or configure the jj graph tab of the jj plugin, which renders the thread workspace's jj commit graph with the bb threads in each jj workspace.
---

# jj graph

The jj plugin (`jj`) adds a pinned "jj graph" tab to the right panel of every thread whose directory is inside a jj repository. It renders the commit graph of the jj repository the thread's directory is in, whichever environment provider started the thread.

## Settings

Global plugin settings of the `jj` plugin:

- `graphCommand` (default `jj log`): a jj log command, e.g. `jj log -r 'all()'`, or a jj alias that expands to one. The panel keeps its revision selection and ordering. Templates, `--no-graph`, `--reversed`, and diff flags are ignored. Shell syntax such as pipes is rejected.
- `graphMaxCommits` (default 500, 10 to 10000): stop reading the log after this many commits.
- `jjPath` (shared with the rest of the plugin): absolute path to the jj binary; empty uses `jj` from the bb daemon's PATH.

Change them with `bb plugin config jj set graphCommand "jj log -r 'all()'"`.

## Behavior

- Runs jj with `--ignore-working-copy` on the thread's machine, so it never snapshots. File edits appear after the next jj command in that workspace.
- Refreshes when the repository's operation log changes, when the settings change, and when threads are created, archived, deleted, or move to another environment. It only reads while the tab is visible.
- Shows bb's thread pill next to each workspace badge (`name@`) for every unarchived thread whose environment path on that machine equals the workspace root. In a repository with a single workspace, jj shows no workspace badges; the working-copy commit gets an `@` badge with the current workspace's threads. Needs jj 0.38+ (older workspaces have no recorded root). A project opened through a symlink or bind mount path that differs from the workspace root won't match.
- Dashed edges connect commits across revisions that the command elides.
- Clicking a commit's description shows its diff. Clicking its change ID or commit ID copies that ID. The panel never modifies the repository.
