// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for client media disk cache (P8).

package client

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"maunium.net/go/mautrix/id"
)

func TestRED_P8_ClientDownloadUsesDiskCache(t *testing.T) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())

	payload := []byte("cached-media-bytes")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	gc, err := NewGomuksClient(srv.URL)
	if err != nil {
		t.Fatalf("NewGomuksClient: %v", err)
	}

	mxc := id.ContentURI{Homeserver: "example.com", FileID: "abc123"}
	got1, err := gc.Download(mxc, false)
	if err != nil {
		t.Fatalf("first Download failed: %v", err)
	}
	if !bytes.Equal(got1, payload) {
		t.Fatalf("first Download mismatch: got %q, want %q", got1, payload)
	}

	srv.Close()

	got2, err := gc.Download(mxc, false)
	if err != nil {
		t.Fatalf("second Download after server close failed (no disk cache): %v", err)
	}
	if !bytes.Equal(got2, payload) {
		t.Fatalf("second Download mismatch: got %q, want %q", got2, payload)
	}
}
