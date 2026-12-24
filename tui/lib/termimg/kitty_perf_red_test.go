// gomuks - A terminal Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan, buihongduc132
//
// RED tests for Kitty image ID generation (P7).

package termimg

import "testing"

func TestRED_P7_KittyIDHasNonZeroIdExtra(t *testing.T) {
	id := NextKittyImageID()
	if (id>>24)&0xFF == 0 {
		t.Fatalf("NextKittyImageID() returned idExtra=0 (id=%#08x), risking cross-session collisions", id)
	}
}
