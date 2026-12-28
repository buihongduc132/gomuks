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
	"fmt"
	"image"
	"os"

	"github.com/disintegration/imaging"
	"github.com/gdamore/tcell/v2"

	"go.mau.fi/gomuks/tui/lib/termimg"
	"go.mau.fi/gomuks/tui/messages/tstring"
)

func (msg *FileMessage) takePendingKittyDeleteLocked() uint32 {
	if msg.lastEmitted && msg.imageID != 0 {
		return msg.imageID
	}
	return 0
}

func (msg *FileMessage) applyBufferResultLocked(buf []tstring.TString, width int, proto termimg.Protocol, osc, kitty []byte, newID uint32) uint32 {
	var delID uint32
	if msg.lastEmitted && msg.imageID != 0 && msg.imageID != newID {
		delID = msg.imageID
	}
	msg.buffer = buf
	msg.cachedWidth = width
	msg.cachedCols = 0
	msg.cachedRows = 0
	msg.cachedProto = proto
	msg.cachedOSC = osc
	msg.cachedKitty = kitty
	msg.imageID = newID
	msg.lastEmitted = false
	return delID
}

func (msg *FileMessage) resetImageCacheLocked() uint32 {
	delID := msg.takePendingKittyDeleteLocked()
	msg.cachedWidth = 0
	msg.cachedCols = 0
	msg.cachedRows = 0
	msg.cachedProto = ""
	msg.cachedOSC = nil
	msg.cachedKitty = nil
	msg.imageID = 0
	msg.renderCache = nil
	msg.renderCacheOrder = nil
	msg.buffer = nil
	msg.lastEmitted = false
	return delID
}

func buildKittyImagePayload(dataCopy []byte, cols, rows int) ([]tstring.TString, []byte, uint32, error) {
	img, dErr := imaging.Decode(bytes.NewReader(dataCopy), imaging.AutoOrientation(true))
	if dErr != nil {
		var stdErr error
		img, _, stdErr = image.Decode(bytes.NewReader(dataCopy))
		if stdErr != nil {
			return nil, nil, 0, dErr
		}
	}

	targetPxW := cols * 10
	targetPxH := rows * 20
	resized := imaging.Fit(img, targetPxW, targetPxH, imaging.Lanczos)

	id := termimg.NextKittyImageID()
	isTmux := termimg.IsTmux()
	kittySeq := termimg.FormatKittyTransmit(resized, id, isTmux)
	placeholder := termimg.CreateKittyPlaceholderBuffer(cols, rows, id)
	return placeholder, kittySeq, id, nil
}

// ClearKittyImage clears any cached Kitty image state and emits a delete command
// if the image was previously emitted to the terminal.
func (msg *FileMessage) ClearKittyImage() {
	msg.mu.Lock()
	var delID uint32
	if msg.lastEmitted && msg.imageID != 0 {
		delID = msg.imageID
	}
	msg.imageID = 0
	msg.cachedKitty = nil
	msg.lastEmitted = false
	msg.cachedWidth = 0
	msg.cachedCols = 0
	msg.cachedRows = 0
	msg.buffer = nil
	uiMsg := msg.uiMsg
	msg.mu.Unlock()

	if uiMsg != nil {
		uiMsg.InvalidateBuffer()
	}
	if delID != 0 {
		emitKittyDelete(delID)
	}
}

func emitKittyDelete(id uint32) {
	if id == 0 {
		return
	}
	isTmux := termimg.IsTmux()
	seq := termimg.FormatKittyDelete(id, isTmux)
	emitKitty(nil, seq)
}

func emitKitty(rootScreen tcell.Screen, seq []byte) {
	if len(seq) == 0 {
		return
	}
	if oscOutputWriter != nil {
		_, _ = oscOutputWriter.Write(seq)
		return
	}
	if rootScreen != nil {
		if tty, ok := rootScreen.Tty(); ok && tty != nil {
			_, _ = tty.Write(seq)
			return
		}
		if _, isSim := rootScreen.(tcell.SimulationScreen); isSim {
			return
		}
	}
	_, _ = os.Stdout.Write(seq)
}

func emitOSC1337(rootScreen tcell.Screen, x, y int, oscSeq []byte) {
	if len(oscSeq) == 0 {
		return
	}
	cup := fmt.Sprintf("\x1b[%d;%dH", y+1, x+1)
	if oscOutputWriter != nil {
		_, _ = oscOutputWriter.Write([]byte(cup))
		_, _ = oscOutputWriter.Write(oscSeq)
		return
	}
	if rootScreen != nil {
		if tty, ok := rootScreen.Tty(); ok && tty != nil {
			_, _ = tty.Write([]byte(cup))
			_, _ = tty.Write(oscSeq)
			return
		}
		if _, isSim := rootScreen.(tcell.SimulationScreen); isSim {
			return
		}
	}
	_, _ = os.Stdout.WriteString(cup)
	_, _ = os.Stdout.Write(oscSeq)
}
