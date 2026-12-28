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
	"sort"
	"strings"
	"time"

	"maunium.net/go/mautrix/id"
)

const defaultMaxMediaCacheBytes = 100 * 1024 * 1024 // 100 MiB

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
	now := time.Now()
	_ = os.Chtimes(path, now, now)
	return data, true
}

func writeMediaCache(dir string, mxc id.ContentURI, encrypted bool, data []byte, maxBytes int64) {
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
	if maxBytes <= 0 {
		maxBytes = defaultMaxMediaCacheBytes
	}
	pruneMediaCache(cacheDir, maxBytes)
}

type cachedMediaFile struct {
	path    string
	size    int64
	modTime time.Time
}

func pruneMediaCache(cacheDir string, maxBytes int64) {
	if maxBytes <= 0 {
		return
	}
	entries, err := os.ReadDir(cacheDir)
	if err != nil {
		return
	}
	var files []cachedMediaFile
	var totalSize int64
	for _, entry := range entries {
		if entry.IsDir() || strings.HasPrefix(entry.Name(), ".tmp-") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			continue
		}
		if !info.Mode().IsRegular() {
			continue
		}
		sz := info.Size()
		totalSize += sz
		files = append(files, cachedMediaFile{
			path:    filepath.Join(cacheDir, entry.Name()),
			size:    sz,
			modTime: info.ModTime(),
		})
	}
	if totalSize <= maxBytes {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		return files[i].modTime.Before(files[j].modTime)
	})
	for _, f := range files {
		if totalSize <= maxBytes {
			break
		}
		err := os.Remove(f.path)
		if err == nil || os.IsNotExist(err) {
			totalSize -= f.size
		}
	}
}
