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
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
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
	cachedCols       int
	cachedRows       int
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
		cachedCols:         msg.cachedCols,
		cachedRows:         msg.cachedRows,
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

// Download lifecycle methods (DownloadPreview, CancelDownload, WaitDownload, NeedsDownload, etc.)
// are in filemessage_download.go.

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

	effectiveProto := termimg.ResolveProtocol(prefs.ImagePreviewProtocol)

	msg.mu.RLock()
	// Quick return BEFORE copying imageData if width and protocol match cached buffer.
	if msg.cachedWidth == width && msg.cachedProto == effectiveProto && len(msg.buffer) > 0 {
		msg.mu.RUnlock()
		return
	}
	dataLen := len(msg.imageData)
	imgErr := msg.imageErr
	cfg := msg.imgConfig
	hasCfg := msg.hasImgConfig
	msgURL := msg.URL
	msgIsEncrypted := msg.IsEncrypted
	msgMatrix := msg.matrix
	msgBody := msg.Body
	msgEventID := msg.eventID
	cachedProto := msg.cachedProto
	cachedCols := msg.cachedCols
	cachedRows := msg.cachedRows
	hasCachedKitty := len(msg.cachedKitty) > 0 && msg.imageID != 0
	hasCachedOSC := len(msg.cachedOSC) > 0
	msg.mu.RUnlock()

	// Fallback to text link if disabled, bare mode, or no image data
	if prefs.BareMessageView || prefs.DisableImages || dataLen == 0 || effectiveProto == termimg.ProtocolDisabled {
		textBuf := buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, imgErr, width, uiMsg)
		msg.mu.Lock()
		delID := msg.applyBufferResultLocked(textBuf, width, effectiveProto, nil, nil, 0)
		msg.textHeight = len(textBuf)
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}
		return
	}

	// Copy imageData lazily only when needed (never on exact-width or bbox cache hits).
	var dataCopy []byte
	ensureDataCopy := func() []byte {
		if dataCopy != nil {
			return dataCopy
		}
		msg.mu.RLock()
		if len(msg.imageData) > 0 {
			dataCopy = make([]byte, len(msg.imageData))
			copy(dataCopy, msg.imageData)
		}
		msg.mu.RUnlock()
		return dataCopy
	}

	// Pre-validate safety (rejecting bombs > 16MP) and extract dimensions
	var err error
	if !hasCfg {
		raw := ensureDataCopy()
		if len(raw) == 0 {
			textBuf := buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, imgErr, width, uiMsg)
			msg.mu.Lock()
			delID := msg.applyBufferResultLocked(textBuf, width, effectiveProto, nil, nil, 0)
			msg.textHeight = len(textBuf)
			msg.mu.Unlock()
			if delID != 0 {
				emitKittyDelete(delID)
			}
			return
		}
		cfg, err = termimg.ValidateImageSafety(bytes.NewReader(raw))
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

	// Bbox-keyed cache reuse BEFORE copying imageData or re-decoding/re-encoding.
	var textBuf []tstring.TString
	switch effectiveProto {
	case termimg.ProtocolKitty:
		if cachedProto == effectiveProto && cachedCols == bbox.Cols && cachedRows == bbox.Rows && hasCachedKitty {
			msg.mu.Lock()
			if msg.cachedProto == effectiveProto && msg.cachedCols == bbox.Cols && msg.cachedRows == bbox.Rows &&
				len(msg.cachedKitty) > 0 && msg.imageID != 0 && len(msg.buffer) == bbox.Rows {
				msg.cachedWidth = width
				msg.mu.Unlock()
				return
			}
			msg.mu.Unlock()
		}

		raw := ensureDataCopy()
		// Tier 1: WezTerm & Kitty via Kitty Graphics Protocol with Unicode Placeholders
		placeholder, kittySeq, id, dErr := buildKittyImagePayload(raw, bbox.Cols, bbox.Rows)
		if dErr != nil {
			debug.Print("Failed to decode image for Kitty protocol:", dErr)
			msg.mu.Lock()
			delID := msg.takePendingKittyDeleteLocked()
			msg.imageErr = dErr
			msg.buffer = []tstring.TString{tstring.NewColorTString("Failed to decode image", tcell.ColorRed)}
			msg.cachedWidth = width
			msg.cachedCols = 0
			msg.cachedRows = 0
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
		msg.cachedCols = bbox.Cols
		msg.cachedRows = bbox.Rows
		msg.cachedProto = effectiveProto
		msg.cachedOSC = nil
		msg.lastEmitted = false
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}

	case termimg.ProtocolITerm2:
		textBuf = buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, imgErr, width, uiMsg)
		if cachedProto == effectiveProto && cachedCols == bbox.Cols && cachedRows == bbox.Rows && hasCachedOSC {
			msg.mu.Lock()
			if msg.cachedProto == effectiveProto && msg.cachedCols == bbox.Cols && msg.cachedRows == bbox.Rows && len(msg.cachedOSC) > 0 {
				var placeholder []tstring.TString
				if msg.textHeight >= 0 && len(msg.buffer) == msg.textHeight+bbox.Rows {
					placeholder = msg.buffer[msg.textHeight:]
				} else {
					placeholder = termimg.CreatePlaceholderBuffer(bbox.Cols, bbox.Rows)
				}
				msg.textHeight = len(textBuf)
				msg.buffer = append(textBuf, placeholder...)
				msg.cachedWidth = width
				msg.mu.Unlock()
				return
			}
			msg.mu.Unlock()
		}

		// Tier 2: iTerm2 via OSC 1337
		raw := ensureDataCopy()
		downscaled, downErr := termimg.PreDownscaleForPTYWithConfig(raw, cfg, 1920, 1080)
		if downErr != nil {
			downscaled = raw
		}
		isTmux := termimg.IsTmux()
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
		msg.cachedCols = bbox.Cols
		msg.cachedRows = bbox.Rows
		msg.cachedProto = effectiveProto
		msg.lastEmitted = false
		msg.mu.Unlock()
		if delID != 0 {
			emitKittyDelete(delID)
		}

	default:
		textBuf = buildMediaTextBuffer(prefs, msgBody, msgURL, msgIsEncrypted, msgMatrix, msgEventID, imgErr, width, uiMsg)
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
			msg.cachedCols = bbox.Cols
			msg.cachedRows = bbox.Rows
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

		raw := ensureDataCopy()
		rendered, aErr := renderHalfBlocks(raw, bbox.Cols, bbox.Rows)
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
			msg.cachedCols = 0
			msg.cachedRows = 0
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
		msg.cachedCols = bbox.Cols
		msg.cachedRows = bbox.Rows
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
