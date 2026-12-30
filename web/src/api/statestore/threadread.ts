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
import { EventID, MemDBEvent, TimelineRowID, UnreadType, UserID } from "../types"

function newestRow(events: MemDBEvent[]): TimelineRowID {
	return events.reduce((row, evt) => evt.pending ? row : Math.max(row, evt.timeline_rowid), -Infinity)
}

// Tracks which thread replies the user has seen. Only kept in memory: the read receipt is for the whole room,
// so it moves past thread replies that are collapsed in the timeline.
export class ThreadReadState {
	#baseline: TimelineRowID | null = null
	#isBaselineFinal = false
	// The unread count and the newest message when the timeline was first drawn.
	#initial: { unreadMessages: number, newest: TimelineRowID } | null = null
	readonly #readUpTo = new Map<EventID, TimelineRowID>()

	// The first loaded timeline may have fewer unread messages than the room, so this is called again
	// whenever the timeline changes, until all of them are found or there's no more history.
	init(timeline: (MemDBEvent | null)[], unreadMessages: number, hasMoreHistory: boolean = true) {
		if (this.#isBaselineFinal) {
			return
		}
		const events = timeline.filter(evt => evt !== null && !evt.pending) as MemDBEvent[]
		if (!events.length) {
			return
		}
		this.#initial ??= { unreadMessages, newest: newestRow(events) }
		let remaining = this.#initial.unreadMessages
		for (const evt of events.reverse()) {
			if (remaining <= 0) {
				this.#baseline = evt.timeline_rowid
				this.#isBaselineFinal = true
				return
			}
			this.#baseline = evt.timeline_rowid - 1
			if (evt.timeline_rowid <= this.#initial.newest && evt.unread_type & UnreadType.Normal) {
				remaining--
			}
		}
		this.#isBaselineFinal = remaining <= 0 || !hasMoreHistory
	}

	unreadCount(root: EventID, replies: MemDBEvent[], ownUserID: UserID): number {
		if (this.#baseline === null) {
			return 0
		}
		const readUpTo = Math.max(
			this.#baseline,
			this.#readUpTo.get(root) ?? -Infinity,
			newestRow(replies.filter(evt => evt.sender === ownUserID)),
		)
		return replies.filter(evt => evt.sender !== ownUserID && evt.timeline_rowid > readUpTo).length
	}

	markRead(root: EventID, replies: MemDBEvent[]) {
		this.#readUpTo.set(root, Math.max(this.#readUpTo.get(root) ?? -Infinity, newestRow(replies)))
	}
}
