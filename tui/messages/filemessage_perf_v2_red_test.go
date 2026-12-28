// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for TUI image display performance problems P10-P12a.

package messages

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"go.mau.fi/mauview"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"go.mau.fi/gomuks/tui/config"
)

func createLargeTestPNGBytes(width, height int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8((x*37 + y*17) & 0xff),
				G: uint8((x*13 + y*53) & 0xff),
				B: uint8((x*29 + y*71) & 0xff),
				A: 255,
			})
		}
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	_ = enc.Encode(&buf, img)
	return buf.Bytes()
}

func TestRED_P10_CalculateBufferCacheHitZeroCopy(t *testing.T) {
	// 600x600 uncompressed RGBA PNG is ~1.4 MiB (> 1 MiB) and well under the 16MP safety limit.
	pngData := createLargeTestPNGBytes(600, 600)
	if len(pngData) < 1024*1024 {
		t.Fatalf("expected >= 1 MiB PNG fixture, got %d bytes", len(pngData))
	}

	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p10-large.png",
		URL:     "mxc://matrix.example.com/p10",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "iterm2",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}

	// Warm the cache at width 80.
	fileMsg.CalculateBuffer(prefs, 80, uiMsg)

	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)

	for i := 0; i < 20; i++ {
		fileMsg.CalculateBuffer(prefs, 80, uiMsg)
	}

	runtime.ReadMemStats(&after)
	allocDelta := after.TotalAlloc - before.TotalAlloc
	const maxAllowedAlloc = 256 * 1024 // 256 KiB
	if allocDelta >= maxAllowedAlloc {
		t.Fatalf("P10: 20 cache-hit CalculateBuffer calls allocated %d bytes (>= %d); imageData is being copied on cache hit",
			allocDelta, maxAllowedAlloc)
	}
}

func TestRED_P11_ResizeSameBBoxReusesPayload(t *testing.T) {
	pngData := createTestPNGBytes(640, 480)

	t.Run("kitty", func(t *testing.T) {
		content := &event.MessageEventContent{
			MsgType: event.MsgImage,
			Body:    "p11-kitty.png",
			URL:     "mxc://matrix.example.com/p11-kitty",
		}
		uiMsg, fileMsg := createTestUIMessage(content)
		fileMsg.SetImageData(pngData)

		prefs := config.UserPreferences{
			ImagePreviewProtocol:  "kitty",
			ImagePreviewMaxWidth:  66,
			ImagePreviewMaxHeight: 16,
		}

		var oscBuf bytes.Buffer
		SetOSCOutputWriter(&oscBuf)
		defer SetOSCOutputWriter(nil)

		// Render at width 120 (clamped bbox = 66x16) and Draw once.
		uiMsg.CalculateBuffer(prefs, 120)
		simScreen := newSimulationScreen(130, 40)
		proxy := mauview.NewProxyScreen(simScreen, 2, 2, 120, fileMsg.Height())
		fileMsg.Draw(proxy, uiMsg)

		fileMsg.mu.RLock()
		idBefore := fileMsg.imageID
		fileMsg.mu.RUnlock()
		if idBefore == 0 {
			t.Fatal("expected non-zero Kitty imageID after initial CalculateBuffer+Draw")
		}
		if oscBuf.Len() == 0 {
			t.Fatal("expected initial Draw to emit Kitty bytes")
		}

		// Resize to width 100 (same clamped bbox 66x16) and Draw again.
		oscBuf.Reset()
		uiMsg.CalculateBuffer(prefs, 100)
		proxy2 := mauview.NewProxyScreen(simScreen, 2, 2, 100, fileMsg.Height())
		fileMsg.Draw(proxy2, uiMsg)

		fileMsg.mu.RLock()
		idAfter := fileMsg.imageID
		fileMsg.mu.RUnlock()

		if idAfter != idBefore {
			t.Fatalf("P11 (kitty): width 120->100 with same bbox allocated new imageID %d (was %d)", idAfter, idBefore)
		}
		if oscBuf.Len() != 0 {
			t.Fatalf("P11 (kitty): width 120->100 with same bbox re-emitted %d Kitty bytes on Draw, want 0", oscBuf.Len())
		}
	})

	t.Run("iterm2", func(t *testing.T) {
		// Caption + URL (~110 chars) fits on 1 line at width 120, wraps to 2 lines at width 100.
		longBody := strings.Repeat("a", 85) + ".png"
		content := &event.MessageEventContent{
			MsgType: event.MsgImage,
			Body:    longBody,
			URL:     "mxc://example.com/p11",
		}
		uiMsg, fileMsg := createTestUIMessage(content)
		fileMsg.SetImageData(pngData)

		prefs := config.UserPreferences{
			ImagePreviewProtocol:  "iterm2",
			ImagePreviewMaxWidth:  66,
			ImagePreviewMaxHeight: 16,
		}

		uiMsg.CalculateBuffer(prefs, 120)
		oscBefore := fileMsg.CachedOSC()
		if len(oscBefore) == 0 {
			t.Fatal("expected non-empty CachedOSC at width 120")
		}
		fileMsg.mu.RLock()
		oscPtrBefore := &fileMsg.cachedOSC[0]
		textH120 := fileMsg.textHeight
		fileMsg.mu.RUnlock()

		// Resize to width 100 (same clamped bbox 66x16).
		uiMsg.CalculateBuffer(prefs, 100)
		oscAfter := fileMsg.CachedOSC()
		fileMsg.mu.RLock()
		var oscPtrAfter *byte
		if len(fileMsg.cachedOSC) > 0 {
			oscPtrAfter = &fileMsg.cachedOSC[0]
		}
		textH100 := fileMsg.textHeight
		fileMsg.mu.RUnlock()

		if !bytes.Equal(oscBefore, oscAfter) || oscPtrBefore != oscPtrAfter {
			t.Fatalf("P11 (iterm2): width 120->100 with same bbox rebuilt cachedOSC instead of reusing it (ptrBefore=%p, ptrAfter=%p)",
				oscPtrBefore, oscPtrAfter)
		}
		if textH100 <= textH120 {
			t.Fatalf("P11 (iterm2): text caption did not re-wrap to width 100 (textHeight@120=%d, textHeight@100=%d)",
				textH120, textH100)
		}
	})
}

