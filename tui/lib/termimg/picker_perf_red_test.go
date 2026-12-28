// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for TUI image display performance problem P9.

package termimg

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRED_P9_TmuxPassthroughCachedPerEnv(t *testing.T) {
	clearEnvs(t)

	origChecker := tmuxPassthroughChecker
	tmuxPassthroughChecker = defaultCheckTmuxPassthrough
	t.Cleanup(func() {
		tmuxPassthroughChecker = origChecker
	})

	tmpDir := t.TempDir()
	counterFile := filepath.Join(tmpDir, "tmux-calls.log")
	fakeTmux := filepath.Join(tmpDir, "tmux")
	script := fmt.Sprintf("#!/bin/sh\necho call >> %q\necho on\n", counterFile)
	if err := os.WriteFile(fakeTmux, []byte(script), 0o755); err != nil {
		t.Fatalf("failed to write fake tmux script: %v", err)
	}

	origPath := os.Getenv("PATH")
	t.Setenv("PATH", tmpDir+string(os.PathListSeparator)+origPath)
	t.Setenv("TMUX", "/tmp/tmux-p9-test,123,0")
	t.Setenv("TERM_PROGRAM", "WezTerm")

	countCalls := func() int {
		data, err := os.ReadFile(counterFile)
		if os.IsNotExist(err) {
			return 0
		}
		if err != nil {
			t.Fatalf("failed to read counter file: %v", err)
		}
		trimmed := strings.TrimSpace(string(data))
		if trimmed == "" {
			return 0
		}
		return len(strings.Split(trimmed, "\n"))
	}

	for i := 0; i < 10; i++ {
		cap := DetectTerminal()
		if !cap.IsTmux || !cap.TmuxPassthrough || cap.Protocol != ProtocolITerm2 {
			t.Fatalf("call %d: unexpected capability %+v (want IsTmux=true, TmuxPassthrough=true, Protocol=iterm2)", i, cap)
		}
	}

	if got := countCalls(); got > 1 {
		t.Fatalf("P9: DetectTerminal invoked tmux %d times for unchanged TMUX env, want <= 1", got)
	}
	if got := countCalls(); got != 1 {
		t.Fatalf("P9: expected fake tmux to be invoked once, got %d", got)
	}

	// Change TMUX env var; cache must invalidate and re-check exactly once for the new value.
	t.Setenv("TMUX", "/tmp/tmux-p9-test-2,456,0")
	for i := 0; i < 5; i++ {
		cap := DetectTerminal()
		if !cap.IsTmux || !cap.TmuxPassthrough || cap.Protocol != ProtocolITerm2 {
			t.Fatalf("post-change call %d: unexpected capability %+v", i, cap)
		}
	}

	if got := countCalls(); got != 2 {
		t.Fatalf("P9: after TMUX env change, expected exactly 2 total tmux invocations (1 per TMUX value), got %d", got)
	}
}
