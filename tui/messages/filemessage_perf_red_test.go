// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for TUI image display performance problems P1-P6.

package messages

import (
	"bytes"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"go.mau.fi/mauview"
	"maunium.net/go/mautrix/event"

	"go.mau.fi/gomuks/tui/config"
)

type blockingOSCWriter struct {
	startedOnce sync.Once
	started     chan struct{}
	unblock     chan struct{}
}

func (w *blockingOSCWriter) Write(p []byte) (int, error) {
	w.startedOnce.Do(func() {
		close(w.started)
	})
	<-w.unblock
	return len(p), nil
}

func TestRED_P1_DrawDoesNotHoldMutexDuringTTYIO(t *testing.T) {
	pngData := createTestPNGBytes(64, 48)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p1.png",
		URL:     "mxc://matrix.example.com/p1",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "iterm2",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	uiMsg.CalculateBuffer(prefs, 80)

	simScreen := newSimulationScreen(100, 40)
	proxy := mauview.NewProxyScreen(simScreen, 2, 2, 70, fileMsg.Height())

	bw := &blockingOSCWriter{
		started: make(chan struct{}),
		unblock: make(chan struct{}),
	}
	var unblockOnce sync.Once
	unblock := func() {
		unblockOnce.Do(func() {
			close(bw.unblock)
		})
	}
	SetOSCOutputWriter(bw)
	defer func() {
		unblock()
		SetOSCOutputWriter(nil)
	}()

	drawDone := make(chan struct{})
	go func() {
		defer close(drawDone)
		fileMsg.Draw(proxy, uiMsg)
	}()

	select {
	case <-bw.started:
	case <-time.After(1 * time.Second):
		t.Fatal("timed out waiting for Draw to enter OSC output writer")
	}

	heightDone := make(chan int, 1)
	go func() {
		heightDone <- fileMsg.Height()
	}()

	select {
	case <-heightDone:
	case <-time.After(100 * time.Millisecond):
		unblock()
		<-drawDone
		t.Fatal("FileMessage.Height() blocked while Draw was performing TTY I/O (mutex held across I/O)")
	}

	unblock()
	<-drawDone
}

func TestRED_P2_RenderCacheBounded(t *testing.T) {
	pngData := createTestPNGBytes(200, 100)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p2.png",
		URL:     "mxc://matrix.example.com/p2",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "halfblocks",
		ImagePreviewMaxWidth:  100,
		ImagePreviewMaxHeight: 100,
	}

	for w := 40; w <= 78; w += 2 {
		uiMsg.CalculateBuffer(prefs, w)
	}

	if got := len(fileMsg.RenderCache()); got > 4 {
		t.Fatalf("renderCache grew unboundedly: got %d entries, want <= 4", got)
	}
}

func TestRED_P3_ValidateImageSafetyRunsOncePerImage(t *testing.T) {
	pngData := createTestPNGBytes(10, 10)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p3.png",
		URL:     "mxc://matrix.example.com/p3",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	// Corrupt byte 0 of imageData to detect if CalculateBuffer re-runs ValidateImageSafety.
	fileMsg.mu.Lock()
	fileMsg.imageData[0] = 0
	fileMsg.mu.Unlock()

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "iterm2",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	uiMsg.CalculateBuffer(prefs, 80)

	if err := fileMsg.ImageError(); err != nil {
		t.Fatalf("CalculateBuffer re-ran ValidateImageSafety on already-validated image: %v", err)
	}
}

func TestRED_P4_ITerm2DoesNotRenderHalfBlocksEagerly(t *testing.T) {
	pngData := createTestPNGBytes(64, 48)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p4.png",
		URL:     "mxc://matrix.example.com/p4",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "iterm2",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	uiMsg.CalculateBuffer(prefs, 80)

	if got := len(fileMsg.RenderCache()); got != 0 {
		t.Fatalf("iterm2 CalculateBuffer eagerly rendered half-blocks into renderCache: got %d entries, want 0", got)
	}
}

func TestRED_P5_KittyImageDeletedOnReplaceOrClear(t *testing.T) {
	pngData := createTestPNGBytes(64, 48)
	otherPNG := createTestPNGBytes(32, 32)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p5.png",
		URL:     "mxc://matrix.example.com/p5",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "kitty",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	uiMsg.CalculateBuffer(prefs, 80)

	var buf bytes.Buffer
	SetOSCOutputWriter(&buf)
	defer SetOSCOutputWriter(nil)

	simScreen := newSimulationScreen(100, 40)
	proxy := mauview.NewProxyScreen(simScreen, 2, 2, 70, fileMsg.Height())
	fileMsg.Draw(proxy, uiMsg)

	fileMsg.mu.RLock()
	oldID := fileMsg.imageID
	fileMsg.mu.RUnlock()
	if oldID == 0 {
		t.Fatal("expected non-zero Kitty imageID after CalculateBuffer+Draw")
	}

	buf.Reset()
	fileMsg.SetImageData(otherPNG)

	emitted := buf.String()
	wantID := fmt.Sprintf("i=%d", oldID)
	if !strings.Contains(emitted, "a=d") || !strings.Contains(emitted, wantID) {
		t.Fatalf("SetImageData did not emit Kitty delete (a=d, %s); got %q", wantID, emitted)
	}
}

func TestRED_P6_ClonePreservesKittyStateAndMask(t *testing.T) {
	pngData := createTestPNGBytes(64, 48)
	content := &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "p6.png",
		URL:     "mxc://matrix.example.com/p6",
	}
	uiMsg, fileMsg := createTestUIMessage(content)
	fileMsg.SetImageData(pngData)

	prefs := config.UserPreferences{
		ImagePreviewProtocol:  "kitty",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	uiMsg.CalculateBuffer(prefs, 80)

	clone := fileMsg.Clone().(*FileMessage)
	if clone.imageID != fileMsg.imageID || clone.imageID == 0 || !bytes.Equal(clone.cachedKitty, fileMsg.cachedKitty) || len(clone.cachedKitty) == 0 {
		t.Fatalf("Clone() dropped Kitty state: orig(id=%d, len=%d) vs clone(id=%d, len=%d)",
			fileMsg.imageID, len(fileMsg.cachedKitty), clone.imageID, len(clone.cachedKitty))
	}
}
