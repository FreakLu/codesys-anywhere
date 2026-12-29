# Workspace flow audit

Operate mode. A mouse user starts in the visible VS Code sidebar on macOS with an empty folder, a saved project and a correct suggested Windows mapping. The endpoint is a request to open the working copy. Counts are code traces, times are KLM estimates. Native pickers start with the target visible. No scrolls, typed characters or context switches assumed. Windows startup, file copying, trust prompts and IDE dialogs vary and are excluded.

| v0.5.4 action | Operators | Decision or wait |
| --- | --- | --- |
| Get Started | M P BB | Open wizard |
| Choose import | M P BB | Import type |
| Select source | M P BB | File |
| Confirm file | P BB | Picker |
| Select parent | M P BB | Location |
| Confirm folder | P BB | Picker |
| Confirm mapping | M H K | Drive |
| Create workspace | M H P BB | Copy and open window |
| Connect workspace | M P BB | Launch |
| Select Interactive | M P BB | Mode |

| v0.5.5 action | Operators | Decision or wait |
| --- | --- | --- |
| Import project | M P BB | Direct entry |
| Select source | M P BB | File |
| Confirm file | P BB | Picker |
| Confirm mapping | M H K | Drive |
| Create and open | M H P BB | Copy and launch |

| Traced budget | Clicks | Fields | Dialogs | Decisions | Blocking copy and launch | Estimated input time |
| --- | --- | --- | --- | --- | --- | --- |
| Previous | 9 | 1 | 6 | 5 | 2 | 23.58 s |
| Target and current | 4 | 1 | 3 | 3 | 2 | 11.68 s |

| Reduction | Clicks saved | Seconds saved | Cost and trade-off |
| --- | --- | --- | --- |
| Default to current folder | 2 | 3.95 | Check collisions and retain separate location |
| Direct import | 1 | 2.65 | Keep wizard in palette |
| Combine creation and launch, default Interactive | 2 | 5.30 | Keep offline setup and advanced launch |

Returning users with a bound project and offline Bridge go from two clicks to one, no fields. The target does not include external prompts. Source of trace is getStarted.ts, extension.ts and telemetryRenderer.ts.
