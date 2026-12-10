---
name: jj-workspace
description: Spawn, configure, adopt, clean up, or restore bb threads on the jj workspace or jj checkout environment providers, choose the revision a new jj workspace or the checkout's @ starts from, switch a project's checkout to jj checkout, or move a thread's jj working copy (@) with `bb jj move-at`.
---

# jj workspace environment provider

The jj plugin (`jj`) registers the environment provider `jj-workspace`. A thread on it runs in its own jj workspace of the project checkout's jj repository. The workspace shares commits and the operation log with the checkout, so any change made in it is visible from every other workspace by change ID.

The project checkout must be inside a jj repository (`jj root` succeeds there) and jj must run on the machine. Otherwise `bb environment providers` lists the provider as unavailable with the reason.

It also registers `jj-checkout`, which runs threads in the project checkout itself (see "jj checkout provider"), and adds jj views and Move @ to every thread whose directory is inside a jj workspace, whichever provider started it (see below).

## Spawning

bb never picks this provider by default. Choose it in the New Thread environment picker, or pass it explicitly:

```sh
bb thread spawn --environment-provider jj-workspace "…"
bb thread spawn --environment-provider jj-workspace --environment-inputs '{"kind":"new"}' "…"
bb thread spawn --environment-provider jj-workspace --environment-inputs '{"kind":"new","target":"main@origin"}' "…"
bb thread spawn --environment-provider jj-workspace --environment-inputs '{"kind":"existing","path":"/abs/path/to/workspace"}' "…"
```

Inputs:

- `{"kind":"new"}` (also the default when omitted or `{}`): a new workspace on the `baseRevset` setting.
- `{"kind":"new","target":"<revset>"}`: a new workspace on `<revset>`, used as written; `{checkout}`/`{parent}` placeholders are not expanded here. It must resolve to exactly one revision, or bb refuses the thread with jj's reason. Bookmarks (`main`), remote bookmarks (`main@origin`), change IDs and any revset work.
- `{"kind":"existing","path":"…"}`: adopt an existing workspace (see below).

A new workspace is named `bb-<thread id>` (or `bb-<environment id>` when created without a thread by `bb environment create --provider jj-workspace`) and lives under the plugin's data directory on the machine. Its working-copy commit `@` is always a new empty commit with no description on the chosen revision; it never edits the revision itself. Files matching `.worktreeinclude` in the checkout (gitignore syntax, the same file the Worktree provider uses) are copied into it when jj does not track them, such as `.env`.

The picker's **Start from:** list offers the default, local bookmarks, remote bookmarks, unnamed mutable heads (heads without a bookmark, excluding empty undescribed working copies), and whatever revset is typed into its search box.

## Settings

Global plugin settings, changed with `bb plugin config jj set <key> <value>`:

- `baseRevset` (default `{checkout}@-`): default revset a new workspace's `@` is created on when no target is given. It must resolve to one revision.
  - `{checkout}` is the jj workspace of the project checkout directory, usually `default`.
  - `{parent}` is the workspace of the thread's parent thread when the parent runs on this provider; otherwise it is the same as `{checkout}`.
  - A revset without placeholders, such as `trunk()`, is used as written.
- `jjPath` (default empty): absolute path to the jj binary. Empty uses `jj` from the bb daemon's PATH.
- `graphCommand` (default `jj log`) and `graphMaxCommits` (default 500) configure the jj graph tab; see the jj-graph skill.

## Existing workspaces

`{"kind":"existing","path":…}` adopts a workspace of the same repository that you created yourself (`jj workspace add`). The path must be the workspace root. The project checkout itself and workspaces bb manages (`bb-*`) cannot be adopted. bb never forgets or deletes an adopted workspace.

## jj checkout provider

The same plugin registers `jj-checkout` ("jj checkout"). A thread on it runs in the project checkout directory itself, in the checkout's own jj working copy, like bb's Project checkout but moving `@` instead of switching git branches.

```sh
bb thread spawn --environment-provider jj-checkout "…"
bb thread spawn --environment-provider jj-checkout --environment-inputs '{"kind":"new","target":"main@origin"}' "…"
bb thread spawn --environment-provider jj-checkout --environment-inputs '{"kind":"edit","target":"<change id>"}' "…"
```

Inputs:

- `{"kind":"current"}` (also the default when omitted or `{}`): leave `@` as it is.
- `{"kind":"new","target":"<revset>"}`: run `jj new <revset>` in the checkout before the thread starts.
- `{"kind":"edit","target":"<revset>"}`: run `jj edit <revset>`; the change must be mutable.

The target must resolve to exactly one revision. new and edit are refused (`Cannot move @ while another thread is using this workspace`) while another live thread (starting, active, idle or stopping) uses the checkout; current is always allowed. The provider never retires, removes or rewrites the checkout.

Only one environment provider can own a directory, and the first thread that runs in the checkout decides which:

- A new project has no environment until its first thread. Start that thread with jj checkout to give the checkout to it.
- Once jj checkout owns the checkout, Project checkout is refused there ("This directory belongs to environment …; reuse that environment instead"). In a repository without `.git` this is also bb's default (Worktree needs git), so pass `--environment-provider jj-checkout` (or `--environment <env id>`) explicitly; `bb thread spawn` without it uses Project checkout and fails.
- When Project checkout already owns the checkout, `bb environment providers --project <id> --machine <machine>` lists jj checkout as needing setup with `In use by Project checkout` (the app's picker shows the same note); a thread started with it is refused with that message. To switch, and only when the user asks: find the environment at the checkout's path with `bb environment list --project <id>`, then `bb environment archive-threads <env id>`, then `bb environment delete <env id>`, then start a thread with jj checkout. There is no automatic migration.

## Moving @ (any thread in a jj workspace)

`bb jj move-at` moves a thread's working copy:

```sh
bb jj move-at --target main@origin                 # jj new: a new empty change on the target
bb jj move-at --target <change id> --edit          # jj edit: work in that change itself
bb jj move-at --thread <thread id> --target <revset> [--edit] [--json]
```

- `--thread` defaults to the calling thread. It works for any thread whose directory is inside a jj workspace, including bb's Project checkout on a jj repository and jj workspace threads.
- `--target` must resolve to exactly one revision. `--edit` requires a mutable change.
- It is refused (`workspace_busy`) while another live thread (starting, active, idle or stopping) uses the same directory. Archive or stop the other thread first.
- jj snapshots uncommitted edits into the current `@` before moving, so they stay in that change.

In the app, the same action is the **Move @** button in the Info tab's **Changes in @** section: picking a row starts a new change on it; **Edit** on a mutable row edits it.

## jj views

For every thread whose directory is inside a jj workspace, the plugin shows:

- a **jj Diff** side-panel tab with `@` against its parent (`jj diff --git`);
- Info rows: workspace name and path, `@` and `@-` with descriptions (click a change ID to copy it), and bookmarks on them;
- an Info section **Changes in @** with the changed files and Move @;
- a changed-files segment above the composer while `@` has changes.

They refresh when files change or the operation log moves. Reading them runs a jj command in the workspace, which snapshots file edits into `@` like any jj command. No commit or push actions are offered; use jj directly.

The plugin also offers a pinned **jj graph** tab in the right panel with the repository's commit graph and the bb threads in each jj workspace. It never snapshots; see the jj-graph skill.

A jj workspace has no `.git` directory, so bb's own git UI (diff, commit, pull request) is hidden for jj workspace threads. In a colocated checkout both bb's git views and the jj views appear.

## Cleanup and restore

After the last thread on a workspace is archived or deleted, bb waits five minutes and then removes it:

1. A jj command runs in the workspace, so uncommitted file edits are snapshotted into its `@`.
2. The plugin records where the workspace was: `@`'s change when `@` had edits, or `@`'s parent when `@` was empty.
3. `jj workspace forget <workspace name>` runs against the repository. This abandons `@` only when it is empty, so committed and snapshotted work stays in the repository.
4. The directory is deleted.

`bb thread restore-environment <thread id>` (or Restore in the thread) creates the workspace again under the same name. When `@` had edits, the new workspace edits that same change again. When `@` was empty, it gets a new empty `@` on the recorded parent. Restore fails with a message when that change no longer exists (for example after it was abandoned or squashed away), or when it has edits but has become immutable.

## Stale workspaces

When another workspace rewrites this workspace's `@`, jj reports the working copy as stale. Run `jj workspace update-stale` in the workspace, then continue. Until then the jj views show the last snapshot and mark the workspace stale, and Move @ is refused.
