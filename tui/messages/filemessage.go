// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2025 Tulir Asokan
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

package messages

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"runtime"
	"sync"

	"github.com/gdamore/tcell/v2"
	"go.mau.fi/mauview"
	_ "go.mau.fi/webp"
	_ "golang.org/x/image/bmp"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"go.mau.fi/gomuks/pkg/hicli/database"
	"go.mau.fi/gomuks/pkg/rpc/client"
	"go.mau.fi/gomuks/pkg/rpc/store"
	"go.mau.fi/gomuks/tui/config"
	"go.mau.fi/gomuks/tui/debug"
	"go.mau.fi/gomuks/tui/lib/termimg"
	"go.mau.fi/gomuks/tui/messages/tstring"
)

var (
	// ActiveRoomChecker checks if a given room is currently the active room in the TUI.
	ActiveRoomChecker func(roomID id.RoomID) bool
	// RequestRedraw requests a UI redraw when media finishes downloading for an active room.
	RequestRedraw func(roomID id.RoomID)

	oscOutputWriter io.Writer
)

// SetOSCOutputWriter sets an optional writer destination for emitted OSC 1337 escape sequences (useful for tests).
func SetOSCOutputWriter(w io.Writer) {
	oscOutputWriter = w
}

type FileMessage struct {
	mu sync.RWMutex

	Type event.MessageType
	Body string

	URL         id.ContentURI
	IsEncrypted bool

	ThumbnailURL       id.ContentURI
	ThumbnailEncrypted bool

	eventID id.EventID

	imageData        []byte
	imageErr         error
	imgConfig        image.Config
	hasImgConfig     bool
	buffer           []tstring.TString
	cachedWidth      int
	cachedProto      termimg.Protocol
	cachedOSC        []byte
	cachedKitty      []byte
	imageID          uint32
	renderCache      map[int][]tstring.TString
	renderCacheOrder []int
	textHeight       int

	mask        *termimg.ImageMask
	lastDrawnX  int
	lastDrawnY  int
	lastDrawnW  int
	lastDrawnH  int
	lastEmitted bool

	matrix *client.GomuksClient
	room   *store.RoomStore
	uiMsg  *UIMessage

	downloading       bool
	downloadDone      chan struct{}
	downloadCancel    context.CancelFunc
	pendingCallbacks  []func()
	callbackRunnerGID int64

	downloadFn         func(uri id.ContentURI, encrypted bool) ([]byte, error)
	ActiveRoomChecker  func() bool
	Redraw             func()
	onDownloadComplete func()
}

// NewFileMessage creates a new FileMessage object with the provided values and the default state.
func NewFileMessage(room *store.RoomStore, matrix *client.GomuksClient, evt *database.Event, content *event.MessageEventContent) *UIMessage {
	var url id.ContentURI
	var isEncrypted bool
	if content.File != nil {
		url = content.File.URL.ParseOrIgnore()
		isEncrypted = true
	} else {
		url = content.URL.ParseOrIgnore()
	}

	var thumbURL id.ContentURI
	var thumbEncrypted bool
	if content != nil {
		if info := content.GetInfo(); info != nil {
			if info.ThumbnailFile != nil {
				thumbURL = info.ThumbnailFile.URL.ParseOrIgnore()
				thumbEncrypted = true
			} else if info.ThumbnailURL != "" {
				thumbURL = info.ThumbnailURL.ParseOrIgnore()
				thumbEncrypted = false
			}
		}
	}

	var evtID id.EventID
	if evt != nil {
		evtID = evt.ID
	}

	fileMsg := &FileMessage{
		Type:               content.MsgType,
		Body:               content.Body,
		URL:                url,
		IsEncrypted:        isEncrypted,
		ThumbnailURL:       thumbURL,
		ThumbnailEncrypted: thumbEncrypted,
		eventID:            evtID,
		matrix:             matrix,
		room:               room,
	}

	uiMsg := newUIMessage(room, evt, content, "", fileMsg)
	fileMsg.uiMsg = uiMsg
	return uiMsg
}

