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
	"errors"
	"fmt"
	"image/color"

	"github.com/gdamore/tcell/v2"
	"maunium.net/go/mautrix/id"

	"go.mau.fi/gomuks/pkg/rpc/client"
	"go.mau.fi/gomuks/tui/config"
	"go.mau.fi/gomuks/tui/lib/ansimage"
	"go.mau.fi/gomuks/tui/lib/termimg"
	"go.mau.fi/gomuks/tui/messages/tstring"
)

const maxRenderCacheEntries = 2

func (msg *FileMessage) putRenderCacheLocked(cols int, lines []tstring.TString) {
	if msg.renderCache == nil {
		msg.renderCache = make(map[int][]tstring.TString, maxRenderCacheEntries)
	}
	if _, exists := msg.renderCache[cols]; exists {
		msg.renderCache[cols] = lines
		msg.touchRenderCacheLocked(cols)
		return
	}
	for len(msg.renderCache) >= maxRenderCacheEntries && len(msg.renderCacheOrder) > 0 {
		oldest := msg.renderCacheOrder[0]
		msg.renderCacheOrder = msg.renderCacheOrder[1:]
		delete(msg.renderCache, oldest)
	}
	msg.renderCache[cols] = lines
	msg.renderCacheOrder = append(msg.renderCacheOrder, cols)
}

func (msg *FileMessage) touchRenderCacheLocked(cols int) {
	for i, k := range msg.renderCacheOrder {
		if k == cols {
			msg.renderCacheOrder = append(msg.renderCacheOrder[:i], msg.renderCacheOrder[i+1:]...)
			break
		}
	}
	msg.renderCacheOrder = append(msg.renderCacheOrder, cols)
}

func renderHalfBlocks(data []byte, cols, rows int) ([]tstring.TString, error) {
	if len(data) == 0 || cols <= 0 || rows <= 0 {
		return nil, errors.New("invalid image dimensions or empty data")
	}
	ansFile, err := ansimage.NewScaledFromReader(bytes.NewReader(data), rows*2, cols, color.Transparent)
	if err != nil {
		return nil, err
	}
	return ansFile.Render(), nil
}

// RenderCache returns a copy of the rendered buffer cache for inspection in tests.
func (msg *FileMessage) RenderCache() map[int][]tstring.TString {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	if msg.renderCache == nil {
		return nil
	}
	cp := make(map[int][]tstring.TString, len(msg.renderCache))
	for k, v := range msg.renderCache {
		lines := make([]tstring.TString, len(v))
		for i, l := range v {
			lines[i] = l.Clone()
		}
		cp[k] = lines
	}
	return cp
}

func buildMediaTextBuffer(prefs config.UserPreferences, msgBody string, msgURL id.ContentURI, isEncrypted bool, matrix *client.GomuksClient, evtID id.EventID, imgErr error, width int, uiMsg *UIMessage) []tstring.TString {
	url := msgURL.String()
	if matrix != nil {
		url = matrix.GetDownloadURL(msgURL, isEncrypted, true)
	}
	var urlTString tstring.TString
	if prefs.EnableInlineURLs() {
		urlTString = tstring.NewStyleTString("Download media", tcell.StyleDefault.Url(url).UrlId(evtID.String()))
	} else {
		urlTString = tstring.NewTString(url)
	}
	text := tstring.NewTString(msgBody).
		Append(": ").
		AppendTString(urlTString)
	if imgErr != nil {
		text = text.AppendColor(fmt.Sprintf(" (%v)", imgErr), tcell.ColorRed)
	}
	return calculateBufferWithText(prefs, text, width, uiMsg)
}

// CurrentMask returns the active image mask, if any.
func (msg *FileMessage) CurrentMask() *termimg.ImageMask {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return msg.mask
}

// ClearMask releases any active cell-masking lock.
func (msg *FileMessage) ClearMask() {
	msg.mu.Lock()
	defer msg.mu.Unlock()
	if msg.mask != nil {
		msg.mask.Clear()
		msg.mask = nil
	}
}

// CachedOSC returns a copy of the cached OSC 1337 escape sequence.
func (msg *FileMessage) CachedOSC() []byte {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	if msg.cachedOSC == nil {
		return nil
	}
	cp := make([]byte, len(msg.cachedOSC))
	copy(cp, msg.cachedOSC)
	return cp
}

// CachedProto returns the cached protocol.
func (msg *FileMessage) CachedProto() termimg.Protocol {
	msg.mu.RLock()
	defer msg.mu.RUnlock()
	return msg.cachedProto
}
