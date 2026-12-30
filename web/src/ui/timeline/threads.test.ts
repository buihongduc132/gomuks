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
import { describe, expect, test } from "vitest"
import type { EventID, MemDBEvent } from "@/api/types"
import { collectThreads } from "./threads.ts"

let nextRow = 1

function msg(id: EventID, overrides: Partial<MemDBEvent> = {}): MemDBEvent {
	const row = nextRow++
	return {
		mem: true,
		pending: false,
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: id,
		sender: "@other:example.com",
		type: "m.room.message",
		timestamp: 1700000000000 + row,
		content: { msgtype: "m.text", body: id },
		unsigned: {},
		unread_type: 0,
		...overrides,
	}
}

function reply(id: EventID, root: EventID, overrides: Partial<MemDBEvent> = {}): MemDBEvent {
	return msg(id, {
		content: { msgtype: "m.text", body: id, "m.relates_to": { rel_type: "m.thread", event_id: root }},
		relation_type: "m.thread",
		relates_to: root,
		...overrides,
	})
}

const nothingHidden = () => false
const hide = (...ids: EventID[]) => (evt: MemDBEvent) => ids.includes(evt.event_id)
const ids = (events?: MemDBEvent[]) => events?.map(evt => evt.event_id)

describe("collectThreads", () => {
	test("returns an empty map for a timeline without threads", () => {
		expect(collectThreads([], nothingHidden).size).toBe(0)
		expect(collectThreads([msg("$a"), null, msg("$b")], nothingHidden).size).toBe(0)
	})

	test("groups replies by root and keeps entry order", () => {
		const late = reply("$r1", "$root", { timestamp: 2000000000000 })
		const threads = collectThreads([
			msg("$root"),
			late,
			msg("$other"),
			reply("$o1", "$other"),
			reply("$r2", "$root", { timestamp: 1000000000000 }),
		], nothingHidden)
		expect(threads.size).toBe(2)
		expect(threads.get("$root")?.root).toBe("$root")
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r1", "$r2"])
		expect(threads.get("$root")?.replies[0]).toBe(late)
		expect(ids(threads.get("$other")?.replies)).toEqual(["$o1"])
	})

	test("drops null entries", () => {
		const threads = collectThreads(
			[null, msg("$root"), null, reply("$r1", "$root"), null], nothingHidden,
		)
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r1"])
	})

	test("drops hidden replies", () => {
		const threads = collectThreads(
			[msg("$root"), reply("$r1", "$root"), reply("$r2", "$root")], hide("$r1"),
		)
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r2"])
	})

	test("drops redacted replies even when the caller does not hide them", () => {
		const threads = collectThreads([
			msg("$root"),
			reply("$r1", "$root", { content: {}, redacted_by: "$redaction" }),
			reply("$r2", "$root"),
		], nothingHidden)
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r2"])
	})

	test("omits a thread with no kept replies", () => {
		const threads = collectThreads([
			msg("$root"),
			reply("$r1", "$root", { content: {}, redacted_by: "$redaction" }),
			reply("$r2", "$root"),
		], hide("$r2"))
		expect(threads.has("$root")).toBe(false)
		expect(threads.size).toBe(0)
	})

	test("marks a loaded root as visible", () => {
		const threads = collectThreads([msg("$root"), reply("$r1", "$root")], nothingHidden)
		expect(threads.get("$root")?.rootVisible).toBe(true)
	})

	test("marks a root that is not loaded as not visible", () => {
		const threads = collectThreads([msg("$a"), reply("$r1", "$root")], nothingHidden)
		expect(threads.get("$root")?.rootVisible).toBe(false)
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r1"])
	})

	test("marks a hidden root as not visible", () => {
		const threads = collectThreads([msg("$root"), reply("$r1", "$root")], hide("$root"))
		expect(threads.get("$root")?.rootVisible).toBe(false)
		expect(ids(threads.get("$root")?.replies)).toEqual(["$r1"])
	})

	test("marks a root that is itself a thread reply as not visible", () => {
		const threads = collectThreads(
			[msg("$a"), reply("$b", "$a"), reply("$c", "$b")], nothingHidden,
		)
		expect(threads.get("$a")?.rootVisible).toBe(true)
		expect(ids(threads.get("$a")?.replies)).toEqual(["$b"])
		expect(threads.get("$b")?.rootVisible).toBe(false)
		expect(ids(threads.get("$b")?.replies)).toEqual(["$c"])
	})

	test("handles two threads that point at each other", () => {
		const threads = collectThreads([reply("$a", "$b"), reply("$b", "$a")], nothingHidden)
		expect(threads.size).toBe(2)
		expect(ids(threads.get("$a")?.replies)).toEqual(["$b"])
		expect(ids(threads.get("$b")?.replies)).toEqual(["$a"])
		expect(threads.get("$a")?.rootVisible).toBe(false)
		expect(threads.get("$b")?.rootVisible).toBe(false)
	})
})
