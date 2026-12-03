---
inclusion: always
---

# Product: Ghost Line

Ghost Line is a text-mode incident board in the style of a 1980s dial-up bulletin board. A venue or datacenter loses its internet uplink. Teams and Slack go quiet, but local Wi-Fi still works. One staff laptop runs Ghost Line. Everyone else opens `http://<laptop-ip>:3000` in a browser on the same local network and coordinates there.

## The three actions (do not add more)

1. POST an update to the incident timeline. An update can be flagged as a task.
2. CLAIM a task, so everyone sees who owns it.
3. RESOLVE a task with a closing note.

CLAIM and RESOLVE are Milestone 2. They are Updates with Sequence_Numbers, so catch-up and persistence work the same for all three actions.

## Rules that must always hold

- **Offline only.** The app works with no internet at all. No CDNs, web fonts, analytics, external APIs or any off-origin URL in any served file. Every asset is served by the local server. `test/offline-assets.test.ts` enforces this.
- **One owner per task.** A task has at most one owner. If two people claim at the same moment, the first claim (lowest Sequence_Number) wins and the second person sees a clear message naming the owner.
- **No lost or reordered updates.** The server assigns every Update a consecutive Sequence_Number starting at 1, with no gap and no duplicate. A rejected action never consumes a number, writes to the file, or sends an event. After a refresh or reconnect a browser catches up from its last number.
- **Durable.** Data survives a server restart. It is stored in a local append-only file and flushed before an action is acknowledged.
- **Live.** Every open browser sees a new Update within 2 seconds, without reloading.

## Identity and trust

A person is identified by a self-entered Handle, remembered in the browser. Ownership checks compare Handles by Handle_Key (trimmed, whitespace collapsed, NFC, lower-cased). Ghost Line has no authentication and assumes a trusted LAN. Do not add logins.

## Look

Green on black, monospace, readable on a phone (16 px base font, 44 px touch targets, no horizontal scroll at 320 px, contrast at least 7:1). State must not be shown by color alone.

## Spec

The source of truth is `.kiro/specs/ghost-line/` (requirements.md, design.md, tasks.md). Milestone 1 is Requirements 1 to 10. Milestone 2 is Requirements 11 to 20. Follow the task order in tasks.md. Do not change approved requirements or design without asking the user.