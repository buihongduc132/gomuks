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

package client

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"

	"maunium.net/go/mautrix/id"
)

func mediaCacheDir(override string) (string, error) {
	if override != "" {
		return override, nil
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "gomuks", "media"), nil
}

func mediaCacheKey(mxc id.ContentURI, encrypted bool) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s|%t", mxc.String(), encrypted)
	return hex.EncodeToString(h.Sum(nil))
}

func readMediaCache(dir string, mxc id.ContentURI, encrypted bool) ([]byte, bool) {
	cacheDir, err := mediaCacheDir(dir)
	if err != nil || cacheDir == "" {
		return nil, false
	}
	path := filepath.Join(cacheDir, mediaCacheKey(mxc, encrypted))
	data, err := os.ReadFile(path)
	if err != nil || len(data) == 0 {
		return nil, false
	}
	return data, true
}

func writeMediaCache(dir string, mxc id.ContentURI, encrypted bool, data []byte) {
	if len(data) == 0 {
		return
	}
	cacheDir, err := mediaCacheDir(dir)
	if err != nil || cacheDir == "" {
		return
	}
	if err := os.MkdirAll(cacheDir, 0o700); err != nil {
		return
	}
	tmp, err := os.CreateTemp(cacheDir, ".tmp-*")
	if err != nil {
		return
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return
	}
	if err := tmp.Close(); err != nil {
		return
	}
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		return
	}
	dest := filepath.Join(cacheDir, mediaCacheKey(mxc, encrypted))
	if err := os.Rename(tmpPath, dest); err != nil {
		return
	}
	cleanup = false
}
