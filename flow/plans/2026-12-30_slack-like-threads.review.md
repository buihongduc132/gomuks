# Plan review: Slack-like threads (GOM-5)

- Reviewed SHA: `ebaa3a56` (plan + `web/src`); earlier review: `ca75f17f`
- Reviewer: independent of the writer. No sub-agents (caller's ban), so the delegation step of gotcha-coverage was done inline.
- Verdict: **REVISE** (3 MUST, 2 CUT, 2 SHOULD)
- Code paths are relative to `web/src` unless they start with `pkg/` or `web/`. "plan:N" = plan line.
- Method: code read + one full vitest run on the reviewed SHA (pueue 48848). No live UI, no back-port build.

## 1. gotcha-coverage

**Verdict: NOT_READY.** A failed edit of a thread reply is not mapped (M3).

- Note: the plan has no closing line for the root-cause and verify gate. Add it after the @V APPROVE.

## 2. tech-lead

**Verdict: REVISE.** The suite is red (M1) and promised tests are missing (M2).

- Ledger recount: "which thread" is now 1 owner (`isInThread` calls `getEventThreadRoot`). "Activity target" has 1 owner. No split brain found.
- `_single-authority-lint.sh --strict`: rc 0, no output.
- Sizes: `MessageComposer.tsx` 1065 (from 1088), `room.ts` 867.

## 3. cite-strip

**Verdict: STRIP 2 small items (C1, C2).** All other new parts are needed and are the simplest form:

| new part | why it stays |
|---|---|
| activity in threads | without it, edit rows of collapsed replies stay flat [U2] |
| `getActivityTarget` shared with reply keys | keys must not pick an undrawn row |
| pending replies in `ThreadView` | the panel is the only place for a failed reply |
| late unread baseline | "N new" is wrong without it |
| `finishThreadJump` | a load-end callback is correct where a timer was not |
| D9 injected failure | the only safe live proof of the failed badge [U8] |

## 4. no-dodge

**Verdict: FAIL, 2 hits.** DONE is claimed without proof on this SHA (M1, M2). The failed-send fix covers replies only, not the same class (M3).

## Findings

| id | class | finding | evidence | smallest fix |
|---|---|---|---|---|
| M1 | MUST | The suite is red on this SHA: 10 failed, 1289 passed. `ebaa3a56` removed the 500 ms timer but left the tests that expect it. plan:224 reports 1299/1299, from before that commit. | pueue 48848: all 10 in `ui/util/jumpToEvent.test.tsx` ("... after 500 ms", "no thread view was rendered"); `git show --stat ebaa3a56` has no test file | RED agent rewrites those cases against `finishThreadJump` (found, not found, no view, other thread); record the new run |
| M2 | MUST | The plan lists tests that do not exist. No committed test covers pending replies in the panel, `isInThread`, `finishThreadJump` / `pendingThreadJump`, or the late baseline. | no `ThreadView.test.tsx` in any branch; no `room.test.ts` change since 59954a0b; `git grep finishThreadJump -- 'web/src/*.test.*'` is empty; `threadread.test.ts:219` asserts only the state before pagination (late-baseline cases are uncommitted in the `-red` worktree at 00:24 UTC); plan:90, 127, 135, 136, 184-185 | Commit those tests and show each FAIL on the code before its fix |
| M3 | MUST | A failed edit, reaction or redaction on a thread reply shows nowhere. The user thinks the correction was sent. Before the activity rule, the main timeline drew that row with its error. | `ui/timeline/timelineutil.tsx:83-86` hides it; `ui/timeline/ThreadView.tsx:46-47` adds only pending events with a thread root (an edit has none); the error icon sits only on the event's own row (`TimelineEvent.tsx` `EventSendStatus`); nothing reads `last_edit.send_error` | Do not hide an own pending event with a real `send_error` (one condition); D1 exception; one test |
| C1 | CUT | The third parameter `hasMoreHistory` of `ThreadReadState.init` changes no count the user sees: with no more history, a new walk over the same rows at or below N gives the same baseline. | `api/statestore/threadread.ts:50,54`; plan:25, plan:44 | Drop the parameter and its argument in `TimelineView.tsx` |
| C2 | CUT | "the `useReadReceipts` cases move to their own file (size limit)": no limit is hit and no such file exists. | `api/statestore/hooks.test.tsx` = 679 lines; plan:186 | Delete the clause |
| S1 | SHOULD | A pending jump stays if the panel closes during the load. The next open of that thread scrolls or opens the context modal unasked. | `ui/util/jumpToEvent.tsx:37-47`; `ThreadView.tsx:67` `.finally` only calls `setLoading`, which does nothing after unmount | In that `.finally`, clear `pendingThreadJump` when `viewRef.current` is null; one test |
| S2 | SHOULD | D9 injection must set sender = own user. With another sender, the room effect sends a read receipt for the fake event id. plan:109 says nothing is sent. | `ui/timeline/TimelineView.tsx` markRead effect (`newestEvent.sender !== client.userID`); a pending row is above all rows | Add "sender = own user" to D9 |

## Earlier findings (ca75f17f)

- Closed in code, test missing (see M2): failed replies in the panel, late baseline, `isInThread`.
- Closed: back-port relative-time copy, back-port test runner, back-port push, D1 wording, Ctrl+Down target.

## Not checked

- Live UI, back-port branch and build, `tsc`, eslint, the live event counts in plan:16.
