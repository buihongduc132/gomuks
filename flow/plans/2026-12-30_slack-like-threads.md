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

## Contract (final signatures)
| File | Symbol |
|---|---|
| MOVE → `web/src/util/reltime.ts` (from `ui/settings/EncryptionSettings.tsx`: unit constants, `pickUnit`, `roundToUnit`, `formatLastSeen`) | `export const MINUTE: number` · `export function formatTimeSince(msSince: number): string` ("5 minutes ago") |
| EXTEND `web/src/util/datetime.ts` | `export const isSameDay = (a: Date, b: Date): boolean` (local date) |
| EXTEND `web/src/util/validation.ts` | `export function getEventThreadRoot(evt?: MemDBEvent \| null): EventID \| undefined` — content relation, else `relation_type === "m.thread"` + `relates_to` (survives redaction) |
| ADD `web/src/ui/timeline/threads.ts` | `export interface CollapsedThread { root: EventID; replies: MemDBEvent[]; rootVisible: boolean }` · `export function collectThreads(entries: (MemDBEvent \| null)[], isHidden: (evt: MemDBEvent) => boolean): Map<EventID, CollapsedThread>` |
| ADD `web/src/api/statestore/threadread.ts` | `export class ThreadReadState { init(timeline: (MemDBEvent \| null)[], unreadMessages: number): void; unreadCount(root: EventID, replies: MemDBEvent[], ownUserID: UserID): number; markRead(root: EventID, replies: MemDBEvent[]): void }` |
| EXTEND `web/src/api/statestore/room.ts` | `readonly threadRead = new ThreadReadState()` on `RoomStateStore` |
| MOVE → `web/src/ui/timeline/DateSeparator.tsx` (from `TimelineEvent.tsx`) | `const DateSeparator = ({ date }: { date: Date })` |
| ADD `web/src/ui/timeline/ThreadSummary.tsx` + `.css` | `const ThreadSummary = ({ thread, prevEvt, isOpen }: { thread: CollapsedThread; prevEvt: MemDBEvent \| null; isOpen: boolean })` (default export) |
| EXTEND `web/src/ui/timeline/timelineutil.tsx` | `renderTimelineList(viewType, timeline, prefs, { prevEventOverride?, openThread?: EventID })` |
| EXTEND `web/src/ui/util/jumpToEvent.tsx` | shared fallback used by `jumpToEvent` + `jumpToEventInView` |

### Behaviour the signatures do not fix
- `collectThreads`: keeps entry order; drops null, hidden and redacted replies; `rootVisible` = root is in `entries`, not hidden and not itself a thread reply; a thread with 0 kept replies is absent.
- `renderTimelineList`, `viewType === "timeline"` only: a thread reply draws nothing and its receipts flatten into the previous visible event (same path as `shouldHide`). Root visible → `ThreadSummary` directly after the root's `TimelineEvent`. Root not visible → `ThreadSummary` at the first loaded reply, and that reply becomes `prevEvt`. All other view types are unchanged.
- `TimelineEvent`: a message whose `prevEvt` is a thread reply in the "timeline" view never merges as `same-sender`.
- `ThreadReadState.init` acts once, on the first non-empty timeline: walks from the newest event over `unread_type & Normal` events until `unreadMessages` are counted; everything older is read. `unreadCount` = replies not by me, newer than max(baseline, marked row, my last reply in the thread). `markRead` stores the newest reply row, never moves backwards.
- `ThreadSummary`: panel button calls `mainScreen.setRightPanel({ type: "thread", threadRoot })` (same call twice closes, existing behaviour). Peek renders `renderTimelineList("thread", replies, prefs)` in place. Panel open or peek open → `markRead`, badge hidden. Relative time refreshes every minute. Root not visible → quoted root (`ReplyIDBody`) above the row, plus the date separator when the day changes.
- Jump fallback: known event is a thread reply and its panel is not open → open the panel, then highlight the event inside `div.thread-view` after 500 ms (existing retry pattern). Else the context modal, as today.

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
| pill failed | `{n} failed` | your replies that were not sent |
| pill time | `Last reply just now` / `Last reply 5 minutes ago` (tooltip = full time) | age of the newest reply |
| pill action | `View thread ›` | opens the panel |
| peek button | `Peek inline` / `Collapse` | open / close replies in place |
| settings, "Compact thread messages" | `Whether thread messages should be shown as a single line when viewing a message in context.` | the old text describes the flat rows this plan removes |