func TestRED_P12_DownloadConcurrencyBounded(t *testing.T) {
	pngData := createTestPNGBytes(32, 32)

	t.Run("peak_concurrency_bounded", func(t *testing.T) {
		const total = 16
		var inFlight atomic.Int32
		var peak atomic.Int32

		msgs := make([]*FileMessage, total)
		for i := 0; i < total; i++ {
			content := &event.MessageEventContent{
				MsgType: event.MsgImage,
				Body:    "p12.png",
				URL:     id.ContentURIString("mxc://matrix.example.com/p12-" + string(rune('a'+i))),
			}
			_, fm := createTestUIMessage(content)
			fm.SetDownloadFunc(func(uri id.ContentURI, encrypted bool) ([]byte, error) {
				cur := inFlight.Add(1)
				for {
					prev := peak.Load()
					if cur <= prev || peak.CompareAndSwap(prev, cur) {
						break
					}
				}
				time.Sleep(30 * time.Millisecond)
				inFlight.Add(-1)
				return pngData, nil
			})
			msgs[i] = fm
		}

		var startWg sync.WaitGroup
		start := make(chan struct{})
		for _, fm := range msgs {
			startWg.Add(1)
			go func(m *FileMessage) {
				defer startWg.Done()
				<-start
				m.DownloadPreview()
			}(fm)
		}
		close(start)
		startWg.Wait()

		for _, fm := range msgs {
			fm.WaitDownload()
		}

		if got := peak.Load(); got > 4 {
			t.Fatalf("P12: peak concurrent DownloadPreview executions = %d, want <= 4", got)
		}
	})

	t.Run("cancel_queued_download_non_sticky_error", func(t *testing.T) {
		release := make(chan struct{})
		var releaseOnce sync.Once
		doRelease := func() {
			releaseOnce.Do(func() { close(release) })
		}
		defer doRelease()

		var entered atomic.Int32
		allBlocked := make(chan struct{})
		var allBlockedOnce sync.Once

		// Occupy all 4 download slots.
		blockers := make([]*FileMessage, 4)
		for i := 0; i < 4; i++ {
			content := &event.MessageEventContent{
				MsgType: event.MsgImage,
				Body:    "blocker.png",
				URL:     id.ContentURIString("mxc://matrix.example.com/p12-blk-" + string(rune('0'+i))),
			}
			_, fm := createTestUIMessage(content)
			fm.SetDownloadFunc(func(uri id.ContentURI, encrypted bool) ([]byte, error) {
				if entered.Add(1) == 4 {
					allBlockedOnce.Do(func() { close(allBlocked) })
				}
				<-release
				return pngData, nil
			})
			blockers[i] = fm
			fm.DownloadPreview()
		}

		select {
		case <-allBlocked:
		case <-time.After(1 * time.Second):
			t.Fatal("timed out waiting for 4 blocker downloads to enter")
		}

		// Launch a 5th download which should queue behind the 4 active slots.
		_, queuedMsg := createTestUIMessage(&event.MessageEventContent{
			MsgType: event.MsgImage,
			Body:    "queued.png",
			URL:     "mxc://matrix.example.com/p12-queued",
		})
		queuedMsg.SetDownloadFunc(func(uri id.ContentURI, encrypted bool) ([]byte, error) {
			<-release
			return nil, context.Canceled
		})
		queuedMsg.DownloadPreview()

		// Give goroutine a moment to hit semaphore wait, then cancel it.
		time.Sleep(20 * time.Millisecond)
		queuedMsg.CancelDownload()

		waitDone := make(chan struct{})
		go func() {
			defer close(waitDone)
			queuedMsg.WaitDownload()
		}()

		select {
		case <-waitDone:
		case <-time.After(300 * time.Millisecond):
			doRelease()
			<-waitDone
			t.Fatal("P12: CancelDownload() did not unblock queued download promptly")
		}

		if err := queuedMsg.ImageError(); err != nil {
			t.Fatalf("P12: cancelled download stuck ImageError() = %v, want nil", err)
		}

		doRelease()
		for _, fm := range blockers {
			fm.WaitDownload()
		}
	})
}