// SetUIMessage sets the back-reference to the parent UIMessage.
func (msg *FileMessage) SetUIMessage(uiMsg *UIMessage) {
	msg.mu.Lock()
	defer msg.mu.Unlock()
	msg.uiMsg = uiMsg
}

func (msg *FileMessage) Clone() MessageRenderer {
	msg.mu.RLock()
	defer msg.mu.RUnlock()

	var data []byte
	if msg.imageData != nil {
		data = make([]byte, len(msg.imageData))
		copy(data, msg.imageData)
	}

	var bufCopy []tstring.TString
	if msg.buffer != nil {
		bufCopy = make([]tstring.TString, len(msg.buffer))
		for i, line := range msg.buffer {
			bufCopy[i] = line.Clone()
		}
	}

	var oscCopy []byte
	if msg.cachedOSC != nil {
		oscCopy = make([]byte, len(msg.cachedOSC))
		copy(oscCopy, msg.cachedOSC)
	}

	var kittyCopy []byte
	if msg.cachedKitty != nil {
		kittyCopy = make([]byte, len(msg.cachedKitty))
		copy(kittyCopy, msg.cachedKitty)
	}

	var cacheCopy map[int][]tstring.TString
	if msg.renderCache != nil {
		cacheCopy = make(map[int][]tstring.TString, len(msg.renderCache))
		for k, v := range msg.renderCache {
			lines := make([]tstring.TString, len(v))
			for i, l := range v {
				lines[i] = l.Clone()
			}
			cacheCopy[k] = lines
		}
	}

	var orderCopy []int
	if msg.renderCacheOrder != nil {
		orderCopy = make([]int, len(msg.renderCacheOrder))
		copy(orderCopy, msg.renderCacheOrder)
	}

	var maskCopy *termimg.ImageMask
	if msg.mask != nil {
		mc := *msg.mask
		maskCopy = &mc
	}

	return &FileMessage{
		Type:               msg.Type,
		Body:               msg.Body,
		URL:                msg.URL,
		IsEncrypted:        msg.IsEncrypted,
		ThumbnailURL:       msg.ThumbnailURL,
		ThumbnailEncrypted: msg.ThumbnailEncrypted,
		eventID:            msg.eventID,
		imageData:          data,
		imageErr:           msg.imageErr,
		imgConfig:          msg.imgConfig,
		hasImgConfig:       msg.hasImgConfig,
		buffer:             bufCopy,
		cachedWidth:        msg.cachedWidth,
		cachedProto:        msg.cachedProto,
		cachedOSC:          oscCopy,
		cachedKitty:        kittyCopy,
		imageID:            msg.imageID,
		renderCache:        cacheCopy,
		renderCacheOrder:   orderCopy,
		textHeight:         msg.textHeight,
		mask:               maskCopy,
		lastDrawnX:         msg.lastDrawnX,
		lastDrawnY:         msg.lastDrawnY,
		lastDrawnW:         msg.lastDrawnW,
		lastDrawnH:         msg.lastDrawnH,
		lastEmitted:        msg.lastEmitted,
		matrix:             msg.matrix,
		room:               msg.room,
		uiMsg:              nil, // Linked by UIMessage.Clone() to avoid stale aliasing
		downloadFn:         msg.downloadFn,
		ActiveRoomChecker:  msg.ActiveRoomChecker,
		Redraw:             msg.Redraw,
		onDownloadComplete: msg.onDownloadComplete,
	}
}

func (msg *FileMessage) NotificationContent() string {
	switch msg.Type {
	case event.MsgImage:
		return "Sent an image"
	case event.MsgAudio:
		return "Sent an audio file"
	case event.MsgVideo:
		return "Sent a video"
	case event.MsgFile:
		fallthrough
	default:
		return "Sent a file"
	}
}