4. **States:** collapsed, selected (panel open), peeked, unread, failed, partial (root not loaded), root loading (existing `ReplyIDBody` fallback). Real `<button>`s, `aria-expanded` on peek, visible focus ring, target ≥ 24 px, contrast ≥ 4.5:1 light + dark. Desktop 1400 px + 390 px (no horizontal scroll; `View thread ›` drops at ≤ 45 rem).
5. **Guard task:** T3 test asserts the exact copy set and no other text in the row.
6. **UI DoD rows:** D5, D6.

## Tasks
Order: scaffold → RED (agent A) in parallel with GREEN (agent B, the orchestrator) → merge → review → verify.

- [ ] **T0 Scaffold** [U4] — contract files with final signatures, bodies throw. Commit.
- [ ] **T1 Helpers** [U2] — REUSE/MOVE `reltime.ts` (`refactor:` commit), `isSameDay`, `getEventThreadRoot`, `DateSeparator` (MOVE). Tests: `web/src/util/reltime.test.ts`, `datetime.test.ts`, `validation.test.ts`.
- [ ] **T2 Grouping + read state** [U2][U3] — `threads.ts`, `threadread.ts`. Tests beside each file.
- [ ] **T3 Row + wiring** [U2][U3] — `ThreadSummary.tsx/.css`, `timelineutil.tsx`, `TimelineView.tsx` passes `openThread` from `mainScreen.currentRightPanel`, `TimelineEvent.tsx` same-sender rule, preference text. Tests: `ThreadSummary.test.tsx`, `timelineutil.test.tsx`.
- [ ] **T4 Jump** [U2] — `jumpToEvent.tsx`. Tests: extend `jumpToEvent.test.tsx`.
- [ ] **T5 Local gate + merge** [U6] — full vitest, `tsc -b --noEmit`, eslint on touched files, all in pueue `gomuks:web-test`; merge to `main`, re-run on `main`, push.
- [ ] **T6 Deploy** [U6] — `chat-stack` worktree at `origin/main`: ADD `vendor-patches/gomuks-web-slack-threads.patch` (back-port of T1–T4 non-test files to `v0.2607.0`, header names the fork commit), EXTEND `scripts/build-gomuks-patched.sh` patch list, `flow/requirements/gomuks.md`. Before merge: build that tree and drive its UI against the live backend through a local proxy. PR → merge → `scripts/deploy-gomuks-binary.sh`.
- [ ] **T7 Proof** [U8] — abw on `http://100.114.135.99:48311`, checks D1–D6, screenshots to the Slack thread.
- [ ] **T8 Clean** [U7] — remove both worktrees, the temporary clone and the merged branches.

## DoD
- D1 [U2] live room: no thread reply is drawn flat in the main timeline; one row per thread, count equals the replies in the panel for a thread whose root is loaded.
- D2 [U2] click the row → right panel shows that thread; click again or × → closes.
- D3 [U3] `Peek inline` shows the replies in place; `Collapse` hides them; the panel is not touched.
- D4 [U2] a reply to a thread whose root is not loaded is still reachable from the main timeline.
- D5 screenshots desktop + 390 px, light + dark; 0 console errors from this feature.
- D6 copy guard test PASS.
- D7 [U6] running binary = `v2607-<hash>` whose manifest names the merged chat-stack commit; the service is active and syncing.
- D8 [U5][U7] work done in worktrees; none left after merge.

## User stories
- S1 As a reader, I scan the room and see one row per thread, so the channel is readable [U1][U2] → D1.
- S2 As a reader, I click the row and read and answer in the side panel [U2] → D2.
- S3 As a reader, I peek at replies in place, so I keep my scroll position [U3] → D3.

## Cases (worst first)
| case | expected | check |
|---|---|---|
| root not loaded, or hidden / redacted root | row at first loaded reply with quoted root, "recent" wording | T3 test, D4 |
| all of the newest page is thread replies | rows fill the view; existing auto-pagination continues | T7 |
| own reply failed to send | `1 failed` on the row | T3 test |
| redacted reply | not drawn flat, not counted | T2 test |
| thread of a thread / two threads pointing at each other | no loop, both get a row | T2 test |
| jump to a collapsed reply (notification, quote, pin) | panel opens, event highlighted | T4 test |
| panel already open on that thread, event older than the loaded page | context modal, panel stays open | T4 test |
| day changes at a partial row | one date separator, correct day | T3 test |
| new reply while the panel is closed / open | `1 new` / no badge | T2, T3 test |
| 390 px | no horizontal scroll | T7 |
| other view types (context, pinned, notifications, thread) | unchanged | T3 test |

