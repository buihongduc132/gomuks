# Plan: TUI Image Loading & Rendering Performance Fixes (P9–P15)

> **Method:** `spb-plan` (`superpower-writing-plans`)
> **Intentions:** `flow/intentions/2026-12-28_tui-image-perf-v2.md` (`[U1]`–`[U6]`)
> **Worktree (pinned):** `/home/bhd/Documents/Projects/bhd/gomuks/.worktrees/tui-image-perf`
> **Branch:** `feat/tui-image-perf-v2`
> **Base SHA:** `34280ceabce9d1ed4ac1b909b71f4ab6c3234ba4` (`origin/main`, `v0.2608.0-bhd3`)
> **Created:** 2026-12-28

## Audit Summary (Previous Implementation on `origin/main` @ `34280cea`)

Previous commit `34280cea` resolved P1–P8 (`flow/plans/tui-image-perf-p1-p8.md`). Full code audit of `origin/main` found **7 remaining performance problems (P9–P15)** in the TUI image loading and rendering path:

| ID | Problem | Evidence (file:line) | Impact |
|---|---|---|---|
| **P9** | Uncached `tmux show -gv allow-passthrough` subprocess fork on every `DetectTerminal()` / `ResolveProtocol("auto")` / `CalculateBuffer()` / `buildKittyImagePayload()` / `emitKittyDelete()` | `tui/lib/termimg/picker.go:58-98`, `tui/messages/filemessage.go:675,786`, `tui/messages/filemessage_kitty.go:83,111` | 50 images in tmux = 50+ subprocess forks (~500–1000ms UI freeze) on every timeline update |
| **P10** | `CalculateBuffer()` allocates and copies full `msg.imageData` BEFORE checking the cache-hit fast return | `tui/messages/filemessage.go:655-680` | Multi-MB throwaway allocations per image on every `MessageView.update()` cache hit |
| **P11** | Width-change cache miss when clamped cell bbox `(bbox.Cols, bbox.Rows)` is unchanged + iTerm2 `PreDownscaleForPTY` re-runs `ValidateImageSafety` and re-encodes on every resize | `tui/messages/filemessage.go:678,740-807`, `tui/lib/termimg/osc1337.go:89-105` | Terminal resize (e.g. 120→119 cols where bbox stays 66×16) re-decodes, Lanczos-resizes, re-encodes, allocates new Kitty ID, and re-transmits over PTY |
| **P12** | Unbounded concurrent `DownloadPreview()` goroutines + no in-flight MXC deduplication + no `io.LimitReader` cap in `DownloadContext` | `tui/messages/filemessage.go:421`, `pkg/rpc/client/client.go:223-250` | Opening/paginating image-heavy room floods RPC/disk concurrently; duplicate MXCs download N times; unbounded response read before safety check |
| **P13** | `CancelDownload()`, `ClearKittyImage()`, `ClearMask()` are never called on room unload | `tui/room-view.go:136-139` (`Unload`), `tui/message-view.go` | Switching rooms leaks in-flight downloads, Kitty terminal graphics memory, and stale OSC masks |
| **P14** | `RequestRedraw` storm: every completed download immediately invokes `InvalidateTimeline()` + `Render()` with zero coalescing | `tui/view-main.go:85-93` | Burst of N image completions triggers N full timeline rebuilds + N full redraws |
| **P15** | `media_cache.go` disk cache has no size cap or eviction | `pkg/rpc/client/media_cache.go:59-96` | Unbounded disk growth in `~/.cache/gomuks/media` |

---

## Capability ledger

