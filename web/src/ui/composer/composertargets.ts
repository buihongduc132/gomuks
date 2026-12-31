// gomuks - A Matrix client written in Go.
// Copyright (C) 2026 Tulir Asokan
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
import type { RoomStateStore } from "@/api/statestore"
import type { EventID, EventRowID, MemDBEvent } from "@/api/types"
import { getActivityTarget, getEventThreadRoot } from "@/util/validation.ts"

type Direction = -1 | 1

// Threads are collapsed in the main timeline, so the main composer (no threadRoot) skips thread messages.
// The composer in a thread view only picks messages in that thread. Neither picks edits, reactions or redactions.
function isInScope(evt: MemDBEvent, threadRoot?: EventID): boolean {
	return evt.event_id === threadRoot || (getEventThreadRoot(evt) === threadRoot && !getActivityTarget(evt))
}

function findTarget(
	room: RoomStateStore, rowIDs: EventRowID[], from: MemDBEvent | null, direction: Direction, threadRoot?: EventID,
): MemDBEvent | null {
	const fromIdx = from ? rowIDs.indexOf(from.rowid) : -1
	if (from && fromIdx === -1 && direction === 1) {
		// Not in the loaded timeline, so there's no next message to pick.
		return from
	}
	for (
		let idx = (fromIdx === -1 ? rowIDs.length : fromIdx) + direction;
		idx >= 0 && idx < rowIDs.length;
		idx += direction
	) {
		const evt = room.eventsByRowID.get(rowIDs[idx])
		if (evt && isInScope(evt, threadRoot)) {
			return evt
		}
	}
	return null
}

export const findReplyTarget = (
	room: RoomStateStore, from: MemDBEvent | null, direction: Direction, threadRoot?: EventID,
) => findTarget(room, room.timeline.map(item => item.event_rowid), from, direction, threadRoot)

export const findEditTarget = (
	room: RoomStateStore, from: MemDBEvent | null, direction: Direction, threadRoot?: EventID,
) => findTarget(room, room.editTargets, from, direction, threadRoot)
