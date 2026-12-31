# Intentions — Slack-like threads in the web timeline (GOM-5)

Verbatim user words. Source: Slack `#gomuks` thread `C0C6U5DB57E:1798436891.162819`. Append only.

- [U1] (2026-12-28) "Make the view of the UI to be like slack thread"
- [U2] (2026-12-28) "Currently the thread keep expand flat-like ; make it like slack. Self colapse in 1 thread and could click to view the side pannel."
- [U3] (2026-12-30) "use hybrid + panel for me."
- [U4] (2026-12-30) "then also implement it for me"
- [U5] (2026-12-30) "Ensure the works in worktree"
- [U6] (2026-12-30) "also commit and push all changes and deploy."
- [U7] (2026-12-30) "Then ensure to clean local worktree after merge."
- [U8] (2026-12-30) "use abw to prove that it is actually after deploy ."

## What [U3] points at
Approved design = variant "3. Hybrid (Collapsed + Inline Peek + Panel)" of the probe
<https://bhd-main2.raven-tuatara.ts.net:18790/gomuks/slack-thread/#layout=hybrid> :
"Collapsed pill by default; click pill to open RightPanel, or click 'Peek' to expand/collapse inline in place."
The pill shows: participant avatars (max 3), reply count, "N new", "N failed", "Last reply …", "View thread ›"; next to it "Peek inline" / "Collapse".