| capability (verb+object) | every existing impl (path::fn, table, cron, route, external system) | N | survivor | retire item id |
|---|---|---|---|---|
| detect tmux passthrough | `tui/lib/termimg/picker.go::defaultCheckTmuxPassthrough` | 1 | `tui/lib/termimg/picker.go::defaultCheckTmuxPassthrough` (memoized) | — |
| pre-downscale PTY image | `tui/lib/termimg/osc1337.go::PreDownscaleForPTY` | 1 | `tui/lib/termimg/osc1337.go::PreDownscaleForPTY` (delegates to `PreDownscaleForPTYWithConfig`) | — |
| download preview media | `tui/messages/filemessage.go::DownloadPreview` | 1 | `tui/messages/filemessage_download.go::DownloadPreview` (moved from `filemessage.go`) | — |
| cache & fetch RPC media | `pkg/rpc/client/client.go::DownloadContext` + `pkg/rpc/client/media_cache.go::readMediaCache/writeMediaCache` | 1 | `pkg/rpc/client/client.go::DownloadContext` + `pkg/rpc/client/media_cache.go` | — |
| cleanup room images on unload | `tui/room-view.go::Unload` (missing) | 0→1 | `tui/message-view.go::CleanupImages` called by `tui/room-view.go::Unload` | — |
| coalesce image redraws | `tui/view-main.go::NewMainView` (`messages.RequestRedraw`) | 1 | `tui/view-main.go::NewMainView` (`messages.RequestRedraw` coalesced) | — |

## Test ledger

| new test | old tests it overlaps (path::name) | merge target | consolidate ticket |
|---|---|---|---|
| `tui/lib/termimg/picker_perf_red_test.go::TestRED_P9_TmuxPassthroughCachedPerEnv` | `tui/lib/termimg/picker_test.go` | keep separate perf regression file | — |
| `tui/messages/filemessage_perf_v2_red_test.go::TestRED_P10_CalculateBufferCacheHitZeroCopy` | `tui/messages/filemessage_perf_red_test.go` | keep in v2 perf test file | — |
| `tui/messages/filemessage_perf_v2_red_test.go::TestRED_P11_ResizeSameBBoxReusesPayload` | `tui/messages/filemessage_perf_red_test.go::TestRED_P3_ValidateImageSafetyRunsOncePerImage` | keep in v2 perf test file | — |
| `tui/messages/filemessage_perf_v2_red_test.go::TestRED_P12_DownloadConcurrencyBounded` | `tui/messages/filemessage_test.go::TestFileMessage_ConcurrentDownloadDeduplication` | keep in v2 perf test file | — |
| `pkg/rpc/client/client_perf_v2_red_test.go::TestRED_P12_DownloadContextSingleflightAndLimit` | `pkg/rpc/client/client_cache_test.go` | keep in v2 perf test file | — |
| `pkg/rpc/client/client_perf_v2_red_test.go::TestRED_P15_MediaCacheBoundedEviction` | `pkg/rpc/client/client_cache_red_test.go` | keep in v2 perf test file | — |
| `tui/image_perf_v2_red_test.go::TestRED_P13_RoomUnloadCleansUpImages` | `tui/view_main_m3_test.go` | keep in v2 perf test file | — |
| `tui/image_perf_v2_red_test.go::TestRED_P14_RequestRedrawCoalescesBursts` | `tui/view_main_m3_test.go` | keep in v2 perf test file | — |

## Family table

| family | N seen | evidence path/line |
|---|---|---|
| image render protocol payload builders (Kitty, iTerm2, HalfBlocks) | 3 (existing) | `tui/messages/filemessage.go:740-876` (no new protocol added) |

## Reuse table

| Task | Action | Exact path::function | Search evidence (base + recent worktrees) |
|---|---|---|---|
| T1 (P9) | EXTEND | `tui/lib/termimg/picker.go::defaultCheckTmuxPassthrough`, `ResetTmuxPassthroughCache` | `rg DetectTerminal tui/` (21 hits) — no cache exists |
| T2 (P10+P11) | EXTEND | `tui/messages/filemessage.go::CalculateBuffer`, `Clone`, `tui/messages/filemessage_kitty.go::resetImageCacheLocked,ClearKittyImage`, `tui/lib/termimg/osc1337.go::PreDownscaleForPTYWithConfig` | `rg PreDownscaleForPTY tui/` (11 hits) — no bbox cache or config-passing variant exists |
| T3 (P12a) | MOVE+EXTEND | `tui/messages/filemessage.go::DownloadPreview,CancelDownload,WaitDownload,downloadWithContext` → `tui/messages/filemessage_download.go` (adds bounded semaphore + `context.Canceled` non-sticky error handling) | `rg DownloadPreview tui/` (72 hits) — shrinks god-file `filemessage.go` from 1035 to <800 lines |
| T4 (P12b+P15) | EXTEND | `pkg/rpc/client/client.go::DownloadContext`, `pkg/rpc/client/media_cache.go::readMediaCache,writeMediaCache,pruneMediaCache` | `rg DownloadContext pkg/rpc/client/` (4 hits) — no singleflight/limit/eviction exists |
| T5 (P13+P14) | EXTEND | `tui/message-view.go::CleanupImages,update`, `tui/room-view.go::Unload`, `tui/view-main.go::NewMainView,SwitchRoom` | `rg Unload tui/` (2 hits), `rg RequestRedraw tui/` (20 hits) |

