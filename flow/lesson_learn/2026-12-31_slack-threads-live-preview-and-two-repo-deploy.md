# Slack-like threads: what only live data showed, and where the live UI comes from

## Context
GOM-5: collapse thread replies into one row. Unit tests were green (1299/1299) before the first look at live rooms.

## Causes and fixes
1. Collapsing only the replies left the timeline flat: 99% of the edits on the live account target thread replies, and each one is drawn as a hidden-event row. Fix: an edit, reaction or redaction is drawn only when its target is drawn (`findHiddenEvents`).
2. The reply key then picked events that are not drawn. Fix: `getActivityTarget` is shared by drawing and by `composertargets.ts`.
3. A 500 ms timer opened the context modal over a slow panel. Fix: `ThreadView` finishes the jump when its load ends (`finishThreadJump`). Do not wait with timers for a load that has an end event.
4. `useReadReceipts` looped forever with a new `extraEvents` array on each render; vitest only said "Worker exited unexpectedly". Fix: compare the result with `equal` before `setState`.
5. `vite preview` of a production build shows a login page: without the `gomuks-frontend-etag` meta tag, which the daemon adds, `web/index.html` starts the in-browser wasm backend. Copy both `gomuks-*` meta tags into the `dist/index.html` of the preview.
6. Loading history moved the text being read by up to 588 px: rows move up with their thread, so the `scrollHeight` difference is wrong, and Chrome changes `scrollTop` on its own while rows move. Fix: compare viewport positions of the visible rows (`scrollanchor.ts`).
7. A height change alone fires no scroll event, so a flag set on open stays wrong after close. Fix: measure (`isAtBottom`), do not set.
8. A test gate gave a false 462/462: `grep test` also matched the folder `statestore` and copied feature code over the back-port. Filter on `\.test\.`.

## Live UI
The live web UI is NOT built from this repo's `main`. `chat-stack` builds upstream `v0.2607.0` + `vendor-patches/gomuks-*.patch` (`scripts/build-gomuks-patched.sh`, `scripts/deploy-gomuks-binary.sh`). A web feature needs a back-port branch here (`backport/v0.2607-*`) and a generated patch there.

## Preview on live data without side effects
Block every command except `get_*`, `paginate*`, `ping`, `search_*` in `WebSocket.prototype.send` with an init script, or opening a room marks it as read.
