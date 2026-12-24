# Declarative Plan: TUI Image Display Performance (P1-P8) & Regression Fixes

> Plan ID: `tui-image-perf-p1-p8`
> Method: `plan-declarative` (`10-plan-declarative`)
> Created: 2026-12-24
> Branch: `feat/tui-image-perf` (based on `origin/main` @ `8c595931`)
> Worktree: `.worktrees/tui-image-perf`

## Scope
Fix the 8 TUI image display performance problems (P1-P8) and merge/fix the 4 RED terminal image regression tests from `test/red-terminal-image-regressions-20261007` (`a91347ce`).

### God-File Constraint
`tui/messages/filemessage.go` is 1062 lines (>1000 lines). Per `god-files-treatments`, its line count MUST NOT increase. Extract new helpers (bounded cache, disk cache, lazy rendering, Kitty cleanup) into new sibling files (`tui/messages/filemessage_cache.go`, `tui/messages/filemessage_kitty.go`, `pkg/rpc/client/media_cache.go`).

## Items (P1-P8 + 4 RED Regressions)

1. **P1 — `Draw` holds write mutex across tty I/O**:
   - Problem: `FileMessage.Draw` holds `msg.mu.Lock()` across `emitKitty` / `emitOSC1337` (`tty.Write` / `os.Stdout.Write`), stalling the whole UI on slow terminal / SSH.
   - Fix: Snapshot required draw state and update `lastEmitted`/`lastDrawn*` under `msg.mu.Lock()`, then `msg.mu.Unlock()` BEFORE calling `emitKitty` or `emitOSC1337`.
   - RED test: `TestRED_P1_DrawDoesNotHoldMutexDuringTTYIO` — blocking `oscOutputWriter` during `Draw`; assert `Height()` / `CachedProto()` complete within 100ms.

2. **P2 — `renderCache` unbounded**:
   - Problem: `msg.renderCache` (`map[int][]tstring.TString`) grows without bound across resizes/widths.
   - Fix: Bound `renderCache` to `maxRenderCacheEntries = 2` per `FileMessage` with FIFO/LRU eviction via `renderCacheOrder []int`.
   - RED test: `TestRED_P2_RenderCacheBounded` — call `CalculateBuffer` with 20 distinct widths; assert `len(msg.RenderCache()) <= 2`.

3. **P3 — `ValidateImageSafety` runs 3× per image**:
   - Problem: `ValidateImageSafety` runs in `DownloadPreview`/`SetImageData` and again on every `CalculateBuffer`.
   - Fix: Cache validated `imgConfig image.Config` + `hasImgConfig bool` on `FileMessage` (preserved in `Clone()`, cleared on `SetImageData`/`DownloadPreview` change); `CalculateBuffer` reuses cached `imgConfig` when `hasImgConfig` is true. Add atomic counter `ValidateSafetyCalls` (or test hook) in `termimg` for verification.
   - RED test: `TestRED_P3_ValidateImageSafetyRunsOncePerImage` — `SetImageData` + 2 `CalculateBuffer` calls at different widths; assert `ValidateImageSafety` runs at most once.

4. **P4 — iTerm2 path renders ansimage half-blocks eagerly**:
   - Problem: `ProtocolITerm2` in `CalculateBuffer` eagerly calls `ansimage.NewScaledFromReader` even when image is not clipped.
   - Fix: Remove eager `ansimage.NewScaledFromReader` from `ProtocolITerm2` in `CalculateBuffer`. Render half-blocks lazily in `Draw` only when `isPartiallyClipped` is true (outside `msg.mu.Lock()`), caching the result in bounded `renderCache`.
   - RED test: `TestRED_P4_ITerm2DoesNotRenderHalfBlocksEagerly` — `CalculateBuffer` in `ProtocolITerm2` leaves `len(msg.RenderCache()) == 0`.

5. **P5 — Kitty image IDs never deleted (`a=d`)**:
   - Problem: Replaced/cleared Kitty images never emit `a=d,d=I,i=<id>`, leaking terminal image memory.
   - Fix: Add `termimg.FormatKittyDelete(id uint32, isTmux bool) []byte` (`\x1b_Gq=2,a=d,d=I,i=%d\x1b\\`, tmux-escaped when `isTmux`). Emit delete for previous `imageID` (when `lastEmitted`) in `ClearKittyImage()`, `SetImageData()`, `DownloadPreview()`, and `CalculateBuffer()` when `imageID` is replaced or cleared.
   - RED test: `TestRED_P5_KittyImageDeletedOnReplaceOrClear` — draw Kitty image, then replace/clear; assert `a=d` and `i=<oldID>` emitted.

