// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for TUI image display performance problems P13 and P14.

package tui

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
	"go.mau.fi/mauview"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"go.mau.fi/gomuks/pkg/hicli/database"
	"go.mau.fi/gomuks/pkg/rpc/client"
	"go.mau.fi/gomuks/pkg/rpc/store"
	"go.mau.fi/gomuks/tui/config"
	"go.mau.fi/gomuks/tui/messages"
)

func makePerfV2TestPNG(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 180, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

func TestRED_P13_RoomUnloadCleansUpImagesAndRecoversOnReentry(t *testing.T) {
	pngData := makePerfV2TestPNG(64, 48)
	roomID := id.RoomID("!p13:example.com")
	roomStore := store.NewRoomStore(nil, &database.Room{ID: roomID})

	// 1. Kitty FileMessage (active emitted Kitty image)
	kittyUI := messages.NewFileMessage(roomStore, nil, &database.Event{ID: "$kitty:example.com"}, &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "kitty.png",
		URL:     "mxc://example.com/p13-kitty",
	})
	kittyMsg := kittyUI.Renderer.(*messages.FileMessage)
	kittyMsg.SetImageData(pngData)

	// 2. iTerm2 FileMessage (active OSC mask)
	itermUI := messages.NewFileMessage(roomStore, nil, &database.Event{ID: "$iterm:example.com"}, &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "iterm.png",
		URL:     "mxc://example.com/p13-iterm",
	})
	itermMsg := itermUI.Renderer.(*messages.FileMessage)
	itermMsg.SetImageData(pngData)

	// 3. In-flight download FileMessage backed by a blocking httptest server
	reqStarted := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-reqStarted:
		default:
			close(reqStarted)
		}
		<-r.Context().Done()
	}))
	defer srv.Close()

	gc, err := client.NewGomuksClient(srv.URL)
	if err != nil {
		t.Fatalf("NewGomuksClient: %v", err)
	}
	gc.CacheDir = t.TempDir()

	dlUI := messages.NewFileMessage(roomStore, gc, &database.Event{ID: "$dl:example.com"}, &event.MessageEventContent{
		MsgType: event.MsgImage,
		Body:    "inflight.png",
		URL:     "mxc://example.com/p13-inflight",
	})
	dlMsg := dlUI.Renderer.(*messages.FileMessage)
	defer func() {
		dlMsg.CancelDownload()
		dlMsg.WaitDownload()
	}()

	var oscBuf bytes.Buffer
	messages.SetOSCOutputWriter(&oscBuf)
	defer messages.SetOSCOutputWriter(nil)

	sim := tcell.NewSimulationScreen("")
	_ = sim.Init()
	sim.SetSize(120, 50)

	kittyPrefs := config.UserPreferences{
		ImagePreviewProtocol:  "kitty",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	kittyUI.CalculateBuffer(kittyPrefs, 80)
	kittyProxy := mauview.NewProxyScreen(sim, 2, 2, 80, kittyMsg.Height())
	kittyMsg.Draw(kittyProxy, kittyUI)
	if oscBuf.Len() == 0 {
		t.Fatal("expected initial Kitty Draw to emit sequence")
	}

	itermPrefs := config.UserPreferences{
		ImagePreviewProtocol:  "iterm2",
		ImagePreviewMaxWidth:  66,
		ImagePreviewMaxHeight: 16,
	}
	itermUI.CalculateBuffer(itermPrefs, 80)
	itermProxy := mauview.NewProxyScreen(sim, 2, 20, 80, itermMsg.Height())
	itermMsg.Draw(itermProxy, itermUI)
	if itermMsg.CurrentMask() == nil {
		t.Fatal("expected iTerm2 Draw to establish an active mask")
	}

	dlMsg.DownloadPreview()
	select {
	case <-reqStarted:
	case <-time.After(1 * time.Second):
		t.Fatal("timed out waiting for in-flight download to reach server")
	}

	roomView := &RoomView{
		Room: roomStore,
		content: &MessageView{
			msgBuffer: []*messages.UIMessage{kittyUI, kittyUI, itermUI, dlUI},
		},
		unlistenTimeline: func() {},
		unlistenMeta:     func() {},
	}

	// Act: Unload the room view.
	oscBuf.Reset()
	roomView.Unload()

	// Assert 1: Kitty delete sequence emitted.
	if !strings.Contains(oscBuf.String(), "a=d") {
		t.Fatalf("P13: RoomView.Unload() did not emit Kitty delete (a=d); got %q", oscBuf.String())
	}

	// Assert 2: OSC mask cleared.
	if itermMsg.CurrentMask() != nil {
		t.Fatalf("P13: RoomView.Unload() did not clear iTerm2 ImageMask")
	}

	// Assert 3: In-flight download cancelled and ImageError() == nil.
	waitDone := make(chan struct{})
	go func() {
		defer close(waitDone)
		dlMsg.WaitDownload()
	}()
	select {
	case <-waitDone:
	case <-time.After(500 * time.Millisecond):
		dlMsg.CancelDownload()
		<-waitDone
		t.Fatal("P13: RoomView.Unload() did not cancel in-flight download")
	}
	if dlErr := dlMsg.ImageError(); dlErr != nil {
		t.Fatalf("P13: cancelled download stuck ImageError() = %v, want nil", dlErr)
	}

	// Assert 4: Re-entry recovery — CalculateBuffer + Draw on Kitty FileMessage rebuilds & re-emits Kitty bytes.
	oscBuf.Reset()
	kittyUI.CalculateBuffer(kittyPrefs, 80)
	kittyProxy2 := mauview.NewProxyScreen(sim, 2, 2, 80, kittyMsg.Height())
	kittyMsg.Draw(kittyProxy2, kittyUI)
	if oscBuf.Len() == 0 || !strings.Contains(oscBuf.String(), "\x1b_G") {
		t.Fatalf("P13: after Unload(), re-entering room did not rebuild & re-emit Kitty bytes; got %q", oscBuf.String())
	}
}

func TestRED_P14_RequestRedrawCoalescesBursts(t *testing.T) {
	app := mauview.NewApplication()
	gmx := &GomuksTUI{
		app:    app,
		Config: &config.Config{},
	}
	_ = gmx.NewMainView()

	roomID := id.RoomID("!p14:example.com")
	matchingRoom := &RoomView{
		Room:    &store.RoomStore{ID: roomID},
		content: &MessageView{},
	}
	gmx.MainView.currentRoom = matchingRoom

	renderCount := func() int {
		return reflect.ValueOf(app).Elem().FieldByName("updates").Len()
	}

	// First call must set invalidated synchronously.
	messages.RequestRedraw(roomID)
	if !matchingRoom.content.invalidated.Load() {
		t.Fatalf("P14: RequestRedraw did not set invalidated=true synchronously after call 1")
	}

	// Fire 19 more rapid calls (20 total).
	for i := 0; i < 19; i++ {
		messages.RequestRedraw(roomID)
	}

	time.Sleep(60 * time.Millisecond)

	got := renderCount()
	if got < 1 || got > 2 {
		t.Fatalf("P14: 20 rapid RequestRedraw calls produced %d Render() calls, want >= 1 and <= 2 (coalesced)", got)
	}
}