## Design Details (Revised per @V Round 1 `[R1]`–`[R5]`)

- **P9 (`picker.go`)**: Memoize `defaultCheckTmuxPassthrough()` keyed by `os.Getenv("TMUX")` under a `sync.Mutex`, plus `ResetTmuxPassthroughCache()` for tests. Keep `tmuxPassthroughChecker` mock override working unchanged (cache lives inside `defaultCheckTmuxPassthrough`). Avoid redundant `DetectTerminal()` calls in `filemessage.go` / `filemessage_kitty.go`.
- **P10 + P11 (`filemessage.go`, `filemessage_kitty.go`, `osc1337.go`)**:
  - Fast-return under `RLock` when `cachedW == width && cachedProto == effectiveProto && bufLen > 0` BEFORE any `imageData` copy.
  - Track `cachedCols`, `cachedRows` on `FileMessage` (preserved in `Clone()`, cleared in `resetImageCacheLocked()` and `ClearKittyImage()`).
  - On width change where `cachedProto == effectiveProto && cachedCols == bbox.Cols && cachedRows == bbox.Rows` and cached payload exists (`cachedKitty` for Kitty, `cachedOSC` for iTerm2, `renderCache[bbox.Cols]` for HalfBlocks): reuse the existing payload & image lines, re-wrap only `textBuf` for the new `width`, **preserve `msg.lastEmitted`** (do NOT reset to `false`), and **defer `imageData` copy until after both exact-width and bbox-hit checks miss**.
  - Add `PreDownscaleForPTYWithConfig(imgData []byte, cfg image.Config, maxW, maxH int)` in `osc1337.go` (`PreDownscaleForPTY` delegates to it) so iTerm2 path reuses cached `imgConfig` without calling `ValidateImageSafety` a second time.
- **P12a (`filemessage_download.go`)**:
  - Move `DownloadPreview`, `CancelDownload`, `WaitDownload`, `downloadWithContext`, `parseGoroutineIDs`, `notifyCallbacks`, `isRoomActive`, `requestRedraw` from `filemessage.go` into `filemessage_download.go`.
  - Gate active downloads with a bounded semaphore (`maxConcurrentDownloads = 4`, configurable via test helper) honoring `ctx.Done()` while waiting for a slot.
  - When `errors.Is(err, context.Canceled)` (e.g., from `CancelDownload()` on room switch), do **NOT** persist `msg.imageErr` (leave `msg.imageErr = nil`) so re-entering the room can retry cleanly.
- **P12b + P15 (`client.go`, `media_cache.go`)**:
  - In `DownloadContext`, deduplicate concurrent in-flight fetches for the same `(mxc, encrypted)` key using an in-flight call table with a **detached fetch context** (cancelled only if ALL waiters cancel, or via ref-counted/timeout context) so caller 1 cancelling does NOT abort caller 2; each waiter still selects on its own `ctx.Done()`.
  - Cap `io.ReadAll` with `io.LimitReader(resp.Body, maxMediaDownloadBytes+1)` (32 MiB) and return an error if exceeded.
  - In `media_cache.go`, touch mtime on cache hit (`os.Chtimes`), and on `writeMediaCache` prune oldest files when total size exceeds `MaxCacheBytes` (default 100 MiB, configurable on `GomuksClient` for tests). `pruneMediaCache` skips `.tmp-*` files and directories and ignores `os.ErrNotExist` for concurrency safety.
