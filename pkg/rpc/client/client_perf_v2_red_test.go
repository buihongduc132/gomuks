// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for TUI image display performance problems P12b and P15.

package client

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"maunium.net/go/mautrix/id"
)

func TestRED_P12_DownloadContextSingleflightAndLimit(t *testing.T) {
	t.Run("singleflight_detached_ctx", func(t *testing.T) {
		payload := []byte("singleflight-media-payload-p12")
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			time.Sleep(40 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(payload)
		}))
		defer srv.Close()

		gc, err := NewGomuksClient(srv.URL)
		if err != nil {
			t.Fatalf("NewGomuksClient: %v", err)
		}
		gc.CacheDir = t.TempDir()

		mxc := id.ContentURI{Homeserver: "example.com", FileID: "sf123"}
		const callers = 8
		results := make([][]byte, callers)
		errs := make([]error, callers)

		ctx0, cancel0 := context.WithCancel(context.Background())
		defer cancel0()

		var wg sync.WaitGroup
		start := make(chan struct{})
		for i := 0; i < callers; i++ {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				<-start
				ctx := context.Background()
				if idx == 0 {
					ctx = ctx0
				}
				results[idx], errs[idx] = gc.DownloadContext(ctx, mxc, false)
			}(i)
		}
		close(start)

		time.AfterFunc(10*time.Millisecond, cancel0)
		wg.Wait()

		if got := hits.Load(); got != 1 {
			t.Fatalf("P12b: expected exactly 1 server request for %d concurrent DownloadContext calls, got %d", callers, got)
		}
		if !errors.Is(errs[0], context.Canceled) {
			t.Fatalf("P12b: caller 0 expected context.Canceled, got %v", errs[0])
		}
		for i := 1; i < callers; i++ {
			if errs[i] != nil {
				t.Fatalf("P12b: caller %d failed after caller 0 cancelled: %v", i, errs[i])
			}
			if !bytes.Equal(results[i], payload) {
				t.Fatalf("P12b: caller %d got payload %q, want %q", i, results[i], payload)
			}
		}
	})

	t.Run("limit_32mib", func(t *testing.T) {
		const totalSize = 33 * 1024 * 1024 // 33 MiB
		chunk := make([]byte, 64*1024)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			remaining := totalSize
			for remaining > 0 {
				n := len(chunk)
				if remaining < n {
					n = remaining
				}
				if _, err := w.Write(chunk[:n]); err != nil {
					return
				}
				remaining -= n
			}
		}))
		defer srv.Close()

		gc, err := NewGomuksClient(srv.URL)
		if err != nil {
			t.Fatalf("NewGomuksClient: %v", err)
		}
		gc.CacheDir = t.TempDir()

		mxc := id.ContentURI{Homeserver: "example.com", FileID: "oversized33m"}
		_, err = gc.DownloadContext(context.Background(), mxc, false)
		if err == nil {
			t.Fatalf("P12b: DownloadContext accepted 33 MiB payload without error; want 32 MiB limit enforced")
		}
	})
}

func TestRED_P15_MediaCacheBoundedEviction(t *testing.T) {
	payloads := map[string][]byte{
		"evict1": bytes.Repeat([]byte("1"), 512),
		"evict2": bytes.Repeat([]byte("2"), 512),
		"evict3": bytes.Repeat([]byte("3"), 512),
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for k, p := range payloads {
			if strings.HasSuffix(r.URL.Path, "/"+k) {
				w.WriteHeader(http.StatusOK)
				_, _ = w.Write(p)
				return
			}
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	gc, err := NewGomuksClient(srv.URL)
	if err != nil {
		t.Fatalf("NewGomuksClient: %v", err)
	}
	cacheDir := t.TempDir()
	gc.CacheDir = cacheDir
	gc.MaxCacheBytes = 1024

	// Create a .tmp-keep file that pruning must leave untouched.
	tmpKeepPath := filepath.Join(cacheDir, ".tmp-keep")
	tmpKeepData := []byte("keep-this-temp-file")
	if err := os.WriteFile(tmpKeepPath, tmpKeepData, 0o600); err != nil {
		t.Fatalf("failed to write .tmp-keep: %v", err)
	}

	mxc1 := id.ContentURI{Homeserver: "example.com", FileID: "evict1"}
	mxc2 := id.ContentURI{Homeserver: "example.com", FileID: "evict2"}
	mxc3 := id.ContentURI{Homeserver: "example.com", FileID: "evict3"}

	for _, mxc := range []id.ContentURI{mxc1, mxc2, mxc3} {
		if _, err := gc.DownloadContext(context.Background(), mxc, false); err != nil {
			t.Fatalf("DownloadContext(%s): %v", mxc, err)
		}
		// Ensure distinct mtimes across writes.
		time.Sleep(25 * time.Millisecond)
	}

	entries, err := os.ReadDir(cacheDir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}

	var totalSize int64
	foundTmpKeep := false
	for _, entry := range entries {
		if entry.Name() == ".tmp-keep" {
			foundTmpKeep = true
			continue
		}
		if strings.HasPrefix(entry.Name(), ".tmp-") || entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			t.Fatalf("entry.Info(%s): %v", entry.Name(), err)
		}
		totalSize += info.Size()
	}

	if !foundTmpKeep {
		t.Fatalf("P15: .tmp-keep file was deleted by cache pruning")
	}
	if gotTmp, err := os.ReadFile(tmpKeepPath); err != nil || !bytes.Equal(gotTmp, tmpKeepData) {
		t.Fatalf("P15: .tmp-keep content altered or unreadable: got %q, err=%v", gotTmp, err)
	}
	if totalSize > 1024 {
		t.Fatalf("P15: total cache size = %d bytes, want <= 1024", totalSize)
	}

	oldestPath := filepath.Join(cacheDir, mediaCacheKey(mxc1, false))
	if _, err := os.Stat(oldestPath); !os.IsNotExist(err) {
		t.Fatalf("P15: oldest cache entry %s was not evicted", oldestPath)
	}
	newestPath := filepath.Join(cacheDir, mediaCacheKey(mxc3, false))
	if _, err := os.Stat(newestPath); err != nil {
		t.Fatalf("P15: newest cache entry %s was unexpectedly evicted: %v", newestPath, err)
	}
}
