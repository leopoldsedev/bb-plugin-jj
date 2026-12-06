[jj](https://jj-vcs.github.io/jj/) support for bb. Give each agent thread its own jj workspace, or let it work in the project checkout, and see jj instead of git in the thread UI.

> This plugin is built on bb's experimental plugin APIs. A bb update can break it, and plugin updates may not be backwards compatible.

## Features

- **jj workspace** in the New thread environment picker. The thread gets a new jj workspace that starts as an empty change on a revision you pick: a bookmark, a remote bookmark, an unnamed head, or any revset. Archiving the thread cleans the workspace up; unarchiving brings it back on the same change.
- **jj checkout**: the thread works in the project directory itself. Keep `@`, start a new change on a revision, or edit a mutable change.
- **jj Diff** and **jj graph** tabs, jj rows in the Info tab, and a changed-files summary above the composer, for every thread in a jj repository. The graph shows which bb threads run in which workspace.
- **Move @**: move a thread's working copy from the Info tab or with `bb jj move-at`.
- Skills that explain all of this to your agents.

## Before your first thread

bb lets only one of **Project checkout** and **jj checkout** own a project's directory: whichever the first thread in that directory uses. Choosing the other one later fails when you send the message. To switch, archive the old environment's threads and delete it with `bb environment delete`. jj workspace threads are not affected.

## Requirements

- jj on the machine that runs the thread, and a project inside a jj repository. Colocated jj/git repositories work.
- Commit and push are not in the UI; use jj.