func (msg *FileMessage) PlainText() string {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	url := msg.URL.String()
	if msg.matrix != nil {
		url = msg.matrix.GetDownloadURL(msg.URL, msg.IsEncrypted, true)
	}
	return fmt.Sprintf("%s: %s", msg.Body, url)
}

func (msg *FileMessage) String() string {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return fmt.Sprintf(`&messages.FileMessage{Body="%s", URL="%s", Encrypted=%t, HasData=%t}`, msg.Body, msg.URL, msg.IsEncrypted, len(msg.imageData) > 0)
}

func (msg *FileMessage) downloadWithContext(ctx context.Context, uri id.ContentURI, encrypted bool) ([]byte, error) {
	msg.mu.RLock()
	dlFn := msg.downloadFn
	matrixClient := msg.matrix
	msg.mu.RUnlock()

	if dlFn != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return dlFn(uri, encrypted)
	}
	if matrixClient == nil {
		return nil, errors.New("gomuks client not initialized")
	}
	return matrixClient.DownloadContext(ctx, uri, encrypted)
}

// CancelDownload cancels any in-flight preview download.
func (msg *FileMessage) CancelDownload() {
	msg.mu.Lock()
	cancel := msg.downloadCancel
	msg.downloadCancel = nil
	msg.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (msg *FileMessage) isRoomActive() bool {
	msg.mu.RLock()
	checker := msg.ActiveRoomChecker
	room := msg.room
	msg.mu.RUnlock()

	if checker != nil {
		return checker()
	}
	if ActiveRoomChecker != nil && room != nil {
		return ActiveRoomChecker(room.ID)
	}
	if room == nil {
		return true
	}
	return false
}

func (msg *FileMessage) requestRedraw() {
	msg.mu.RLock()
	redraw := msg.Redraw
	room := msg.room
	msg.mu.RUnlock()

	if redraw != nil {
		redraw()
	} else if RequestRedraw != nil && room != nil {
		RequestRedraw(room.ID)
	}
}

func (msg *FileMessage) notifyCallbacks(callbacks []func()) {
	for _, fn := range callbacks {
		if fn != nil {
			fn()
		}
	}
}

func parseGoroutineIDs() (curID int64, parentID int64) {
	var buf [4096]byte
	n := runtime.Stack(buf[:], false)
	stack := buf[:n]

	const gPrefix = "goroutine "
	if bytes.HasPrefix(stack, []byte(gPrefix)) {
		i := len(gPrefix)
		for i < len(stack) && stack[i] >= '0' && stack[i] <= '9' {
			curID = curID*10 + int64(stack[i]-'0')
			i++
		}
	}

	const pPrefix = " in goroutine "
	if idx := bytes.LastIndex(stack, []byte(pPrefix)); idx != -1 {
		i := idx + len(pPrefix)
		for i < len(stack) && stack[i] >= '0' && stack[i] <= '9' {
			parentID = parentID*10 + int64(stack[i]-'0')
			i++
		}
	}
	return curID, parentID
}

func (msg *FileMessage) DownloadPreview(onDone ...func()) {
	// Only proceed if preview is needed (images, or media with thumbnails)
	if msg.Type != event.MsgImage && msg.ThumbnailURL.IsEmpty() {
		msg.notifyCallbacks(onDone)
		return
	}

	msg.mu.Lock()
	// 1. If already downloaded, fire callbacks immediately
	if len(msg.imageData) > 0 || msg.imageErr != nil {
		msg.mu.Unlock()
		msg.notifyCallbacks(onDone)
		return
	}

	// 2. If download is already in-flight, queue callbacks to be executed when it finishes
	if msg.downloading || msg.downloadDone != nil {
		for _, fn := range onDone {
			if fn != nil {
				msg.pendingCallbacks = append(msg.pendingCallbacks, fn)
			}
		}
		msg.mu.Unlock()
		return
	}

	// 3. Start download
	msg.downloading = true
	doneCh := make(chan struct{})
	msg.downloadDone = doneCh
	dlCtx, dlCancel := context.WithCancel(context.Background())
	msg.downloadCancel = dlCancel
	for _, fn := range onDone {
		if fn != nil {
			msg.pendingCallbacks = append(msg.pendingCallbacks, fn)
		}
	}
	msg.mu.Unlock()

	go func(myDone chan struct{}, ctx context.Context, cancel context.CancelFunc) {
		defer cancel()
		var closeOnce sync.Once
		closeDone := func() {
			closeOnce.Do(func() {
				close(myDone)
			})
		}
		curGID, _ := parseGoroutineIDs()
		// Safety defer: guarantee channel closure and callback execution even on panic
		defer func() {
			msg.mu.Lock()
			if msg.downloading || msg.callbackRunnerGID != 0 || msg.downloadDone == myDone {
				msg.downloading = false
				msg.downloadCancel = nil
				msg.callbackRunnerGID = 0
				if msg.downloadDone == myDone {
					msg.downloadDone = nil
				}
				cbs := msg.pendingCallbacks
				msg.pendingCallbacks = nil
				onDoneComplete := msg.onDownloadComplete
				msg.mu.Unlock()
				if onDoneComplete != nil {
					cbs = append(cbs, onDoneComplete)
				}
				msg.notifyCallbacks(cbs)
				closeDone()
			} else {
				msg.mu.Unlock()
			}
		}()

		var data []byte
		var cfg image.Config
		var hasCfg bool
		var err error

		// 1. Try thumbnail first if available
		if !msg.ThumbnailURL.IsEmpty() {
			data, err = msg.downloadWithContext(ctx, msg.ThumbnailURL, msg.ThumbnailEncrypted)
			if err == nil && len(data) > 0 {
				var valErr error
				cfg, valErr = termimg.ValidateImageSafety(bytes.NewReader(data))
				if valErr != nil {
					debug.Print("Thumbnail failed safety validation:", valErr)
					data = nil
					err = valErr
				} else {
					hasCfg = true
				}
			}
		}

		// 2. If thumbnail unavailable or failed, fallback to full media ONLY for event.MsgImage
		if len(data) == 0 && msg.Type == event.MsgImage && !msg.URL.IsEmpty() && ctx.Err() == nil {
			data, err = msg.downloadWithContext(ctx, msg.URL, msg.IsEncrypted)
			if err == nil && len(data) > 0 {
				var valErr error
				cfg, valErr = termimg.ValidateImageSafety(bytes.NewReader(data))
				if valErr != nil {
					debug.Print("Full media failed safety validation:", valErr)
					data = nil
					err = valErr
				} else {
					hasCfg = true
				}
			}
		}

		// 3. Finalize state under lock
		msg.mu.Lock()
		if err != nil && len(data) == 0 {
			debug.Print("Failed to download media preview:", err)
			msg.imageErr = err
			msg.imageData = nil
			msg.imgConfig = image.Config{}
			msg.hasImgConfig = false
		} else if len(data) > 0 {
			msg.imageData = data
			msg.imageErr = nil
			msg.imgConfig = cfg
			msg.hasImgConfig = hasCfg
		}
		delID := msg.resetImageCacheLocked()
		msg.downloadCancel = nil
		if msg.uiMsg != nil {
			msg.uiMsg.InvalidateBuffer()
		}

		// Mark downloading as complete so IsDownloading() returns false
		msg.downloading = false
		msg.mu.Unlock()

		if delID != 0 {
			emitKittyDelete(delID)
		}

		// 4. Trigger redraw if active BEFORE notifying callbacks and BEFORE closing downloadDone
		if msg.isRoomActive() {
			msg.requestRedraw()
		}

		// 5. Notify all callbacks (and any newly queued callbacks in a loop so none are orphaned)
		onDoneInvoked := false
		for {
			msg.mu.Lock()
			cbs := msg.pendingCallbacks
			msg.pendingCallbacks = nil
			if !onDoneInvoked && msg.onDownloadComplete != nil {
				cbs = append(cbs, msg.onDownloadComplete)
				onDoneInvoked = true
			}
			if len(cbs) == 0 {
				msg.callbackRunnerGID = 0
				if msg.downloadDone == myDone {
					msg.downloadDone = nil
				}
				msg.mu.Unlock()
				closeDone()
				break
			}
			msg.callbackRunnerGID = curGID
			msg.mu.Unlock()

			msg.notifyCallbacks(cbs)
		}
	}(doneCh, dlCtx, dlCancel)
}

// WaitDownload blocks until any active background download finishes.
func (msg *FileMessage) WaitDownload() {
	msg.mu.RLock()
	cbGID := msg.callbackRunnerGID
	done := msg.downloadDone
	msg.mu.RUnlock()

	if cbGID != 0 {
		curID, parentID := parseGoroutineIDs()
		if curID == cbGID || parentID == cbGID {
			return
		}
	}

	if done != nil {
		<-done
	}
}

// ImageData returns a copy of the downloaded image data.
func (msg *FileMessage) ImageData() []byte {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	if msg.imageData == nil {
		return nil
	}
	data := make([]byte, len(msg.imageData))
	copy(data, msg.imageData)
	return data
}

// SetImageData sets the image data under write lock.
func (msg *FileMessage) SetImageData(data []byte) {
	var cfg image.Config
	var valErr error
	var hasCfg bool
	if len(data) > 0 {
		cfg, valErr = termimg.ValidateImageSafety(bytes.NewReader(data))
		if valErr == nil {
			hasCfg = true
		}
	}

	msg.mu.Lock()
	if valErr != nil {
		msg.imageData = nil
		msg.imageErr = valErr
		msg.imgConfig = image.Config{}
		msg.hasImgConfig = false
	} else {
		msg.imageData = data
		msg.imageErr = nil
		msg.imgConfig = cfg
		msg.hasImgConfig = hasCfg
	}
	delID := msg.resetImageCacheLocked()
	if msg.uiMsg != nil {
		msg.uiMsg.InvalidateBuffer()
	}
	msg.mu.Unlock()

	if delID != 0 {
		emitKittyDelete(delID)
	}
}

// ImageError returns any image decode/validation error recorded.
func (msg *FileMessage) ImageError() error {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return msg.imageErr
}

// IsDownloading returns true if a background download is currently in progress.
func (msg *FileMessage) IsDownloading() bool {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return msg.downloading
}

// SetDownloadFunc sets a custom downloader function, useful for tests.
func (msg *FileMessage) SetDownloadFunc(fn func(uri id.ContentURI, encrypted bool) ([]byte, error)) {
	msg.mu.Lock()
	defer msg.mu.Unlock()
	msg.downloadFn = fn
}

// SetOnDownloadComplete sets a completion callback.
func (msg *FileMessage) SetOnDownloadComplete(fn func()) {
	msg.mu.Lock()
	defer msg.mu.Unlock()
	msg.onDownloadComplete = fn
}

func (msg *FileMessage) ThumbnailPath() string {
	return "" // FIXME
	//return msg.matrix.GetCachePath(msg.Thumbnail)
}

func (msg *FileMessage) CalculateBuffer(prefs config.UserPreferences, width int, uiMsg *UIMessage) {
	if width < 2 {
		return
	}

	msg.mu.RLock()
	dataLen := len(msg.imageData)
	imgErr := msg.imageErr
	cfg := msg.imgConfig
	hasCfg := msg.hasImgConfig
	var dataCopy []byte
	if dataLen > 0 {
		dataCopy = make([]byte, dataLen)
		copy(dataCopy, msg.imageData)
	}
	msgURL := msg.URL
	msgIsEncrypted := msg.IsEncrypted
	msgMatrix := msg.matrix
	msgBody := msg.Body
	msgEventID := msg.eventID
	cachedW := msg.cachedWidth
	cachedProto := msg.cachedProto
	bufLen := len(msg.buffer)
	msg.mu.RUnlock()

	effectiveProto := termimg.ResolveProtocol(prefs.ImagePreviewProtocol)

	// Quick return if width and protocol match cached buffer
	if cachedW == width && cachedProto == effectiveProto && bufLen > 0 {
		return
	}

	// Always calculate text buffer (for caption/filename)
	textBuf := buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, imgErr, width, uiMsg)

	// Fallback to text link if disabled, bare mode, or no image data
	if prefs.BareMessageView || prefs.DisableImages || dataLen == 0 || effectiveProto == termimg.ProtocolDisabled {
		msg.mu.Lock()
		delID := msg.applyBufferResultLocked(textBuf, width, effectiveProto, nil, nil, 0)
		msg.textHeight = len(textBuf)
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}
		return
	}

	// Pre-validate safety (rejecting bombs > 16MP) and extract dimensions
	var err error
	if !hasCfg {
		cfg, err = termimg.ValidateImageSafety(bytes.NewReader(dataCopy))
		if err == nil {
			msg.mu.Lock()
			msg.imgConfig = cfg
			msg.hasImgConfig = true
			msg.mu.Unlock()
		}
	}
	if err != nil {
		debug.Print("Image failed safety validation:", err)
		buf := buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, err, width, uiMsg)
		msg.mu.Lock()
		msg.imageErr = err
		msg.imgConfig = image.Config{}
		msg.hasImgConfig = false
		delID := msg.applyBufferResultLocked(buf, width, effectiveProto, nil, nil, 0)
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}
		return
	}

	maxCols := prefs.ImagePreviewMaxWidth
	if maxCols <= 0 {
		maxCols = termimg.DefaultMaxWidth
	}
	maxRows := prefs.ImagePreviewMaxHeight
	if maxRows <= 0 {
		maxRows = termimg.DefaultMaxHeight
	}

	bbox := termimg.CalculateClampedDimensions(cfg.Width, cfg.Height, width, maxCols, maxRows)
	if bbox.Cols < 1 {
		bbox.Cols = 1
	}
	if bbox.Rows < 1 {
		bbox.Rows = termimg.MinHeight
	}

	switch effectiveProto {
	case termimg.ProtocolKitty:
		// Tier 1: WezTerm & Kitty via Kitty Graphics Protocol with Unicode Placeholders
		placeholder, kittySeq, id, dErr := buildKittyImagePayload(dataCopy, bbox.Cols, bbox.Rows)
		if dErr != nil {
			debug.Print("Failed to decode image for Kitty protocol:", dErr)
			msg.mu.Lock()
			delID := msg.takePendingKittyDeleteLocked()
			msg.imageErr = dErr
			msg.buffer = []tstring.TString{tstring.NewColorTString("Failed to decode image", tcell.ColorRed)}
			msg.cachedWidth = width
			msg.cachedProto = effectiveProto
			msg.cachedOSC = nil
			msg.cachedKitty = nil
			msg.imageID = 0
			msg.lastEmitted = false
			msg.mu.Unlock()
			if delID != 0 {
				emitKittyDelete(delID)
			}
			return
		}

		msg.mu.Lock()
		var delID uint32
		if msg.lastEmitted && msg.imageID != 0 && msg.imageID != id {
			delID = msg.imageID
		}
		msg.buffer = placeholder
		msg.cachedKitty = kittySeq
		msg.imageID = id
		msg.cachedWidth = width
		msg.cachedProto = effectiveProto
		msg.cachedOSC = nil
		msg.lastEmitted = false
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}

	case termimg.ProtocolITerm2:
		// Tier 2: iTerm2 via OSC 1337
		downscaled, downErr := termimg.PreDownscaleForPTY(dataCopy, 1920, 1080)
		if downErr != nil {
			downscaled = dataCopy
		}
		isTmux := termimg.DetectTerminal().IsTmux
		oscBytes := termimg.FormatOSC1337(downscaled, bbox.Cols, bbox.Rows, isTmux)
		placeholder := termimg.CreatePlaceholderBuffer(bbox.Cols, bbox.Rows)

		msg.mu.Lock()
		var delID uint32
		if msg.lastEmitted && msg.imageID != 0 {
			delID = msg.imageID
		}
		msg.textHeight = len(textBuf)
		msg.buffer = append(textBuf, placeholder...)
		msg.cachedOSC = oscBytes
		msg.cachedKitty = nil
		msg.imageID = 0
		msg.cachedWidth = width
		msg.cachedProto = effectiveProto
		msg.lastEmitted = false
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}

	default:
		// Tier 3: Universal TrueColor Half-Blocks
		msg.mu.Lock()
		cachedBuf, found := msg.renderCache[bbox.Cols]
		if found && len(cachedBuf) == bbox.Rows {
			msg.touchRenderCacheLocked(bbox.Cols)
			var delID uint32
			if msg.lastEmitted && msg.imageID != 0 {
				delID = msg.imageID
			}
			msg.textHeight = len(textBuf)
			msg.buffer = append(textBuf, cachedBuf...)
			msg.cachedWidth = width
			msg.cachedProto = effectiveProto
			msg.cachedOSC = nil
			msg.cachedKitty = nil
			msg.imageID = 0
			msg.lastEmitted = false
			msg.mu.Unlock()
			if delID != 0 {
				emitKittyDelete(delID)
			}
			return
		}
		msg.mu.Unlock()

		rendered, aErr := renderHalfBlocks(dataCopy, bbox.Cols, bbox.Rows)
		if aErr != nil {
			debug.Print("Failed to render ansimage:", aErr)
			msg.mu.Lock()
			var delID uint32
			if msg.lastEmitted && msg.imageID != 0 {
				delID = msg.imageID
			}
			msg.imageErr = aErr
			msg.textHeight = len(textBuf)
			msg.buffer = append(textBuf, tstring.NewColorTString("Failed to display image", tcell.ColorRed))
			msg.cachedWidth = width
			msg.cachedProto = effectiveProto
			msg.cachedOSC = nil
			msg.cachedKitty = nil
			msg.imageID = 0
			msg.lastEmitted = false
			msg.mu.Unlock()
			if delID != 0 {
				emitKittyDelete(delID)
			}
			return
		}

		msg.mu.Lock()
		var delID uint32
		if msg.lastEmitted && msg.imageID != 0 {
			delID = msg.imageID
		}
		msg.putRenderCacheLocked(bbox.Cols, rendered)
		msg.textHeight = len(textBuf)
		msg.buffer = append(textBuf, rendered...)
		msg.cachedWidth = width
		msg.cachedProto = effectiveProto
		msg.cachedOSC = nil
		msg.cachedKitty = nil
		msg.imageID = 0
		msg.lastEmitted = false
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}
	}
}

