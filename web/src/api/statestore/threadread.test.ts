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
import { beforeEach, describe, expect, test } from "vitest"
import { MemDBEvent, UnreadType } from "../types"
import { ThreadReadState } from "./threadread.ts"

const ME = "@me:example.com"
const OTHER = "@other:example.com"

function evt(row: number, overrides: Partial<MemDBEvent> = {}): MemDBEvent {
	return {
		mem: true,
		pending: false,
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: `$evt${row}`,
		sender: OTHER,
		type: "m.room.message",
		timestamp: 1700000000000 + row * 1000,
		content: { msgtype: "m.text", body: "hello" },
		unsigned: {},
		unread_type: UnreadType.Normal,
		...overrides,
	}
}

const mine = (row: number) => evt(row, { sender: ME, unread_type: UnreadType.None })

describe("ThreadReadState", () => {
	let state: ThreadReadState

	beforeEach(() => {
		state = new ThreadReadState()
	})

	describe("baseline", () => {
		test("counts only the newest replies covered by the room unread count", () => {
			const replies = [evt(1), evt(2), evt(3), evt(4), evt(5)]
			state.init(replies, 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})

		test("walks over events with the Normal bit only", () => {
			const replies = [
				evt(1),
				evt(2),
				evt(5, { unread_type: UnreadType.Normal | UnreadType.Notify | UnreadType.Highlight }),
			]
			const stateEvent = evt(3, { type: "m.room.topic", unread_type: UnreadType.None })
			state.init([replies[0], replies[1], stateEvent, mine(4), replies[2]], 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})

		test("spends the room unread count on newer messages outside the thread", () => {
			const replies = [evt(1), evt(2)]
			state.init([...replies, evt(3), evt(4)], 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
		})

		test("skips null timeline entries", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init([null, replies[0], replies[1], null, replies[2], null], 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})

		test("treats every loaded reply as unread when the unread count exceeds the timeline", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init(replies, 50)
			expect(state.unreadCount("$root", replies, ME)).toBe(3)
		})

		test("shows nothing unread in a room with 0 unread, then counts a new reply", () => {
			const replies = [evt(1), evt(2)]
			state.init(replies, 0)
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
			expect(state.unreadCount("$root", [...replies, evt(10)], ME)).toBe(1)
		})

		test("is set once", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init(replies, 1)
			state.init(replies, 3)
			expect(state.unreadCount("$root", replies, ME)).toBe(1)
		})

		test("waits for a non-empty timeline", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init([], 0)
			state.init(replies, 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})
	})

	describe("own replies", () => {
		test("are not counted", () => {
			const replies = [mine(1), mine(2)]
			state.init([evt(0, { unread_type: UnreadType.None })], 0)
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
		})

		test("mark everything before them in the thread as read", () => {
			const replies = [evt(1), evt(2), mine(3), evt(4)]
			state.init(replies, 3)
			expect(state.unreadCount("$root", replies, ME)).toBe(1)
		})

		test("do not mark another thread as read", () => {
			const first = [evt(1), mine(4)]
			const second = [evt(2), evt(3)]
			state.init([first[0], ...second, first[1]], 3)
			expect(state.unreadCount("$first", first, ME)).toBe(0)
			expect(state.unreadCount("$second", second, ME)).toBe(2)
		})
	})

	describe("markRead", () => {
		test("clears the count until a newer reply arrives", () => {
			const replies = [evt(1), evt(2)]
			state.init(replies, 2)
			state.markRead("$root", replies)
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
			expect(state.unreadCount("$root", [...replies, evt(3)], ME)).toBe(1)
		})

		test("affects only the marked thread", () => {
			const first = [evt(1), evt(3)]
			const second = [evt(2)]
			state.init([first[0], second[0], first[1]], 3)
			state.markRead("$first", first)
			expect(state.unreadCount("$second", second, ME)).toBe(1)
		})

		test("never moves backwards", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init(replies, 3)
			state.markRead("$root", replies)
			state.markRead("$root", replies.slice(0, 1))
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
			state.markRead("$root", [])
			expect(state.unreadCount("$root", replies, ME)).toBe(0)
		})
	})

	describe("pending events", () => {
		// A message that is still sending, or failed to send, has a row above every real timeline row
		const pending = () => {
			const timestamp = 1700000000000 + 2500
			return evt(900, {
				sender: ME,
				unread_type: UnreadType.None,
				pending: true,
				event_id: "~txn",
				transaction_id: "txn",
				timestamp,
				timeline_rowid: 1e15 + timestamp,
			})
		}

		test("my pending reply does not hide a later reply by someone else", () => {
			const replies = [evt(1), evt(2)]
			state.init(replies, 0)
			expect(state.unreadCount("$root", [...replies, evt(3), pending()], ME)).toBe(1)
		})

		test("marking a thread with a pending reply read leaves later replies unread", () => {
			const replies = [evt(1), evt(2)]
			state.init(replies, 0)
			state.markRead("$root", [...replies, pending()])
			expect(state.unreadCount("$root", [...replies, evt(3), pending()], ME)).toBe(1)
		})

		test("do not move the baseline of a read room", () => {
			const replies = [evt(1), evt(2)]
			state.init([...replies, pending()], 0)
			expect(state.unreadCount("$root", [...replies, evt(3)], ME)).toBe(1)
		})

		test("do not use up the room unread count", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init([...replies, { ...pending(), unread_type: UnreadType.Normal }], 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})

		test("alone do not count as a first timeline", () => {
			const replies = [evt(1), evt(2), evt(3)]
			state.init([pending(), null], 0)
			state.init(replies, 2)
			expect(state.unreadCount("$root", replies, ME)).toBe(2)
		})
	})

	describe("pagination", () => {
		// Paginated history is inserted later (higher rowid) but sits earlier in the timeline (lower timeline_rowid)
		const older = () => [
			evt(500, { timeline_rowid: 50, timestamp: 1700000000000 + 50 * 1000 }),
			evt(501, { timeline_rowid: 51, timestamp: 1700000000000 + 51 * 1000 }),
		]

		test("keeps older replies read when all unread messages were already loaded", () => {
			const replies = [evt(100), evt(101)]
			state.init(replies, 1)
			state.init([...older(), ...replies], 1)
			expect(state.unreadCount("$root", [...older(), ...replies], ME)).toBe(1)
		})

		test("keeps older replies read when the room had no unread messages", () => {
			const replies = [evt(100), evt(101)]
			state.init(replies, 0)
			state.init([...older(), ...replies], 0)
			expect(state.unreadCount("$root", [...older(), ...replies], ME)).toBe(0)
		})
	})

	// The room has more unread messages than the first loaded timeline
	describe("late baseline", () => {
		const events = () => Array.from({ length: 11 }, (_, index) => evt(index + 1))
		const loadedFrom = (row: number) => events().filter(item => item.timeline_rowid >= row)
		const count = (list: MemDBEvent[]) => state.unreadCount("$root", list, ME)

		test("counts 10 unread across two pagination steps and reads the 11th", () => {
			state.init(loadedFrom(10), 10, true)
			expect(count(loadedFrom(10))).toBe(2)
			state.init(loadedFrom(6), 10, true)
			expect(count(loadedFrom(6))).toBe(6)
			state.init(events(), 10, true)
			expect(count(events())).toBe(10)
			expect(count([evt(1)])).toBe(0)
			expect(count([evt(2)])).toBe(1)
		})

		test("does not spend the count on unread events that arrive after the first call", () => {
			state.init(loadedFrom(10), 4)
			const later = [...loadedFrom(6), evt(12), evt(13)]
			state.init(later, 6)
			// 4 unread at the first call (rows 8 to 11) and the 2 new ones
			expect(count(later)).toBe(6)
			expect(count([evt(7)])).toBe(0)
			expect(count([evt(8)])).toBe(1)
		})

		test("keeps the first count when the room is marked read between two calls", () => {
			state.init(loadedFrom(10), 10)
			state.init(events(), 0)
			expect(count(events())).toBe(10)
		})

		test("stops when there is no more history at the first call", () => {
			state.init(loadedFrom(10), 10, false)
			state.init(events(), 10, true)
			expect(count(events())).toBe(2)
		})

		test("stops when a later call has no more history", () => {
			state.init(loadedFrom(10), 10, true)
			state.init(loadedFrom(6), 10, false)
			state.init(events(), 10, true)
			expect(count(events())).toBe(6)
		})

		test("stops for good once all unread messages are counted", () => {
			state.init(loadedFrom(10), 2, true)
			// A recount would walk past the two newest events, which no longer count as unread here
			const changed = events().map(item =>
				item.timeline_rowid >= 10 ? { ...item, unread_type: UnreadType.None } : item)
			state.init(changed, 5, true)
			expect(count(events())).toBe(2)
		})
	})
})