- **P13 (`filemessage_kitty.go`, `message-view.go`, `room-view.go`)**:
  - In `ClearKittyImage()`: zero `imageID`, `cachedKitty`, `lastEmitted`, **AND reset `cachedWidth = 0`, `cachedCols = 0`, `cachedRows = 0`**, and call `msg.uiMsg.InvalidateBuffer()` so returning to the room rebuilds and re-transmits Kitty images cleanly.
  - Add `MessageView.CleanupImages()`: iterate unique `*messages.FileMessage` in `msgBuffer` (including `uiMsg.ReplyTo` if its renderer is `*messages.FileMessage`), calling `CancelDownload()`, `ClearKittyImage()`, `ClearMask()`. Call `view.content.CleanupImages()` from `RoomView.Unload()`.
  - On room re-entry (`MessageView.update`), if a `*messages.FileMessage` has `!prefs.DisableDownloads && !prefs.DisableImages` and needs download (`len(imageData) == 0 && imageErr == nil && !downloading`), re-trigger `DownloadPreview()` so previously cancelled downloads recover automatically.
- **P14 (`view-main.go`)**:
  - In `messages.RequestRedraw`, call `cur.MessageView().InvalidateTimeline()` **synchronously** (wait-free atomic store — preserves synchronous test contract `TestMainView_CallbackPointerSafety`) and coalesce **only** `mainView.parent.Render()` behind a 16ms debounce timer (with configurable `redrawCoalesceDelay` for tests).
  - Protect `MainView.currentRoom` access with a mutex or `atomic.Pointer[RoomView]` so background/timer goroutines never race `SwitchRoom`, and stop/guard any pending redraw timer on `SwitchRoom`.

## Refactor plan (God-File Shrink Ratchet)

- `tui/messages/filemessage.go` is currently **1035 lines** (>1000 lines god-file).
- Moving `DownloadPreview`, `CancelDownload`, `WaitDownload`, `downloadWithContext`, `parseGoroutineIDs`, `notifyCallbacks`, `isRoomActive`, `requestRedraw` into new sibling file `tui/messages/filemessage_download.go` shrinks `tui/messages/filemessage.go` by ~250 lines (target **< 800 lines**, strictly `< 1035`).

## O(N) audit

| File / Path | Existing scan / repeated work | Fix |
|---|---|---|
| `tui/messages/filemessage.go::CalculateBuffer` | Full `imageData` byte-slice copy on every cache hit + `DetectTerminal()` subprocess fork per image per `MessageView.update()` | Fast-path cache check before copy; memoize `defaultCheckTmuxPassthrough()` O(1) map/field lookup |
| `tui/message-view.go::CleanupImages` | `msgBuffer` repeats same `*UIMessage` pointer for each line of height | Deduplicate visited `*FileMessage` via `seen := make(map[*messages.FileMessage]struct{})` O(1) lookup |
| `pkg/rpc/client/media_cache.go::pruneMediaCache` | Only runs when total cache size exceeds cap (`MaxCacheBytes`); single `os.ReadDir` + sort by mtime | Bounded O(M log M) only on write when over cap |

## Blast radius

| Symbol | `rg` command | Hit count | Mapped Task |
|---|---|---|---|
| `DetectTerminal` | `rg -n '\bDetectTerminal\b' tui pkg/rpc/client` | 21 | T1 (P9) — return type unchanged |
| `IsTmuxPassthroughSupported` | `rg -n '\bIsTmuxPassthroughSupported\b' tui pkg/rpc/client` | 5 | T1 (P9) — signature unchanged, test mocks still respected |
| `ResolveProtocol` | `rg -n '\bResolveProtocol\b' tui pkg/rpc/client` | 8 | T1 (P9) — signature unchanged |
| `PreDownscaleForPTY` | `rg -n '\bPreDownscaleForPTY\b' tui pkg/rpc/client` | 11 | T2 (P11) — signature unchanged, delegates to `PreDownscaleForPTYWithConfig` |
| `CalculateBuffer` | `rg -n '\bCalculateBuffer\b' tui pkg/rpc/client` | 122 | T2 (P10+P11) — signature unchanged |
| `DownloadPreview` | `rg -n '\bDownloadPreview\b' tui pkg/rpc/client` | 72 | T3 (P12a) — signature unchanged, moved to `filemessage_download.go` |
| `DownloadContext` | `rg -n '\bDownloadContext\b' tui pkg/rpc/client` | 4 | T4 (P12b+P15) — signature unchanged |
| `Unload` | `rg -n '\bUnload\b' tui pkg/rpc/client` | 2 | T5 (P13) — calls `view.content.CleanupImages()` |
| `RequestRedraw` | `rg -n '\bRequestRedraw\b' tui pkg/rpc/client` | 20 | T5 (P14) — signature unchanged, coalesced in `MainView` |

