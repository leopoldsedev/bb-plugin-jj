# Jujutsu (jj) for bb

[![CI](https://github.com/leopoldsedev/bb-plugin-jj/actions/workflows/ci.yml/badge.svg)](https://github.com/leopoldsedev/bb-plugin-jj/actions/workflows/ci.yml)

[jj](https://jj-vcs.github.io/jj/) support for [bb](https://getbb.app). Run each thread in its own jj workspace, or in the project checkout itself, and see jj instead of git in the thread UI.

![The jj graph tab, showing which bb thread works in which jj workspace](screenshots/graph.png)

> [!WARNING]
> This plugin is built on bb's experimental plugin APIs (environment providers, thread tabs, info rows). bb may change or remove them in any release, so a bb update can break the plugin, and plugin updates may not be backwards compatible.

## Features

- **jj workspace** in the New thread environment picker: the thread gets a new jj workspace, starting as an empty change on a revision you pick (bookmark, remote bookmark, unnamed head, or any revset). When the thread is archived, the workspace is cleaned up; unarchiving brings it back on the same change.
- **jj checkout**: the thread works in the project directory itself. Keep `@` as it is, start a new change on a revision, or edit a mutable change. This is the jj counterpart of bb's Project checkout.
- **jj Diff** and **jj graph** tabs, jj rows in the Info tab, and a changed-files summary above the composer, for every thread whose directory is in a jj repository.
- **Move @**: move a thread's working copy to another revision from the Info tab or the CLI.

## Requirements

- bb 0.51 or later.
- jj on the machine that runs the thread. Tested with jj 0.45.1. Showing threads in the jj graph needs jj 0.38 or later.
- The project directory must be in a jj repository. Colocated jj/git repositories work.

## Install

```sh
bb plugin install git:https://github.com/leopoldsedev/bb-plugin-jj.git
```

Or from a local clone: `bb plugin install /path/to/bb-plugin-jj`.

## A project uses either Project checkout or jj checkout

Read this before starting your first thread in a project.

bb lets only one environment type own a project's directory. Whichever of **Project checkout** or **jj checkout** the first thread in that directory uses, owns it from then on. jj workspace and Worktree threads run in their own directories and are not affected.

The mistake is easy to make:

- **jj checkout project, Project checkout chosen:** the picker offers Project checkout as usual. Sending fails with "This directory belongs to environment env_…; reuse that environment instead". `bb thread spawn` without `--environment-provider` uses Project checkout, so it fails the same way.
- **Project checkout project, jj checkout chosen:** the picker marks jj checkout as "In use by Project checkout". If you pick it anyway, the control next to the picker explains how to switch, and the thread can't be sent. `bb thread spawn` fails with the same note. bb caches the picker's note for up to 10 minutes, so it may be missing right after the first thread or linger after you switch.

To switch a project from one to the other, archive the threads of the current environment and delete it, then start a thread with the other option:

```sh
bb environment list --project <project id>
bb environment archive-threads <env id>
bb environment delete <env id>
```

There is no migration. The archived threads stay tied to the deleted environment.

## Usage

Pick **jj workspace** or **jj checkout** in the New thread environment picker. bb never picks them by default, so choose them for every new thread and sub-thread.

From the CLI:

```sh
bb thread spawn --project <id> --environment-provider jj-workspace --prompt "…"
bb thread spawn --project <id> --environment-provider jj-workspace \
  --environment-inputs '{"kind":"new","target":"main@origin"}' --prompt "…"
bb thread spawn --project <id> --environment-provider jj-checkout \
  --environment-inputs '{"kind":"edit","target":"<change id>"}' --prompt "…"

bb jj move-at --thread <id> --target main@origin
```

The bundled [jj-workspace skill](skills/jj-workspace/SKILL.md) is the full reference: all environment inputs, adopting existing workspaces, cleanup and restore, and stale workspaces.

## Settings

Change them on the plugin's settings page or with `bb plugin config jj set <key> <value>`.

| Key | Default | Meaning |
|---|---|---|
| `baseRevset` | `{checkout}@-` | Where new workspaces start. `{checkout}` is the project checkout's jj workspace; `{parent}` is the parent thread's workspace, so `{parent}@-` stacks sub-threads on their parent's work. |
| `jjPath` | empty | Absolute path to jj. Empty uses `jj` from the bb daemon's `PATH`. |
| `graphCommand` | `jj log` | The `jj log` command or alias whose revisions the jj graph shows, e.g. `jj log -r 'all()'`. |
| `graphMaxCommits` | `500` | Maximum number of commits in the jj graph. |

## Limitations

- Commit and push are not in the UI. Use jj.
- jj workspaces have no `.git`, so bb's git views are hidden in jj workspace threads. In a colocated project checkout, bb's git views and the jj views both show.
- The jj views run jj commands, which snapshot the working copy like any jj command does. The jj graph does not.
- Restore fails if the thread's change was abandoned or squashed away in the meantime.

## Development

```sh
npm install
npm test
npm run typecheck
bb plugin build
bb plugin install .
```

CI runs the same checks on every push.

## License

[MIT](LICENSE), except the plugin icon.

The plugin icon (`assets/jj-birds.svg`) is a single-color adaptation of the [jj logo](https://github.com/jj-vcs/jj/blob/main/docs/images/jj-logo.svg), © 2025 by J. Jennings and adapted to SVG by Lucas Garron, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This plugin is not affiliated with the jj project.

The folder in the environment icon (`assets/icon.svg`) is adapted from [Hugeicons](https://github.com/hugeicons/hugeicons), © 2025 Hugeicons, licensed under [MIT](https://opensource.org/license/mit).
