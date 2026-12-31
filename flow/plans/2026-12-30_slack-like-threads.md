# Slack-like threads Implementation Plan

> **For agentic workers:** method = cmd-pallet `spb-plan` (`superpower-writing-plans` → gate → subagent RED/GREEN → review → `verifier-loop` → finishing).

**Goal:** thread replies leave the main room timeline; each thread is one summary row with a side panel and an inline peek [U1][U2][U3].
**Architecture:** frontend only. `renderTimelineList("timeline")` groups loaded thread replies once per render and draws one `ThreadSummary` under the thread root. The existing `RightPanel` + `ThreadView` stay the panel. No Go, DB or RPC change.
**Tech Stack:** TypeScript, React 19, Vite, vitest (jsdom).
**Spec:** `flow/intentions/2026-12-28_slack-like-threads.md` + the probe it links.
**Worktree:** /data/worktrees/gomuks-slack-threads (host bhd-main4) · **Branch:** feat/slack-threads · **Base:** main@59954a0b

## Global constraints
- Live UI `http://100.114.135.99:48311` (`gomuks-daemon`, bhd-main2) = upstream `v0.2607.0` + `chat-stack/vendor-patches/gomuks-*.patch`, NOT this fork. "Deploy" [U6] therefore needs both: merge here, then a back-port patch in `chat-stack` + `scripts/deploy-gomuks-binary.sh`.
- `gomuks-dev` (:29325) runs a no-web build; not a target.
- Counts are exact without backend help: the loaded timeline is contiguous to "now", so when the root is loaded every later reply is loaded. Root not loaded → count is partial and is worded "recent".
- Upstream added backend `thread_count` on 2026-12-29 (DB v34) without UI. Not used: needs a DB migration + 180-commit merge for the same visible result.
- Live account, last 60,000 events: edits and reactions are drawn as hidden-event rows (`show_hidden_events` is on by default) and 99% of the edits target thread replies (#slack-board: 5,564 of 6,686 events). 28,672 of 29,870 redactions target reactions on thread replies. Collapsing only the replies would leave these rows flat.

## Contract (final signatures)
| File | Symbol |
|---|---|
| MOVE → `web/src/util/reltime.ts` (from `ui/settings/EncryptionSettings.tsx`: unit constants, `pickUnit`, `roundToUnit`, `formatLastSeen`) | `export const MINUTE: number` · `export function formatTimeSince(msSince: number): string` ("5 minutes ago") |
| EXTEND `web/src/util/datetime.ts` | `export const isSameDay = (a: Date, b: Date): boolean` (local date) |
| EXTEND `web/src/util/validation.ts` | `export function getEventThreadRoot(evt?: MemDBEvent \| null): EventID \| undefined` — content relation, else `relation_type === "m.thread"` + `relates_to` (survives redaction) · `export function getActivityTarget(evt: MemDBEvent): EventID \| undefined` — the event an edit, reaction or redaction applies to (`relates_to`, else `content.redacts`); undefined for every message, incl. thread messages · `export function hasSendFailed(evt: MemDBEvent): boolean` = `send_error` set and not `"not sent"` (replaces 3 inline copies) |
| ADD `web/src/ui/timeline/threads.ts` | `export interface CollapsedThread { root: EventID; replies: MemDBEvent[]; rootVisible: boolean }` · `export function collectThreads(entries: (MemDBEvent \| null)[], isHidden: (evt: MemDBEvent) => boolean): Map<EventID, CollapsedThread>` |
| ADD `web/src/api/statestore/threadread.ts` | `export class ThreadReadState { init(timeline: (MemDBEvent \| null)[], unreadMessages: number): void; unreadCount(root: EventID, replies: MemDBEvent[], ownUserID: UserID): number; markRead(root: EventID, replies: MemDBEvent[]): void }` |
| EXTEND `web/src/api/statestore/room.ts` | `readonly threadRead = new ThreadReadState()` on `RoomStateStore` |
| MOVE → `web/src/ui/timeline/DateSeparator.tsx` (from `TimelineEvent.tsx`) | `const DateSeparator = ({ date }: { date: Date })` |
| ADD `web/src/ui/timeline/ThreadSummary.tsx` + `.css` | `const ThreadSummary = ({ thread, prevEvt, isOpen }: { thread: CollapsedThread; prevEvt: MemDBEvent \| null; isOpen: boolean })` (default export) |
| EXTEND `web/src/ui/timeline/timelineutil.tsx` | `renderTimelineList(viewType, timeline, prefs, { prevEventOverride?, openThread?: EventID })` |
| EXTEND `web/src/ui/timeline/ThreadView.tsx` | also draws the pending events of its thread |
| EXTEND `web/src/api/statestore/room.ts::isInThread` | uses `getEventThreadRoot`, so a redaction reaches an open panel |
| EXTEND `web/src/ui/util/jumpToEvent.tsx` | shared fallback used by `jumpToEvent` + `jumpToEventInView`; `export const finishThreadJump = (roomCtx: RoomContextData, threadRoot: EventID, threadView: Element \| null): void`; `room.pendingThreadJump: { threadRoot: EventID, evtID: EventID } \| null` |
| MOVE → `web/src/ui/composer/composertargets.ts` (from the key handler of `MessageComposer.tsx`) | `findReplyTarget(room: RoomStateStore, from: MemDBEvent \| null, direction: -1 \| 1, threadRoot?: EventID): MemDBEvent \| null` · `findEditTarget(…same…)` |
| FIX `web/src/api/statestore/hooks.ts::useReadReceipts` | signature unchanged: recomputes when `extraEvents` changes, subscribes to `receiptSubs` (was `eventSubs`) for the extra events |
| EXTEND `web/src/ui/timeline/TimelineEvent.tsx` | prop `receiptFlattening?: EventID[]` = `evt.receipt_flattening`, so the memoized event sees a changed list |
| ADD `web/src/ui/timeline/scrollanchor.ts` (T4e) | `export const isAtBottom = (view: Element): boolean` (also used by `TimelineView`'s scroll handler) · `export type ScrollAnchors = Map<Element, number>` · `export function getScrollAnchors(view: Element): ScrollAnchors` · `export function restoreScroll(view: Element, anchors: ScrollAnchors): void` |
| EXTEND `web/src/ui/timeline/TimelineEvent.tsx` (T4e) | prop `isAfterThread?: boolean` replaces the "prevEvt is a thread reply" rule |

### Behaviour the signatures do not fix
- `collectThreads`: keeps entry order; drops null, hidden and redacted replies; `rootVisible` = root is in `entries`, not hidden and not itself a thread reply; a thread with 0 kept replies is absent.
- `renderTimelineList`, `viewType === "timeline"` only: a thread reply draws nothing. Receipts of every undrawn event (hidden or thread reply) flatten into the previous event that is drawn as a `TimelineEvent`, never into a summary row; the array is replaced only when its content changes. Root visible → `ThreadSummary` directly after the root's `TimelineEvent`. Root not visible → `ThreadSummary` at the first loaded reply, and that reply becomes `prevEvt`. All other view types are unchanged.
- Activity in threads ("timeline" view only): a hidden-type event (edit, reaction, redaction) that targets another event (`relates_to`, or `content.redacts`) is drawn only when its target is drawn as a `TimelineEvent` earlier in the same list. So activity on a thread reply, on activity of a thread reply, or on an event that is not loaded is not drawn. Exception: activity that failed to send (`hasSendFailed`) is always drawn, because its row is the only place that shows the error. Activity on a drawn message and hidden events without a target (state events) are unchanged.
- `ThreadView`: after its loaded messages it draws the room's pending events (sending or failed) of this thread that are not in its list yet; `lastThreadEventID` never becomes a pending event.
- Redacted reply: not drawn in the main timeline, not in `replies`. Redacted root: if `show_redacted_events` draws it, the summary sits under it as usual; if the setting hides it, the thread is partial.
- `TimelineEvent`: a message drawn directly after a thread row (`isAfterThread`, set by `renderTimelineList`) never merges as `same-sender`.
- `ThreadReadState.init` is called by `TimelineView` while rendering, before its effect marks the room read. The first call with a sent event keeps `unreadMessages` and the newest row N. Each call walks from the newest event and counts `unread_type & Normal` events at or below N until `unreadMessages` are counted; everything older is read, incl. events that later pagination loads. While fewer are loaded, every loaded event is unread and the next call counts again; it stops for good when all are counted. Pending events (`evt.pending`, row = 1e15 + timestamp) are ignored in every row comparison. `unreadCount` = replies not by me, newer than max(baseline, marked row, my last reply in the thread). `markRead` stores the newest reply row, never moves backwards.
- `ThreadSummary` participants: avatars (`<img>`) of the first 3 distinct senders in reply order; a per-message profile id counts as its own sender [U3].
- `n replies` counts every kept reply, incl. sending and failed ones. `n failed` counts `send_error` set and not `"not sent"` ("not sent" = still sending, `pkg/hicli/send.go:420`).
- "just now" = younger than 1 minute. The time is the one of the newest reply that is not pending; only pending replies → the last one.
- Peek opens → the thread block scrolls into view (`scrollIntoView({ block: "nearest" })`). Peek opens or collapses → `roomCtx.scrolledToBottom` = `isAtBottom` of the enclosing `.timeline-view`, because a height change alone fires no scroll event. Nothing happens on mount.
- History loads above: `getScrollAnchors` stores the viewport position (rect top) of every direct child of `.timeline-list` and of an open `.thread-peek` with a height that is inside the viewport. After the update `restoreScroll` adds the LARGEST position change of the children still in the DOM (measured in the viewport, because the browser changes `scrollTop` on its own when rows move) to `scrollTop`: rows that moved up with their thread have a smaller change, so the first row that stayed decides. No child left → no change.
- `MainScreen.#setActiveRoom` with `openEventID` in the room that is already open: the jump runs in a `setTimeout` after a synchronous render of the panel reset (`flushSync`), else the reset closes the panel the jump opened, or the jump finds the event in the old panel (found live in a heavy room). Another room opened before the timer runs → no jump.
- `ThreadSummary`: panel button calls `mainScreen.setRightPanel({ type: "thread", threadRoot })` (same call twice closes, existing behaviour). Peek renders `renderTimelineList("thread", replies, prefs)` in place. Panel open or peek open → `markRead`, badge hidden. Relative time refreshes every minute. Root not visible → quoted root (`ReplyIDBody`) above the row, with the date separator above it when the day differs from `prevEvt` or when it is the first item (same rule as a message).
- Jump fallback: known event is a thread reply and its panel is not open → `openOffscreenEvent` stores `room.pendingThreadJump = { threadRoot, evtID }` and opens the panel. `ThreadView` starts in the loading state; when its first load ends (also when it fails) it calls `finishThreadJump(roomCtx, threadRoot, threadView)` once: the event is in the panel → scroll + highlight, no modal; not in the panel (older than the loaded page, load failed) → context modal. The pending jump is cleared; a jump for another thread is dropped. A panel closed before its load ends clears the pending jump of that thread. No timer. Every other case → context modal, as today.
- Composer targets: main composer (no `threadRoot`) skips thread replies; the thread composer picks only that thread's messages and its root; neither picks an edit, reaction or redaction (they have an activity target and are no message to answer). Prev from nothing = newest in scope. No target: prev leaves the state, next clears it. Next from a message that is not in the loaded timeline keeps that message.

## UI plan
1. **Main focus:** the room timeline reads as a channel without thread noise [U2].
2. **Layout rationale**

| # | component | role | placement | WHY here | practice | page structure |
|---|---|---|---|---|---|---|
| 1 | Thread row (pill) | secondary | under the root, in the content column | says replies exist, unread and failed state, in 1 row | progressive disclosure, spatial anchor | new, replaces flat rows |
| 2 | Side panel | detail | existing right panel | full thread + composer while the channel stays visible | master-detail | existing |
| 3 | Peek button | contextual | right of the pill | read replies without leaving the scroll position | inline disclosure | new [U3] |
| 4 | Quoted root | contextual | above the pill, only when the root is not loaded | the row stays understandable | recognition over recall | existing `ReplyIDBody` |

3. **Copy**

| where | final text | meaning |
|---|---|---|
| pill count | `1 reply` / `{n} replies` | replies in the thread |
| pill count, root not loaded | `1 recent reply` / `{n} recent replies` | newest replies of an older thread |
| pill unread | `{n} new` | replies you did not read |
| pill failed | `{n} failed` | replies whose sending failed |
| pill time | `Last reply just now` / `Last reply 5 minutes ago` (tooltip = full time) | age of the newest reply |
| pill action | `View thread ›` | opens the panel |
| peek button | `Peek inline` / `Collapse` | open / close replies in place |
| settings, "Compact thread messages" | `Whether thread messages should be shown as a single line when viewing a message in context.` | the old text describes the flat rows this plan removes |

4. **States:** collapsed, selected (panel open), peeked, unread, failed, partial (root not loaded), root loading (existing `ReplyIDBody` fallback). Real `<button>`s, `aria-expanded` on peek, visible focus ring, target ≥ 24 px, contrast ≥ 4.5:1 light + dark. Desktop 1400 px + 390 px (no horizontal scroll; `View thread ›` drops at ≤ 45 rem).
5. **Guard task:** T3 test asserts the exact copy set and no other text in the row.
6. **UI DoD rows:** D5, D6.

## Tasks
Order: scaffold → RED (agent A) in parallel with GREEN (agent B, the orchestrator) → merge → review → verify.

- [x] **T0 Scaffold** [U4] — contract files with final signatures, bodies throw. Commit.
- [x] **T1 Helpers** [U2] — REUSE/MOVE `reltime.ts` (`refactor:` commit), `isSameDay`, `getEventThreadRoot`, `DateSeparator` (MOVE). Tests: `web/src/util/reltime.test.ts`, `datetime.test.ts`, `validation.test.ts`.
- [x] **T2 Grouping + read state** [U2][U3] — `threads.ts`, `threadread.ts`. Tests beside each file.
- [x] **T3 Row + wiring** [U2][U3] — `ThreadSummary.tsx/.css`, `timelineutil.tsx`, `TimelineView.tsx` passes `openThread` from `mainScreen.currentRightPanel`, `TimelineEvent.tsx` same-sender rule, preference text. Tests: `ThreadSummary.test.tsx`, `timelineutil.test.tsx`.
- [x] **T4 Jump** [U2] — `jumpToEvent.tsx`. Tests: extend `jumpToEvent.test.tsx`.
- [x] **T4b Composer targets** [U2] — `composertargets.ts` + 4 call sites in `MessageComposer.tsx` (1088 lines, must shrink). Without it the reply and edit keys select collapsed replies and the message leaves the channel. Tests: `composertargets.test.ts`.
- [x] **T4c Receipts of undrawn events update live** [U2] — `useReadReceipts`, `flattenReceipts`. Collapsing sends far more receipts through this path; before, a reader's avatar vanished until a remount. Tests: extend `hooks.test.tsx`, `timelineutil.test.tsx`.
- [x] **T4d**: findings of the live preview + plan review [U2] — `findHiddenEvents` in `timelineutil.tsx`, pending events in `ThreadView.tsx`, `isInThread`, late unread baseline. Tests: `timelineutil.test.tsx`, `threadread.test.ts`, `composertargets.test.ts`, `room.test.ts`, `ThreadView.test.tsx`.
- [x] **T4e**: findings of the code review @383dbbce, reproduced on live data [U2][U3] — permalink jump in the open room, peek at the bottom, scroll position when history loads, same-sender after a thread row, time of the last reply. Tests: `scrollanchor.test.ts`, `ThreadSummary.test.tsx`, `timelineutil.test.tsx`, `TimelineEvent.test.tsx`, `MainScreen` jump.
- [x] **T5 Local gate + merge** [U6] — full vitest, `tsc -b --noEmit`, eslint on touched files, all in pueue `gomuks:web-test`; merge to `main`, re-run on `main`, push.
- [x] **T6 Back-port + deploy** [U6]
  1. Fork branch `backport/v0.2607-slack-threads` = tag `v0.2607.0` + commit "prod patches" (the 5 patches the build script applies) + the feature: `git diff <base>..<feature> -- web/src` without tests, applied `--3way`; conflicts solved by hand; `EncryptionSettings.tsx` imports `reltime.ts` there too. Push the branch and keep it: the vendor patch names its SHAs.
  2. Gate on that tree: `tsc -b`, the feature's test files + `vitest.config.ts` + `jsdom` copied into that tree and run (not part of the patch), production `vite build`, then D1–D4, D9–D11 in abw against the live backend through a local proxy (mark-read calls blocked).
  3. Generated patch: `git diff <prod patches>..<feature commit> -- web/src` → `chat-stack/vendor-patches/gomuks-web-slack-threads.patch`; header names both SHAs and this command. EXTEND the patch list in `scripts/build-gomuks-patched.sh`, EXTEND `flow/requirements/gomuks.md`. PR → merge.
  4. `scripts/deploy-gomuks-binary.sh` from a clean `chat-stack` worktree at `origin/main`.
- [x] **T7 Proof** [U8] — abw on `http://100.114.135.99:48311`, checks D1–D5 and D9–D11, screenshots to the Slack thread.
- [ ] **T8 Clean** [U7] — remove every worktree of this task (feature, RED, back-port, `chat-stack`), the temporary clone, preview files, pueue group and the merged branches.

## DoD
- D1 [U2] live room: no thread reply is drawn flat in the main timeline; one row per thread, no edit, reaction or redaction row of a thread is drawn, unless it failed to send; for a thread whose root is loaded, the count equals the replies in the panel after all its history is loaded, redacted ones not counted (the panel shows them as redacted, the row does not count them).
- D2 [U2] click the row → right panel shows that thread; click again or × → closes.
- D3 [U3] `Peek inline` shows the replies in place; `Collapse` hides them; the panel is not touched.
- D4 [U2] a reply to a thread whose root is not loaded is still reachable from the main timeline.
- D5 [U3] screenshots desktop + 390 px, light + dark; 0 console errors from this feature.
- D6 [U3] copy guard test PASS.
- D7 [U6] running binary = `v2607-<hash>` whose manifest names the merged chat-stack commit; the service is active and syncing.
- D8 [U5][U7] work done in worktrees; none left after merge.
- D9 [U3] live row shows avatars (1–3), count, "Last reply …" equal to the newest reply in the panel; "N new" appears for a new reply and goes away after the panel or peek opens. "N failed": on the deployed page, a pending event with `send_error` and the own user as sender (another sender would trigger a read receipt) is put into the browser memory only (`client.handleOutgoingEvent`), so nothing is sent or stored; the row shows `1 failed` and the panel shows the message with its error; a reload removes it. The report names it as an injected failure.
- D10 [U2] live jump to a collapsed reply opens its panel.
- D11 [U2] live reply-select key in the main composer never selects a collapsed reply, nor an edit, reaction or redaction.

## User stories
- S1 As a reader, I scan the room and see one row per thread, so the channel is readable [U1][U2] → D1.
- S2 As a reader, I click the row and read and answer in the side panel [U2] → D2.
- S3 As a reader, I peek at replies in place, so I keep my scroll position [U3] → D3.

## Cases (worst first)
| case | expected | DoD | check |
|---|---|---|---|
| reply / edit key in the main composer, newest messages are collapsed | next message outside threads | D11 | T4b test + live |
| root not loaded, or root hidden by settings | row at first loaded reply with quoted root, "recent" wording | D4 | T3 test + live |
| newest pages hold only thread replies (live rooms have 50–100+ replies per thread) | rows fill the view, existing auto-pagination continues and stops | D4 | live, timed |
| own reply pending or failed, then others reply | "N new" still counts them | D9 | T2 test |
| own reply failed to send / still sending | `1 failed` / no failed badge | D9 | T3 test |
| jump to a collapsed reply (notification, quote, pin) | panel opens, event highlighted | D10 | T4 test + live |
| jump while the thread needs seconds to load (found live: a 500 ms timer opened the modal over the panel) | highlight when loaded, no modal | D10 | T4d test + live |
| jump to a reply older than the panel page, or panel already open | context modal | D10 | T4 test |
| receipt moves from a message to a collapsed reply | avatar stays on the previous drawn message | D1 | T4c test |
| redacted reply | not drawn flat, not counted; an open panel shows it as redacted | D1 | T2, T4d test |
| bot edits its thread reply 50 times | no row | D1 | T4d test + live |
| own edit / reaction on a thread reply fails to send | its row is drawn with the error | D1 | T4d test |
| panel closed while a jump waits for the load | next open does not jump | D10 | T4d test |
| reaction on a thread reply added and removed | no row | D1 | T4d test |
| edit / reaction on a drawn message | row unchanged | D1 | T4d test |
| permalink to a collapsed reply of the open room, panel closed / showing that thread | panel opens, reply highlighted | D10 | T4e test + live |
| peek on the last row at the bottom of the room | replies visible, view does not jump on the next event | D3 | T4e test + live |
| older history loads while reading | text being read stays in place (before: moved up to 588 px) | D4 | T4e test + live |
| page holds only edits and replies of threads | auto-pagination fills the view | D4 | live, timed |
| reply sent from the panel is still sending or fails | shown in the panel with its error | D2 | T4d test |
| 10 unread, only 2 loaded at first | all 10 stay unread after pagination | D9 | T4d test |
| reply key, newest events are reactions / edits in threads | next message, never the activity (found live) | D11 | T4d test + live |
| next-reply key with a reply target that is not loaded | target kept | D11 | T4d test |
| thread of a thread / two threads pointing at each other | no loop, both get a row | D1 | T2 test |
| day changes at a partial row | one date separator, correct day | D4 | T3 test |
| new reply while the panel is closed / open | `1 new` / no badge | D9 | T2, T3 test + live |
| 390 px | no horizontal scroll | D5 | live |
| other view types (context, pinned, notifications, thread) | unchanged | D1 | T3 test |

## Blast radius (`git grep` on 59954a0b, non-test)
| symbol | hits | mapped to |
|---|---|---|
| `renderTimelineList` | 3 callers: `TimelineView`, `ThreadView`, `EventContextModal` | T3 (only `TimelineView` changes) |
| `small_threads` / `smallThreads` | `timelineutil`, `TimelineEvent`, `preferences.ts` | T3: still used by the "context" view; text updated |
| `data-event-id` lookups | `jumpToEvent.tsx`, `TextMessageBody.tsx:95` (closest, unaffected) | T4 |
| `jumpToEvent` / `jumpToEventInView` | `MainScreen`, `RoomView`, `ReplyBody`, `TimelineEvent`, `PinnedEventsBody` | T4, signatures unchanged |
| `jumpToEvent.test.tsx` store mocks lack `eventsByID` | 1 file | T4 (mock gains `eventsByID`) |
| `div.timeline-list > div.date-separator` | `StylePreferences.tsx:97` | T1: class and parent kept |
| `editTargets` (4 hits), reply-select on `room.timeline` (6 hits) | `MessageComposer.tsx:476-521`; same block in the live `vim-keys` patch | T4b |
| `receipt_flattening` | `timelineutil`, `TimelineEvent`, `hitypes.ts:157` | T4c |
| `isInThread` | `room.ts` ×2 (thread listener append / overwrite) | T4d |
| `useReadReceipts` | `ReadReceipts.tsx`, `hooks.test.tsx` (3 tests) | T4c |
| `pickUnit` / `roundToUnit` / `formatLastSeen` | `EncryptionSettings.tsx` only | T1 |

## Capability ledger
| capability | existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| which thread an event is in | `room.ts::isInThread` (content only) + `getEventThreadRoot` | 2 | `validation.ts::getEventThreadRoot`; `isInThread` calls it | T4d |
| event an edit, reaction or redaction applies to | none | 0 | `validation.ts::getActivityTarget` (ADD), used by drawing and by the reply keys | – |
| show a thread in full | `ThreadView.tsx` in `RightPanel` | 1 | same (REUSE) | – |
| draw thread replies in the main timeline | `small-thread-message` branch of `TimelineEvent` | 1 | `ThreadSummary` for "timeline"; the branch stays only for "context" | – |
| relative time text | `EncryptionSettings.tsx::formatLastSeen` | 1 | `util/reltime.ts` (MOVE) | – |
| date separator | `TimelineEvent.tsx` inline JSX | 1 | `DateSeparator.tsx` (MOVE) | – |
| pick a reply / edit target by key | `MessageComposer.tsx` inline ×4 | 1 | `composertargets.ts` (MOVE) | – |
| build of the live web UI | `chat-stack/scripts/build-gomuks-patched.sh` (tag + patches) | 1 | same (EXTEND: 6th patch, generated from the fork branch) | – |

The patch is dropped when `chat-stack` moves its tag to a release that contains the fork feature; until then it is generated output, not edited by hand.

## Family table
| family | N seen | evidence |
|---|---|---|
| none | 1 | one summary row type; no base class or registry |

## Test ledger
| new test | old tests it overlaps | merge target | consolidate ticket |
|---|---|---|---|
| `validation.test.ts::getEventThreadRoot` | none: `getThreadRoot / isThread` tests take a relation, not an event | – | – |
| `threads.test.ts`, `threadread.test.ts`, `timelineutil.test.tsx`, `ThreadSummary.test.tsx`, `composertargets.test.ts` | none: "thread" occurs in `rpc.test.ts` (RPC param), `room.test.ts` + `room2.test.ts` (`subscribeThread`), `validation.test.ts`; none covers drawing, unread or key targets | – | – |
| `ThreadView.test.tsx` (pending replies in the panel) | none: no test renders `ThreadView` | – | – |
| `room.test.ts` (redacted reply reaches the thread listener) | extends its `subscribeThread` cases | – | – |
| `jumpToEvent.test.tsx`, `hooks.test.tsx`, `datetime.test.ts`, `validation.test.ts` | extended in place | – | – |

## Refactor plan
Moves above (`reltime.ts`, `DateSeparator.tsx`) land first as a `refactor:` commit. `MessageComposer.tsx` is 1088 lines and shrinks through `composertargets.ts`. Other touched files are < 1000 lines (`room.ts` 868, `TimelineEvent.tsx` 426); `size_ratchet.py` must PASS.

## O(N) audit
| place | pattern | plan |
|---|---|---|
| `timelineutil` grouping | per-event scan for its thread | one pass into `Map` by root, O(N) per render |
| `ThreadSummary` participants | distinct senders | `Set`/`Map`, one pass, stop at 3 |
| `ThreadReadState` | per-thread row | `Map` by root |

## Gold plating audit
| item | source |
|---|---|
| pill parts, peek, panel | [U3] probe variant 3 |
| partial row, jump-to-panel, date separator on a partial row, same-sender rule, composer targets, live receipts | needed so collapsing [U2] loses no message and shows no wrong day or author |
| preference text | the old text becomes false |
| not built | new on/off setting, backend counts, per-thread server receipts |

## Failure modes + rollback
- Patch does not apply to `v0.2607.0` → build stops before the symlink swap; live binary untouched.
- Bad live result → `ln -sfn <manifest.previous> ~/.local/bin/gomuks-daemon && systemctl --user restart gomuks-daemon` (documented rollback).

## Plan checks
Independent review (gotcha-coverage, tech-lead, cite-strip, no-dodge): `flow/plans/2026-12-30_slack-like-threads.review.md`.

## Assumptions
- [A1] Question R2 of the brainstorm (keep an inline toggle?) got no direct answer; [U3] picks a variant that is always collapsed, so no toggle is added.

## Ledger
| step | evidence |
|---|---|
| baseline | 1151/1151 vitest, `tsc` clean, eslint 494 old errors (test files) on 59954a0b |
| @V plan r1 | REJECTED @011f37a3, 8 gaps; all addressed in this revision |
| RED | `6ea39d75` by a separate agent: 86 fail on missing behaviour, 1151 old tests pass (pueue 48178) |
| GREEN on RED | pueue 48240: 1247/1248; the 1 failure is the first-item date separator, now fixed in the text above |
| plan review @ca75f17f | REVISE: 2 MUST, 6 SHOULD; all 8 taken into this revision |
| RED 2 | `7cbb2ddc`..`a6b5e783`, same RED agent: 1297 pass, 2 fail (jump without a thread view); GREEN: 1299/1299 (pueue 48677) |
| @V plan r2 | REJECTED @f3747b40, 5 gaps; all taken into this revision (reply keys: `cb74dfce`) |
| plan review @ebaa3a56 | REVISE: 3 MUST, 2 CUT, 2 SHOULD; all 7 taken into this revision; the suite is red on that SHA (10 old jump-timer tests) until RED 3 lands |
| @V plan r3 | APPROVED @1631d5f1 (verifier session a2382e56f00a9a79a, plan only); deploy note: on a bad deploy also revert the `chat-stack` commit |
| RED 3 | `f0343eb5`..`f90745a7`, separate agent; 61 of them fail on `a6b5e783`; 2 jump races found and fixed (`5c19fd60`) |
| GREEN 3 | 1368/1368 @383dbbce, tsc + eslint clean; back-port 462/462 |
| code review @383dbbce | 1 MUST, 2 SHOULD, 4 NIT; first 5 taken as T4e. Not taken: reply keys in an old thread's composer (unchanged behaviour), cap of 50 peeked replies (changes the agreed peek) |
| code review of T4e @8a6ab1a4 | 1 MUST (no follow after a collapsed peek), 2 SHOULD (open peek is one anchor, timer after a room switch); all taken |
| back-port gate | the earlier 462/462 was invalid (copy filter `test` matched `statestore`); real: 481/492, 10 of the 11 fail the same way on v0.2607.0 without the feature (missing upstream functions), 1 is a fixture without `meta` and passes with it |
| RED 4 / GREEN 4 (T4e) | separate agent `f51dc1d5`..`940b1833`; 1412/1412 @4855f49b, tsc + eslint clean |
| live preview 2 (back-port d3abd089, mark-read blocked, 3 rooms) | permalink jump OK with panel closed and open; peek on last row visible; follow state = real position after peek; text being read moves 0 px on history loads (only at the scroll limit up to 22 px); open peek with 87 older replies added: 0 px |
| merge (T5) | `main` 520cf042, pushed; 1412/1412 and tsc clean on `main` |
| back-port + patch (T6) | `backport/v0.2607-slack-threads` d3abd089; v0.2607.0 + 6 patches equals that tree (0 differences); chat-stack PR #119, #120 (own Go temp dir: the host default was on an unmounted disk and the first build failed before the swap) |
| deploy (D7) | bhd-main2 runs `v2607-3415387a69be`, manifest names chat-stack a33450fbe288, sha256 f57e5474…; rollback target `v2607-42e3cafefb56` |
| live D1 | 3 rooms, 500 / 1400 / 303 loaded events: 0 thread replies and 0 thread edits / reactions / redactions drawn flat; 5 / 9 / 4 threads = 5 / 9 / 4 rows; row count = panel count after full history: 25=25, 48=48, 3=3, 2=2 |
| live D2, D3 | row opens the panel, second click closes it; peek adds exactly the replies, Collapse removes them, panel untouched |
| live D4 | threads with an unloaded root show a row with the quoted root and "recent" wording |
| live D5 | desktop light + dark, 390 px: no horizontal overflow, buttons 28-30 px high, 0 console errors; screenshots in the Slack thread (private chats, not in git) |
| live D9 | avatars 1-3, last reply; "N new" goes away after a peek; injected (browser memory only) failed reply: `1 failed` in the row, message with error in the panel, not in the room |
| live D10, D11 | jump and permalink open the panel and highlight, no dialog; 8 reply-key presses pick only drawn messages outside threads |
| live preview 1 (back-port on the live backend, mark-read blocked) | #slack-configuration: 50 rows → 4 threads, unread badge correct; edits of thread replies still drawn → T4d |
