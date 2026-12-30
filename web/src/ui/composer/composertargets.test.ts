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
import { RoomStateStore } from "@/api/statestore/room.ts"
import { EventID, MemDBEvent, RawDBEvent, UnreadType } from "@/api/types"
import { findEditTarget, findReplyTarget } from "./composertargets.ts"

const ME = "@me:example.com"
const OTHER = "@other:example.com"

let store: RoomStateStore
let nextRow = 1

beforeEach(() => {
	localStorage.clear()
	nextRow = 1
	store = new RoomStateStore({ room_id: "!room:example.com" } as never, {
		userID: ME,
		serverPreferenceCache: {},
		localPreferenceCache: {},
		widgetListeners: new Set(),
	} as never)
})

// Adds an event to the end of the room timeline
function add(id: EventID, overrides: Partial<RawDBEvent> = {}): MemDBEvent {
	const row = nextRow++
	const evt = store.applyEvent({
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: id,
		sender: OTHER,
		type: "m.room.message",
		timestamp: 1700000000000 + row,
		content: { msgtype: "m.text", body: id },
		unsigned: {},
		unread_type: UnreadType.None,
		...overrides,
	})
	store.timeline.push({ timeline_rowid: row, event_rowid: row })
	store.notifyTimelineSubscribers()
	return evt
}

const addReply = (id: EventID, root: EventID, overrides: Partial<RawDBEvent> = {}) => add(id, {
	content: { msgtype: "m.text", body: id, "m.relates_to": { rel_type: "m.thread", event_id: root }},
	relation_type: "m.thread",
	relates_to: root,
	...overrides,
})

const mine = { sender: ME } as const

describe("findReplyTarget in the main composer", () => {
	test("starts at the newest message outside threads", () => {
		add("$a")
		add("$b")
		addReply("$r1", "$a")
		addReply("$r2", "$a")
		addReply("$r3", "$b")
		expect(findReplyTarget(store, null, -1)?.event_id).toBe("$b")
	})

	test("skips several collapsed replies in a row in both directions", () => {
		const a = add("$a")
		addReply("$r1", "$a")
		addReply("$r2", "$a")
		addReply("$r3", "$a")
		const b = add("$b")
		expect(findReplyTarget(store, b, -1)?.event_id).toBe("$a")
		expect(findReplyTarget(store, a, 1)?.event_id).toBe("$b")
	})

	test("skips a redacted thread reply", () => {
		add("$a")
		addReply("$r1", "$a", { content: {}, redacted_by: "$redaction" })
		expect(findReplyTarget(store, null, -1)?.event_id).toBe("$a")
	})

	test("has no target after the newest or before the oldest message outside threads", () => {
		const a = add("$a")
		const b = add("$b")
		addReply("$r1", "$a")
		expect(findReplyTarget(store, b, 1)).toBeNull()
		expect(findReplyTarget(store, a, -1)).toBeNull()
	})

	test("has no target when every message is a thread reply", () => {
		addReply("$r1", "$gone")
		addReply("$r2", "$gone")
		expect(findReplyTarget(store, null, -1)).toBeNull()
	})

	test("picks the very last message when it is outside threads", () => {
		add("$a")
		add("$b")
		expect(findReplyTarget(store, null, -1)?.event_id).toBe("$b")
	})

	test("has no target in an empty room", () => {
		expect(findReplyTarget(store, null, -1)).toBeNull()
	})
})

describe("findReplyTarget in a thread composer", () => {
	function makeThread() {
		add("$before")
		const root = add("$root")
		add("$between")
		const first = addReply("$r1", "$root")
		addReply("$x1", "$other")
		add("$plain")
		const second = addReply("$r2", "$root")
		addReply("$x2", "$other")
		add("$after")
		return { root, first, second }
	}

	test("starts at the newest message of the thread", () => {
		makeThread()
		expect(findReplyTarget(store, null, -1, "$root")?.event_id).toBe("$r2")
	})

	test("picks the very last message when it is in the thread", () => {
		add("$root")
		addReply("$r1", "$root")
		addReply("$r2", "$root")
		expect(findReplyTarget(store, null, -1, "$root")?.event_id).toBe("$r2")
	})

	test("walks through the thread to its root and stops there", () => {
		const { root, first, second } = makeThread()
		expect(findReplyTarget(store, second, -1, "$root")?.event_id).toBe("$r1")
		expect(findReplyTarget(store, first, -1, "$root")?.event_id).toBe("$root")
		expect(findReplyTarget(store, root, -1, "$root")).toBeNull()
	})

	test("walks forward from the root to the newest reply", () => {
		const { root, first, second } = makeThread()
		expect(findReplyTarget(store, root, 1, "$root")?.event_id).toBe("$r1")
		expect(findReplyTarget(store, first, 1, "$root")?.event_id).toBe("$r2")
		expect(findReplyTarget(store, second, 1, "$root")).toBeNull()
	})

	test("has no target for a thread without loaded messages", () => {
		makeThread()
		expect(findReplyTarget(store, null, -1, "$empty")).toBeNull()
	})
})

describe("findEditTarget", () => {
	test("picks own messages outside threads in the main composer", () => {
		const a = add("$a", mine)
		add("$their1")
		const b = add("$b", mine)
		add("$their2")
		addReply("$r1", "$a", mine)
		addReply("$r2", "$a", mine)
		expect(findEditTarget(store, null, -1)?.event_id).toBe("$b")
		expect(findEditTarget(store, b, -1)?.event_id).toBe("$a")
		expect(findEditTarget(store, a, 1)?.event_id).toBe("$b")
		expect(findEditTarget(store, b, 1)).toBeNull()
		expect(findEditTarget(store, a, -1)).toBeNull()
	})

	test("picks the very last own message when it is in scope", () => {
		add("$a", mine)
		add("$b", mine)
		expect(findEditTarget(store, null, -1)?.event_id).toBe("$b")
	})

	test("skips several collapsed replies in a row", () => {
		const a = add("$a", mine)
		addReply("$r1", "$a", mine)
		addReply("$r2", "$a", mine)
		addReply("$r3", "$a", mine)
		const b = add("$b", mine)
		expect(findEditTarget(store, b, -1)?.event_id).toBe("$a")
		expect(findEditTarget(store, a, 1)?.event_id).toBe("$b")
	})

	test("picks own messages of the thread and its root in a thread composer", () => {
		const root = add("$root", mine)
		add("$plain", mine)
		const first = addReply("$r1", "$root", mine)
		addReply("$theirs", "$root")
		addReply("$x1", "$other", mine)
		const second = addReply("$r2", "$root", mine)
		add("$after", mine)
		expect(findEditTarget(store, null, -1, "$root")?.event_id).toBe("$r2")
		expect(findEditTarget(store, second, -1, "$root")?.event_id).toBe("$r1")
		expect(findEditTarget(store, first, -1, "$root")?.event_id).toBe("$root")
		expect(findEditTarget(store, root, 1, "$root")?.event_id).toBe("$r1")
		expect(findEditTarget(store, second, 1, "$root")).toBeNull()
	})

	test("has no target when no own message is in scope", () => {
		add("$theirs")
		addReply("$r1", "$theirs", mine)
		expect(findEditTarget(store, null, -1)).toBeNull()
		expect(findEditTarget(store, null, -1, "$other")).toBeNull()
	})
})
