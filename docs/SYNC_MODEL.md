# Git-Backed Synchronization Model

## 1. Core Principle: Separation of User Git History and Sync Baseline

A workspace directory (e.g., `project-view/` or workspace root) is a standard Git repository owned by the developer:
- **`HEAD` & User Branches (`main`, `feat/*`)**: Controlled exclusively by the developer (`git commit`, `git checkout`, `git rebase`). Committing to Git does **not** imply code is in CODESYS, and saving a file to sync with CODESYS must **never** create commits on the developer's branch or touch `.git/index`.
- **`refs/codesys-anywhere/base`**: A dedicated hidden Git ref pointing to a commit/tree representing the **last read-back-verified state agreed upon by both VS Code and CODESYS**.

### How `refs/codesys-anywhere/base` Updates Safely

All baseline snapshot operations use an ephemeral index file (`GIT_INDEX_FILE=.git/codesys-anywhere.index.<pid>`):
1. Hash synced `.st` files and `.codesys-anywhere/object-map.json` into Git blobs (`git hash-object -w`).
2. Populate the ephemeral index (`git update-index --cacheinfo`) and write a tree (`git write-tree`).
3. Create a metadata commit (`git commit-tree`) recording timestamp, project filename, CODESYS binding fingerprint, and per-object sync status, then atomically advance `refs/codesys-anywhere/base` (`git update-ref`).

If a sync run partially succeeds (e.g., 49 objects sync and verify, 1 object has a conflict, 2 objects were edited mid-flight), `refs/codesys-anywhere/base` updates **only** the 49 verified entries while retaining the previous base entries for the 3 unresolved objects!

## 2. Three-Way Decision Matrix (Per Object)

For every tracked object $O$, the engine compares normalized canonical content across **Base ($B$)**, **Workspace Disk ($D$)**, and **CODESYS IDE ($I$)**:

| Case | Condition | Action | Baseline Update ($B'$) |
|---|---|---|---|
| **Unchanged** | $D = B \land I = B$ | No-op | $B$ |
| **Local Edit** | $D \neq B \land I = B$ | Push $D \to$ IDE, read-back verify $I' = D$ | $D$ |
| **Remote Edit** | $D = B \land I \neq B$ | If file has no unsaved VS Code buffer, write $I \to$ Disk | $I$ |
| **Converged** | $D \neq B \land I \neq B \land D = I$ | No write needed; both sides agree | $D$ |
| **Auto-Merge** | $D \neq B \land I \neq B \land D \neq I$ (non-overlapping) | Run 3-way `git merge-file` ($D, B, I \to M$); write $M$ to IDE & Disk; verify read-back | $M$ |
| **Conflict** | Overlapping edits or structural delete-modify | Preserve $D$ on disk and $I$ in IDE; mark object `CONFLICT` in state & UI | Keep $B$ until user resolves |

## 3. Decoupled Sync, Save, and Build States

Unlike batch import scripts that abort and roll back edits on syntax errors, `CODESYS Anywhere` tracks three orthogonal indicators:

1. **`IDE Sync State`**: `Synced` | `Syncing` | `Queued (Offline / PLC Online)` | `Conflict` | `Error`
2. **`Project Disk State`**: `Saved (.project)` | `Unsaved in IDE Memory` (configurable *Auto-Save CODESYS Project after Sync*)
3. **`Build / Check State`**: `Passed (0 Errors, N Warnings)` | `Failed (M Errors)` | `Stale (Not built since last edit)`

## 4. Loop Prevention, Debounce & Crash Recovery

- **Write Echo Suppression**: Before writing an IDE-pulled change to disk, the scheduler records `(relPath, expectedSha256, expiry)` so the file watcher ignores its own write event.
- **Mid-Flight Edit Guard**: Before applying a disk pull or advancing `B'`, the engine checks that the disk file hash still matches the snapshot read at transaction start.
- **Idempotent Transactions**: Every transport request carries a `txId` and expected pre-image hash per object so duplicate deliveries or interrupted runs reconcile cleanly on the next sync cycle.