func (msg *FileMessage) Height() int {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return len(msg.buffer)
}

func (msg *FileMessage) Draw(screen mauview.Screen, _ *UIMessage) {
	rootScreen, screenX, screenY := termimg.GetRootScreenAndOffset(screen)

	msg.mu.Lock()
	if len(msg.buffer) == 0 {
		msg.mu.Unlock()
		return
	}

	switch msg.cachedProto {
	case termimg.ProtocolKitty:
		buf := msg.buffer
		var kittyToEmit []byte
		if len(msg.cachedKitty) > 0 && !msg.lastEmitted {
			msg.lastEmitted = true
			kittyToEmit = msg.cachedKitty
		}
		msg.mu.Unlock()

		for y, line := range buf {
			line.Draw(screen, 0, y)
		}
		if len(kittyToEmit) > 0 {
			emitKitty(rootScreen, kittyToEmit)
		}
		return

	case termimg.ProtocolITerm2:
		if rootScreen == nil || len(msg.cachedOSC) == 0 {
			if msg.mask != nil {
				msg.mask.Clear()
				msg.mask = nil
			}
			buf := msg.buffer
			msg.mu.Unlock()
			for y, line := range buf {
				line.Draw(screen, 0, y)
			}
			return
		}

		// Correct dimensions to exclude textBuf
		rows := len(msg.buffer) - msg.textHeight
		cols := 0
		if rows > 0 {
			cols = len(msg.buffer[msg.textHeight])
		}
		if cols == 0 || rows == 0 {
			buf := msg.buffer
			msg.mu.Unlock()
			for y, line := range buf {
				line.Draw(screen, 0, y)
			}
			return
		}

		imgScreenY := screenY + msg.textHeight

		// Determine visible viewport height
		rootW, rootH := rootScreen.Size()
		maxAllowedY := rootH - 1
		if proxy, ok := screen.(*mauview.ProxyScreen); ok && proxy.Parent != nil {
			_, parentH := proxy.Parent.Size()
			if parentH > 0 && 1+parentH < maxAllowedY {
				maxAllowedY = 1 + parentH
			}
		}

		isPartiallyClipped := imgScreenY < 1 || (imgScreenY+rows) > maxAllowedY || screenX < 0 || (screenX+cols) > rootW

		if isPartiallyClipped {
			if msg.mask != nil {
				msg.mask.Clear()
				msg.mask = nil
			}
			msg.lastEmitted = false

			if cachedHalfblocks, ok := msg.renderCache[cols]; ok && len(cachedHalfblocks) == rows {
				msg.touchRenderCacheLocked(cols)
				msg.mu.Unlock()
				for y, line := range cachedHalfblocks {
					line.Draw(screen, 0, y)
				}
				return
			}

			var dataCopy []byte
			if len(msg.imageData) > 0 {
				dataCopy = make([]byte, len(msg.imageData))
				copy(dataCopy, msg.imageData)
			}
			fallbackBuf := msg.buffer
			msg.mu.Unlock()

			if rendered, err := renderHalfBlocks(dataCopy, cols, rows); err == nil {
				msg.mu.Lock()
				msg.putRenderCacheLocked(cols, rendered)
				msg.mu.Unlock()
				for y, line := range rendered {
					line.Draw(screen, 0, y)
				}
				return
			}
			for y, line := range fallbackBuf {
				line.Draw(screen, 0, y)
			}
			return
		}

		// Apply cell mask
		if msg.mask == nil || msg.mask.RootScreen != rootScreen || msg.mask.ScreenX != screenX || msg.mask.ScreenY != imgScreenY || msg.mask.Cols != cols || msg.mask.Rows != rows {
			if msg.mask != nil {
				msg.mask.Clear()
			}
			msg.mask = termimg.NewImageMask(screen, 0, msg.textHeight, cols, rows)
		}
		msg.mask.Apply()

		buf := msg.buffer
		var oscToEmit []byte
		if screenX != msg.lastDrawnX || imgScreenY != msg.lastDrawnY || cols != msg.lastDrawnW || rows != msg.lastDrawnH || !msg.lastEmitted {
			msg.lastDrawnX = screenX
			msg.lastDrawnY = imgScreenY
			msg.lastDrawnW = cols
			msg.lastDrawnH = rows
			msg.lastEmitted = true
			oscToEmit = msg.cachedOSC
		}
		msg.mu.Unlock()

		for y, line := range buf {
			line.Draw(screen, 0, y)
		}
		if len(oscToEmit) > 0 {
			emitOSC1337(rootScreen, screenX, imgScreenY, oscToEmit)
		}

	default:
		if msg.mask != nil {
			msg.mask.Clear()
			msg.mask = nil
		}
		buf := msg.buffer
		msg.mu.Unlock()
		for y, line := range buf {
			line.Draw(screen, 0, y)
		}
	}
}

// CurrentMask, ClearMask, CachedOSC, CachedProto are in filemessage_cache.go.