## UI plan: none — pure performance and resource-lifecycle fixes under existing TUI image rendering UI (`[U1]`, `[U2]`).

## Gold plating audit

| Task | Source `[U#]` | Minimal? |
|---|---|---|
| T1 (P9: cache tmux passthrough) | `[U1]`, `[U2]` | Yes — single mutex-guarded cache by `TMUX` env var |
| T2 (P10+P11: zero-copy cache hit + bbox-keyed reuse + no double ValidateImageSafety) | `[U1]`, `[U2]` | Yes — 2 int fields (`cachedCols`, `cachedRows`) + move copy below fast return + config helper |
| T3 (P12a: bounded download semaphore + god-file extract) | `[U1]`, `[U2]` | Yes — 1 buffered channel semaphore (`maxConcurrentDownloads = 4`) in extracted file |
| T4 (P12b+P15: singleflight + 32MiB read cap + bounded disk cache) | `[U1]`, `[U2]` | Yes — lightweight in-flight map + `io.LimitReader` + mtime eviction |
| T5 (P13+P14: `RoomView.Unload` cleanup + coalesced `RequestRedraw`) | `[U1]`, `[U2]` | Yes — 1 `CleanupImages()` method + 16ms coalescing timer |

## DoD, User Stories & Cases

### User Stories
- As a TUI user in tmux, receiving a new message or resizing the terminal does not freeze the UI (`[U1]`, `[U2]`).
- As a TUI user opening/switching image-heavy rooms, downloads are bounded, deduplicated, cancelled on room switch, and cached within a bounded disk quota (`[U1]`, `[U2]`).
- After merge and deploy, the live deployed `gomuks-terminal` binary displays images smoothly, proven via `abw` (`[U5]`, `[U6]`).

### Cases (Trivial + Worst)
1. **P9 trivial/worst**: `DetectTerminal()` called 50× inside tmux → invokes `tmux` subprocess at most once; changing `TMUX` env var invalidates cache; test mock `tmuxPassthroughChecker` still overrides cleanly.
2. **P10 trivial/worst**: `CalculateBuffer()` called 100× at same width on 4MB image → 0 `imageData` copies (`testing.AllocsPerRun` / byte allocs stay near 0).
3. **P11 trivial/worst**: `CalculateBuffer()` called at width 120 then 100 (both clamp to 66×16) in Kitty/iTerm2/HalfBlocks → `ValidateImageSafety` runs 1× total, Kitty `imageID` unchanged, `cachedOSC` pointer/bytes unchanged, `textBuf` still re-wraps to new width.
4. **P12a worst**: 20 concurrent `DownloadPreview()` calls → peak active downloads ≤ `maxConcurrentDownloads` (4); cancelling a queued download unblocks immediately without waiting for a slot.
5. **P12b worst**: 10 concurrent `DownloadContext` calls for same MXC → 1 RPC call; response > 32MiB rejected with error.
6. **P13 worst (including switch-away-and-back)**: `RoomView.Unload()` with active downloads, emitted Kitty images, OSC masks, and reply-to `FileMessage` → all downloads cancelled (without sticking `context.Canceled` in `imageErr`), Kitty delete sequences emitted and `cachedWidth`/`cachedCols`/`cachedRows` reset + buffer invalidated, masks cleared; re-entering room re-triggers download and re-emits Kitty image cleanly.
7. **P14 worst**: 20 rapid `RequestRedraw(roomID)` calls within 5ms → `InvalidateTimeline()` is set synchronously on call 1, while `Render()` is coalesced into ≤ 2 calls (1 after 16ms debounce window), race-free with concurrent `SwitchRoom`.
8. **P15 worst**: Disk cache writes exceeding `MaxCacheBytes` → oldest files evicted so total cache size ≤ `MaxCacheBytes`; `.tmp-*` files and directories are skipped safely.