## Blast radius (`git grep` on 59954a0b, non-test)
| symbol | hits | mapped to |
|---|---|---|
| `renderTimelineList` | 3 callers: `TimelineView`, `ThreadView`, `EventContextModal` | T3 (only `TimelineView` changes) |
| `small_threads` / `smallThreads` | `timelineutil`, `TimelineEvent`, `preferences.ts` | T3: still used by the "context" view; text updated |
| `data-event-id` lookups | `jumpToEvent.tsx`, `TextMessageBody.tsx:95` (closest, unaffected) | T4 |
| `jumpToEvent` / `jumpToEventInView` | `MainScreen`, `RoomView`, `ReplyBody`, `TimelineEvent`, `PinnedEventsBody` | T4, signatures unchanged |
| `jumpToEvent.test.tsx` store mocks lack `eventsByID` | 1 file | T4 (mock gains `eventsByID`) |
| `div.timeline-list > div.date-separator` | `StylePreferences.tsx:97` | T1: class and parent kept |
| `editTargets`, reply-select on `room.timeline` | `MessageComposer.tsx` | none: already step over undrawn events; composer shows the target |
| `pickUnit` / `roundToUnit` / `formatLastSeen` | `EncryptionSettings.tsx` only | T1 |

## Capability ledger
| capability | existing impl | N | survivor | retire item id |
|---|---|---|---|---|
| show a thread in full | `ThreadView.tsx` in `RightPanel` | 1 | same (REUSE) | – |
| draw thread replies in the main timeline | `small-thread-message` branch of `TimelineEvent` | 1 | `ThreadSummary` for "timeline"; the branch stays only for "context" | – |
| relative time text | `EncryptionSettings.tsx::formatLastSeen` | 1 | `util/reltime.ts` (MOVE) | – |
| date separator | `TimelineEvent.tsx` inline JSX | 1 | `DateSeparator.tsx` (MOVE) | – |

## Family table
| family | N seen | evidence |
|---|---|---|
| none | 1 | one summary row type; no base class or registry |

## Test ledger
| new test | old tests it overlaps | merge target | consolidate ticket |
|---|---|---|---|
| all | none — searched `thread`, `timelineutil`, `lastSeen`, `dateSeparator` in `*.test.*` | – | – |

## Refactor plan
Moves above (`reltime.ts`, `DateSeparator.tsx`) land first as a `refactor:` commit. No touched file is > 1000 lines (`room.ts` 868, `TimelineEvent.tsx` 426); `size_ratchet.py` must PASS.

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
| partial row, jump-to-panel, date separator on a partial row, same-sender rule | needed so collapsing [U2] loses no message and shows no wrong day or author |
| preference text | the old text becomes false |
| not built | new on/off setting, backend counts, per-thread server receipts |

## Failure modes + rollback
- Patch does not apply to `v0.2607.0` → build stops before the symlink swap; live binary untouched.
- Bad live result → `ln -sfn <manifest.previous> ~/.local/bin/gomuks-daemon && systemctl --user restart gomuks-daemon` (documented rollback).

## Plan checks (this revision)
| check | result |
|---|---|
| no-dodge | No flag, no skip, no env-only path. The flat branch of `TimelineEvent` is not a kept bad path: only the "context" view (jump target view) draws it, where every message must be visible. The back-port patch is the existing deploy route of the live UI, generated from the merged fork commit; the fork stays the only place the feature is edited. |
| gotcha-coverage | Traced from code: receipts of undrawn events, `prevEvt` grouping, date separators, jump targets, initial page made only of replies, scroll pin, unread baseline, redaction, relation loops, toggle semantics of `setRightPanel`, narrow width. Each has a row in Cases. |
| cite-strip | Cut: on/off setting, backend thread counts, `get_threads` list, per-thread server receipts, animation, highlight colour tokens. Kept items all map in "Gold plating audit". |
| single-authority | `sa_lint.py --strict` rc 0 |

## Assumptions
- [A1] Question R2 of the brainstorm (keep an inline toggle?) got no direct answer; [U3] picks a variant that is always collapsed, so no toggle is added.

## Ledger
| step | evidence |
|---|---|
| baseline | 1151/1151 vitest, `tsc` clean, eslint 494 old errors (test files) on 59954a0b |
