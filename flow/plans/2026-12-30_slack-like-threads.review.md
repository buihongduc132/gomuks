# Plan review: Slack-like threads (GOM-5)

- Reviewed SHA: `ca75f17f` (`flow/plans/2026-12-30_slack-like-threads.md`)
- Reviewer: independent of the writer. No sub-agents (caller's ban), so the delegation step of gotcha-coverage was done inline.
- Verdict: **REVISE** (2 MUST, 0 CUT, 6 SHOULD)
- Code paths are relative to `web/src` unless they start with `pkg/` or `web/`. "plan:N" = plan line.
- Method: code read only. No test run, no live UI, no patch apply.

## 1. gotcha-coverage

**Verdict: NOT_READY.** Two cases on the user path are not mapped (M1, M2).

- Note: the plan has no closing line for the root-cause and verify gate. Add it after the @V APPROVE.

## 2. tech-lead

**Verdict: REVISE.** One split brain is missing from the Capability ledger (S1).

- Ledger recount from code: relative time, date separator and key targets each have 1 owner after the moves. "Which thread is this event in" has 2 (S1).
- `_single-authority-lint.sh --strict`: rc 0, no output.
- `MessageComposer.tsx`: 1088 -> 1065 lines, as planned.
- O(N): grouping, participants and read state are one pass or Map lookups. No finding.

## 3. cite-strip

**Verdict: MINIMAL (NO_STRIP_NEEDED).**

- Every task maps to [U1]-[U8] or to a defect that collapsing causes.
- Kept after a challenge: thread-composer scoping in T4b (serves the panel of [U2], costs one expression); T4c (old defect, but collapsing puts far more receipts on that path).

## 4. no-dodge

**Verdict: FAIL, 2 hits.** A second copy stays in the shipped tree (S2). The gate on the shipped tree cannot run as written (S3).

## Findings

| id | class | finding | evidence | smallest fix |
|---|---|---|---|---|
| M1 | MUST | A failed or still-sending thread reply does not show in the panel. The main timeline showed it flat with its error; collapsing removes that. The panel now has nothing; only the pill count and Peek show it. | `ui/timeline/ThreadView.tsx:52-70` fills the panel from `paginateManual` and appends only synced events; `api/client.ts:509-523` puts an outgoing event in `room.pendingEvents` only; `api/statestore/room.ts:505-506` passes it to the thread listener as overwrite, which only maps existing ids (`ThreadView.tsx:66-68`) | `ThreadView` also draws the pending events of this thread; test: failed reply shows in the panel with its error |
| M2 | MUST | "N new" is lost when the first timeline holds fewer unread events than `unread_messages`. Example: 10 unread, 2 arrived after page load. The baseline becomes "oldest of 2", so the 8 older replies count as read when pagination loads them. | `api/statestore/threadread.ts:28-43` freezes the baseline on the first walk; `pkg/hicli/init.go` `getInitialSyncRoom` sends no timeline and `room.ts` `applySync` pushes later live events, so a partial first timeline is normal; `ui/timeline/TimelineView.tsx` loads history only afterwards; plan:39 specifies this ("everything older is read") | Keep the first `unread_messages` value and do not freeze the baseline until that many are counted or history ends; test with partial timeline plus pagination |
| S1 | SHOULD | Two rules decide thread membership. The panel uses content only, so a redaction of a reply never reaches an open panel: the old text stays there. The main timeline no longer shows that reply. | `api/statestore/room.ts:127-133` (`isInThread`) vs `util/validation.ts:66-69` (`getEventThreadRoot`); ledger plan:144-152 has no row | `isInThread` uses `getEventThreadRoot`; add the ledger row and one test |
| S2 | SHOULD | The back-port excludes `EncryptionSettings.tsx`, so the deployed tree keeps its own `pickUnit`/`roundToUnit` next to `util/reltime.ts`. | `git show v0.2607.0:web/src/ui/settings/EncryptionSettings.tsx` `deltaFormatter` :26, `pickUnit` :36, `roundToUnit` :54; plan:87 | In the back-port, replace those lines with the `reltime.ts` import |
| S3 | SHOULD | T6 step 2 "test files copied in and run" cannot run at the tag: no `jsdom` dependency and no `web/vitest.config.ts`. | `git show v0.2607.0:web/package.json` (vitest only); `git cat-file -e v0.2607.0:web/vitest.config.ts` fails; base has both; plan:88 | Name the step: add `jsdom` and `vitest.config.ts` to the temporary gate tree, not to the patch |
| S4 | SHOULD | No step pushes `backport/v0.2607-slack-threads`, yet the vendor patch header names its SHAs and the patch is "generated" from it. [U6] says push all changes. | plan:87, plan:89, plan:154 | Push the back-port branch and keep it until the patch is dropped |
| S5 | SHOULD | D1 "count equals the replies in the panel" fails for a long thread: the panel loads one page. | `ui/timeline/ThreadView.tsx:55-59`, `:109-112` ("Load more history"); plan:95, plan:117 (50-100+ replies per thread) | D1: "after all thread history is loaded in the panel" |
| S6 | SHOULD | New behaviour: Ctrl+Down clears a reply target that is not in the loaded timeline (older reply picked in the panel or context modal). Before, the key left it. A thread message then goes out without the reply. | `ui/composer/composertargets.ts:31-42` returns null for an unknown `from`; `MessageComposer.tsx` now always calls `setReplyTo(... ?? null)`; 59954a0b guarded with `replyToIdx >= 0` | Leave the target when `from` is not found; one test |

## Not checked

- Baseline test counts, live UI, `git apply` of the back-port, rollback command on bhd-main2.