### Definition of Done
- [x] All RED tests for P9–P15 written & committed by Agent A (`ea212a43`, all 4 packages FAIL before implementation).
- [x] All GREEN fixes for P9–P15 implemented & committed by Agent B (`6eedac56`, review fixes `0d1487c6`); all P1–P15 tests PASS with `-count=1 -race`.
- [x] `tui/messages/filemessage.go` strictly shrinks (`1035 -> 829` lines, `< 1035`).
- [x] Whole-branch code review (`coder-rev`, F1–F6 resolved in `0d1487c6`) + local gate 6a (`pueue` tasks `25295`, `25298`, `25299` in `gomuks:test`) PASS with zero new regressions vs baseline.
- [x] Separate `@V` verifier APPROVE (`98cb0b15` on `6eedac56`, `6b56bf89` on `0d1487c6`); gold-plating diff audit: `visible 10 | mapped 10 | removed 0 | overengineered shrunk 0`.
- [ ] Merged to `origin/main`, deployed via `ops/deploy/deploy-local.sh` (`MODE=client BIN_NAME=gomuks-terminal-dev-local`), live `abw` proof captured, local worktree cleaned up.

## Verification Ledger
- Plan `@V` EXIT: `133c75ee` — APPROVE (`f7bdcf8d`)
- RED commit (Agent A): `ea212a43`
- GREEN commit (Agent B): `6eedac56`
- Code review fixes (`coder-rev` F1–F6): `0d1487c6`
- Step 6a pueue evidence: `gomuks:test` tasks `25295`, `25298`, `25299` (`-count=1 -race` PASS)
- Gold-plating diff audit: `visible 10 | mapped 10 | removed 0 | overengineered shrunk 0`
- Work `@V` APPROVE: `6b56bf89` on `0d1487c6`

### Failure Modes & Rollback
- **Failure modes**: Pre-existing 2 M3 tests in `tui/messages/filemessage_test.go` fail on baseline `34280cea` (unrelated to P9–P15; do not regress any passing test). `branchlet create` is blocked because `/data/worktrees` is unmounted — reusing clean merged worktree `.worktrees/tui-image-perf`.
- **Rollback**: `git revert` merge commit on `origin/main` and redeploy previous `v0.2608.0-bhd3` binary.

## 3 Plan Checks
- **no-dodge**: 0 dodges — every performance defect P9–P15 is fixed at its root path (no env flags, no skips, no legacy copies).
- **gotcha-coverage**: Trivial + worst cases mapped (tmux mock override compatibility, `ctx.Done()` while waiting on semaphore, `textBuf` re-wrap on bbox-unchanged resize, duplicate `*UIMessage` lines in `msgBuffer`, `MaxCacheBytes == 0` default 100MiB).
- **cite-strip-cost-audit**: MINIMAL — every task maps 1:1 to a measured defect in `origin/main` and `[U1]`/`[U2]`; zero speculative features.

## Root-Cause Statement
this is the deepest root cause. Which is the root cause of the TUI image loading and rendering sluggishness (tmux subprocess storm, per-update multi-MB imageData copies, redundant decode/resize/re-emit on bbox-invariant resizes, unbounded concurrent downloads/redraw storms, and leaked room-switch resources) and the peering cache/lifecycle gaps across `termimg`, `tui/messages`, `pkg/rpc/client`, and `tui` view lifecycle. Because `FileMessage` and `MessageView` lacked memoization at the terminal-capability and cell-bbox boundaries, bounded concurrency/coalescing on async media I/O, and lifecycle teardown on room switch, every timeline tick and room transition repeated expensive work synchronously or leaked resources. Verifier verdict: APPROVE (`f7bdcf8d` plan, `6b56bf89` work on `0d1487c6`).
