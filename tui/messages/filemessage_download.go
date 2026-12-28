// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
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
	"image"
	"runtime"
	"sync"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"go.mau.fi/gomuks/tui/debug"
	"go.mau.fi/gomuks/tui/lib/termimg"
)

const maxConcurrentDownloads = 4

var downloadSem = make(chan struct{}, maxConcurrentDownloads)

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

// NeedsDownload reports whether this file message can and should start a preview download.
func (msg *FileMessage) NeedsDownload() bool {
	if msg.Type != event.MsgImage && msg.ThumbnailURL.IsEmpty() {
		return false
	}
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	if msg.downloadFn == nil && msg.matrix == nil {
		return false
	}
	return len(msg.imageData) == 0 && msg.imageErr == nil && !msg.downloading && msg.downloadDone == nil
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

		// Acquire bounded concurrency slot, honoring cancellation immediately while queued.
		acquired := false
		var releaseSemOnce sync.Once
		releaseSem := func() {
			releaseSemOnce.Do(func() {
				<-downloadSem
			})
		}
		select {
		case downloadSem <- struct{}{}:
			acquired = true
			defer releaseSem()
		case <-ctx.Done():
			err = ctx.Err()
		}

		if acquired {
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

			// Release download slot before redraw and callbacks so user callbacks cannot starve queued downloads.
			releaseSem()
		}

		canceled := errors.Is(err, context.Canceled)

		// 3. Finalize state under lock
		msg.mu.Lock()
		if err != nil && len(data) == 0 {
			if canceled {
				// Cancellation (e.g. room switch) must not stick in imageErr so room re-entry can retry.
				msg.imageErr = nil
			} else {
				debug.Print("Failed to download media preview:", err)
				msg.imageErr = err
			}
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
		if !canceled && msg.isRoomActive() {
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