6. **P6 — `Clone()` drops `cachedKitty`/`imageID`/`mask`**:
   - Problem: `FileMessage.Clone()` omits `cachedKitty`, `imageID`, `mask`, `lastEmitted`, `lastDrawn*`, causing re-transmits and dead placeholders.
   - Fix: Copy `cachedKitty` (deep slice copy), `imageID`, `mask`, `lastEmitted`, `lastDrawnX/Y/W/H`, `imgConfig`, `hasImgConfig`, `renderCacheOrder` in `Clone()`.
   - RED test: `TestRED_P6_ClonePreservesKittyStateAndMask` — `CalculateBuffer` in `ProtocolKitty` + `Clone()`; assert `imageID != 0` and `cachedKitty` preserved.

7. **P7 — `idExtra` always 0 → Kitty ID collisions**:
   - Problem: `NextKittyImageID()` masks `& 0x00FFFFFF`, so `(id >> 24) & 0xFF` (`idExtra`) is always 0.
   - Fix: Seed upper 8 bits (`idExtra`, `1..255`) from process PID/time at package init and increment lower 24 bits (rolling `idExtra` `1..255` on wrap), guaranteeing non-zero `idExtra` and 32-bit uniqueness across sessions.
   - RED test: `TestRED_P7_KittyIDHasNonZeroIdExtra` — assert `(NextKittyImageID() >> 24) & 0xFF != 0` and `CreateKittyPlaceholderBuffer` includes non-zero `idExtra` diacritic.

8. **P8 — No disk cache + `context.TODO()` in `client.go`**:
   - Problem: `GomuksClient.Download` uses `context.TODO()` and has no disk cache, causing refetch every session and non-cancellable downloads.
   - Fix: Add `DownloadContext(ctx context.Context, mxc id.ContentURI, encrypted bool) ([]byte, error)` (with `Download` delegating with a 30s timeout context), add atomic disk cache in `os.UserCacheDir()/gomuks/media` keyed by `sha256(mxc + encrypted)` (with `CacheDir` override for tests), and wire `FileMessage` download cancellation (`CancelDownload()`).
   - RED test: `TestRED_P8_ClientDownloadContextAndDiskCache` — verify cancelled `ctx` aborts download and second download hits disk cache without calling RPC.

9. **4 RED Regressions (`a91347ce`)**:
   - `TestRED_WezTermAutoSelectsITerm2InsteadOfKittyUnicodePlaceholder`: route `isWezTerm` to `ProtocolITerm2` in `picker.go` (direct and tmux passthrough).
   - `TestRED_TmuxKittyPassthroughEscapesInnerStringTerminator`: emit `\x1b\x1b\\\x1b\\` at end of tmux Kitty chunks in `kitty.go`.
   - `TestRED_KittyTransmitPacksOnlyVisibleRGBARows`: pack row-by-row `w*4` bytes when `rgba.Stride != w*4` in `kitty.go`.
   - `TestRED_KittyPlaceholderRejectsUnencodableCoordinates`: return `nil` in `CreateKittyPlaceholderBuffer` if `cols > len(kittyDiacritics)` or `rows > len(kittyDiacritics)`.

## DONE (Definition of Done)
- [ ] All 8 P1-P8 RED tests + 4 `a91347ce` RED tests pass (GREEN).
- [ ] `go test -count=1 ./tui/lib/termimg/... ./tui/messages/... ./pkg/rpc/client/...` passes.
- [ ] `tui/messages/filemessage.go` line count <= 1062.
- [ ] Real TUI run (`gomuks-terminal`) displaying an image captured and verified.
- [ ] Merged to `main` (commit SHA), pushed to `origin/main`, deployed from clean worktree, live binary SHA verified.

## Failure Modes & Rollback
- Failure modes: `picker_test.go` assertions expecting WezTerm->Kitty (update to match `a91347ce` contract); `filemessage_test.go` pre-existing M3 height/clipping issues on `origin/main` (verify delta vs baseline).
- Rollback: `git revert` merge commit on `main` and redeploy previous binary.

## Verification Signals
- `GOCACHE=/tmp/go-build go test -count=1 ./tui/lib/termimg/... ./pkg/rpc/client/... ./tui/messages/...` in pueue (`gomuks:test`).
- `go build ./cmd/gomuks-terminal` succeeds.
- Live TUI image display capture + `git rev-parse HEAD` matching deployed binary manifest.
