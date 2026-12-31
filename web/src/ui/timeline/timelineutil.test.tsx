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
import { act, createElement } from "react"
import { type Root, createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { EventID, MemDBEvent } from "@/api/types"
import type { Preferences } from "@/api/types/preferences"
import type { ThreadSummaryProps } from "./ThreadSummary.tsx"
import type { TimelineEventProps, TimelineEventViewType } from "./TimelineEvent.tsx"
import { renderTimelineList } from "./timelineutil.tsx"

const rendered = vi.hoisted(() => ({
	events: new Map<string, unknown>(),
	summaries: new Map<string, unknown>(),
}))

vi.mock("./TimelineEvent.tsx", () => ({
	default: (props: TimelineEventProps) => {
		rendered.events.set(props.evt.event_id, props)
		return <div data-item={`event ${props.evt.event_id}`}/>
	},
}))
vi.mock("./ThreadSummary.tsx", () => ({
	default: (props: ThreadSummaryProps) => {
		rendered.summaries.set(props.thread.root, props)
		return <div data-item={`summary ${props.thread.root}`}/>
	},
}))

const eventProps = (id: EventID) => rendered.events.get(id) as TimelineEventProps
const summaryProps = (root: EventID) => rendered.summaries.get(root) as ThreadSummaryProps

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

const redacted = { content: {}, redacted_by: "$redaction" as EventID }

const prefs = (overrides: Partial<Preferences> = {}) => ({
	small_replies: false,
	small_threads: true,
	display_read_receipts: true,
	show_membership_events: true,
	show_profile_changes: true,
	show_redacted_events: true,
	show_hidden_events: false,
	...overrides,
}) as Preferences

describe("renderTimelineList with threads", () => {
	let container: HTMLDivElement
	let root: Root

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
		rendered.events.clear()
		rendered.summaries.clear()
		container = document.createElement("div")
		document.body.appendChild(container)
		root = createRoot(container)
	})

	afterEach(() => {
		act(() => root.unmount())
		container.remove()
	})

	function render(
		timeline: (MemDBEvent | null)[],
		viewType: TimelineEventViewType = "timeline",
		preferences: Preferences = prefs(),
		params?: { openThread?: EventID },
	): string[] {
		const list = renderTimelineList(viewType, timeline, preferences, params)
		act(() => root.render(createElement("div", null, list)))
		return [...container.querySelectorAll("[data-item]")].map(elem => elem.getAttribute("data-item")!)
	}

	test("draws one summary directly after a loaded root and no flat replies", () => {
		const timeline = [msg("$root"), msg("$a"), reply("$r1", "$root"), null, reply("$r2", "$root"), msg("$b")]
		expect(render(timeline)).toEqual(["event $root", "summary $root", "event $a", "event $b"])
		expect(summaryProps("$root").thread.rootVisible).toBe(true)
		expect(summaryProps("$root").thread.replies.map(evt => evt.event_id)).toEqual(["$r1", "$r2"])
	})

	test("draws the summary of an unloaded root at the first loaded reply", () => {
		const first = reply("$r1", "$gone")
		const before = msg("$a")
		const timeline = [before, first, msg("$b"), reply("$r2", "$gone"), msg("$c")]
		expect(render(timeline)).toEqual(["event $a", "summary $gone", "event $b", "event $c"])
		expect(summaryProps("$gone").thread.rootVisible).toBe(false)
		expect(summaryProps("$gone").thread.replies.map(evt => evt.event_id)).toEqual(["$r1", "$r2"])
		expect(summaryProps("$gone").prevEvt).toBe(before)
		expect(eventProps("$b").prevEvt).toBe(first)
	})

	const afterThread = () => [...rendered.events.keys()]
		.filter(id => eventProps(id as EventID).isAfterThread)

	test("marks only the first event drawn after the row of a loaded root", () => {
		render([msg("$a"), msg("$root"), reply("$r1", "$root"), msg("$b"), msg("$c")])
		expect(afterThread()).toEqual(["$b"])
	})

	test("marks only the first event drawn after a partial row", () => {
		render([msg("$a"), reply("$r1", "$gone"), msg("$b"), reply("$r2", "$gone"), msg("$c")])
		expect(afterThread()).toEqual(["$b"])
	})

	test("marks the next drawn event when collapsed and hidden events follow the row", () => {
		const reaction = msg("$reaction", {
			type: "m.reaction",
			content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$r1", key: "+" }},
			relation_type: "m.annotation",
			relates_to: "$r1",
		})
		render([msg("$root"), reply("$r1", "$root"), null, reaction, reply("$r2", "$root"), msg("$b"), msg("$c")])
		expect(afterThread()).toEqual(["$b"])
	})

	test("marks a thread root which follows the row of another thread", () => {
		render([msg("$one"), msg("$two"), reply("$r1", "$one"), reply("$r2", "$two")])
		expect(summaryProps("$one")).toBeTruthy()
		expect(afterThread()).toEqual(["$two"])
	})

	test("marks nothing in the thread view", () => {
		render([reply("$r1", "$root"), reply("$r2", "$root")], "thread")
		expect([...rendered.events.keys()]).toEqual(["$r1", "$r2"])
		expect(afterThread()).toEqual([])
	})

	test("hands the previous visible event past collapsed replies of a loaded root", () => {
		const rootEvt = msg("$root")
		render([rootEvt, reply("$r1", "$root"), reply("$r2", "$root"), msg("$a")])
		expect(eventProps("$a").prevEvt).toBe(rootEvt)
	})

	test("flattens receipts of collapsed replies into the previous visible event", () => {
		const rootEvt = msg("$root")
		const other = msg("$a")
		const timeline = [rootEvt, reply("$r1", "$root"), other, reply("$r2", "$root"), reply("$r3", "$root")]
		render(timeline)
		expect(rootEvt.receipt_flattening).toEqual(["$r1"])
		expect(other.receipt_flattening).toEqual(["$r2", "$r3"])
		render(timeline)
		expect(rootEvt.receipt_flattening).toEqual(["$r1"])
		expect(other.receipt_flattening).toEqual(["$r2", "$r3"])
	})

	const hiddenEvent = (id: EventID) => msg(id, { type: "m.reaction", content: {}})

	test("gives receipts around a partial row to the previous drawn event, never to the row", () => {
		const before = msg("$a")
		const first = reply("$r1", "$gone")
		const second = reply("$r2", "$gone")
		const hidden = hiddenEvent("$h")
		const after = msg("$b")
		expect(render([before, first, hidden, second, after])).toEqual(["event $a", "summary $gone", "event $b"])
		expect(before.receipt_flattening).toEqual(["$r1", "$h", "$r2"])
		expect(first.receipt_flattening).toBeUndefined()
		expect(after.receipt_flattening ?? []).toEqual([])
	})

	test("gives no receipts to a partial row that has no drawn event before it", () => {
		const first = reply("$r1", "$gone")
		const hidden = hiddenEvent("$h")
		const after = msg("$a")
		render([first, hidden, after])
		expect(first.receipt_flattening).toBeUndefined()
		expect(after.receipt_flattening ?? []).toEqual([])
	})

	test("keeps the receipt_flattening array while its content does not change", () => {
		const before = msg("$a")
		const timeline = [before, reply("$r1", "$gone"), hiddenEvent("$h")]
		render(timeline)
		const flattened = before.receipt_flattening
		expect(flattened).toEqual(["$r1", "$h"])
		render([...timeline, msg("$b")])
		expect(before.receipt_flattening).toBe(flattened)
		expect(eventProps("$a").receiptFlattening).toBe(flattened)
	})

	test("replaces the receipt_flattening array when its content changes", () => {
		const before = msg("$a")
		const timeline = [before, reply("$r1", "$gone")]
		render(timeline)
		const first = before.receipt_flattening
		render([...timeline, reply("$r2", "$gone")])
		const second = before.receipt_flattening
		expect(second).not.toBe(first)
		expect(second).toEqual(["$r1", "$r2"])
		expect(first).toEqual(["$r1"])
		expect(eventProps("$a").receiptFlattening).toBe(second)
		render([before])
		expect(before.receipt_flattening).not.toBe(second)
		expect(before.receipt_flattening ?? []).toEqual([])
		expect(eventProps("$a").receiptFlattening ?? []).toEqual([])
	})

	test("puts the summary under a redacted root that the preferences draw", () => {
		const timeline = [msg("$root", redacted), reply("$r1", "$root")]
		expect(render(timeline, "timeline", prefs({ show_redacted_events: true })))
			.toEqual(["event $root", "summary $root"])
		expect(summaryProps("$root").thread.rootVisible).toBe(true)
	})

	test("draws one summary per thread", () => {
		const timeline = [msg("$x"), msg("$y"), reply("$x1", "$x"), reply("$y1", "$y"), reply("$x2", "$x")]
		expect(render(timeline)).toEqual(["event $x", "summary $x", "event $y", "summary $y"])
	})

	test("gives a thread of a thread its own row", () => {
		const timeline = [msg("$a"), reply("$b", "$a"), reply("$c", "$b")]
		expect(render(timeline)).toEqual(["event $a", "summary $a", "summary $b"])
	})

	test("gives a row to both of two threads that point at each other", () => {
		expect(render([reply("$a", "$b"), reply("$b", "$a")])).toEqual(["summary $b", "summary $a"])
	})

	test("does not draw or count a redacted reply", () => {
		const timeline = [msg("$root"), reply("$r1", "$root", redacted), reply("$r2", "$root")]
		expect(render(timeline)).toEqual(["event $root", "summary $root"])
		expect(summaryProps("$root").thread.replies.map(evt => evt.event_id)).toEqual(["$r2"])
	})

	test("draws no summary for a thread with only redacted replies", () => {
		expect(render([msg("$root"), reply("$r1", "$root", redacted)])).toEqual(["event $root"])
	})

	test("treats a root hidden by preferences as not visible", () => {
		const timeline = [msg("$root", redacted), reply("$r1", "$root")]
		expect(render(timeline, "timeline", prefs({ show_redacted_events: false }))).toEqual(["summary $root"])
		expect(summaryProps("$root").thread.rootVisible).toBe(false)
	})

	test("opens only the summary of the thread in the panel", () => {
		const timeline = [msg("$x"), reply("$x1", "$x"), msg("$y"), reply("$y1", "$y")]
		render(timeline, "timeline", prefs(), { openThread: "$y" })
		expect(summaryProps("$x").isOpen).toBe(false)
		expect(summaryProps("$y").isOpen).toBe(true)
	})

	test("opens no summary when no thread is in the panel", () => {
		render([msg("$x"), reply("$x1", "$x")])
		expect(summaryProps("$x").isOpen).toBe(false)
	})

	test.each<TimelineEventViewType>(["thread", "context", "pinned", "notifications"])(
		"keeps replies flat in the %s view", viewType => {
			const timeline = [msg("$root"), reply("$r1", "$root"), reply("$r2", "$gone")]
			expect(render(timeline, viewType, prefs(), { openThread: "$root" }))
				.toEqual(["event $root", "event $r1", "event $r2"])
		},
	)

	describe("activity in threads", () => {
		const shown = prefs({ show_hidden_events: true })

		const edit = (id: EventID, target: EventID) => msg(id, {
			content: {
				"msgtype": "m.text",
				"body": "* new",
				"m.new_content": { msgtype: "m.text", body: "new" },
				"m.relates_to": { rel_type: "m.replace", event_id: target },
			},
			relation_type: "m.replace",
			relates_to: target,
		})

		const reaction = (id: EventID, target: EventID, overrides: Partial<MemDBEvent> = {}) => msg(id, {
			type: "m.reaction",
			content: { "m.relates_to": { rel_type: "m.annotation", event_id: target, key: "+" }},
			relation_type: "m.annotation",
			relates_to: target,
			...overrides,
		})

		const redaction = (id: EventID, target: EventID) =>
			msg(id, { type: "m.room.redaction", content: { redacts: target }})

		test("draws no edit, reaction or redaction of a thread reply", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				reply("$r2", "$root", { content: {}, redacted_by: "$del" }),
				edit("$e1", "$r1"),
				reaction("$h1", "$r1"),
				redaction("$del", "$r2"),
				msg("$b"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root", "event $b"])
			expect(summaryProps("$root").thread.replies.map(evt => evt.event_id)).toEqual(["$r1"])
		})

		test("draws no activity of the replies of an unloaded root", () => {
			const timeline = [msg("$a"), reply("$r1", "$gone"), edit("$e1", "$r1"), reaction("$h1", "$r1")]
			expect(render(timeline, "timeline", shown)).toEqual(["event $a", "summary $gone"])
		})

		test("draws nothing for a reaction on a thread reply that was added and removed", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				reaction("$h1", "$r1", { content: {}, redacted_by: "$del" }),
				redaction("$del", "$h1"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root"])
		})

		test("draws no redaction of a reaction or edit of a thread reply", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				reaction("$h1", "$r1"),
				edit("$e1", "$r1"),
				redaction("$del1", "$h1"),
				redaction("$del2", "$e1"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root"])
		})

		test("draws activity on drawn messages as before", () => {
			const timeline = [
				msg("$a"),
				msg("$b", redacted),
				reply("$r1", "$a"),
				edit("$e1", "$a"),
				reaction("$h1", "$a"),
				redaction("$del", "$b"),
			]
			expect(render(timeline, "timeline", shown)).toEqual([
				"event $a", "summary $a", "event $b", "event $e1", "event $h1", "event $del",
			])
		})

		test("draws a removed reaction on a drawn message as before", () => {
			const timeline = [
				msg("$a"),
				reaction("$h1", "$a", { content: {}, redacted_by: "$del" }),
				redaction("$del", "$h1"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $a", "event $h1", "event $del"])
		})

		test("draws no activity on an event that is not in the list", () => {
			const timeline = [
				msg("$a"),
				edit("$e1", "$missing"),
				reaction("$h1", "$missing"),
				redaction("$del", "$missing"),
				msg("$b"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $a", "event $b"])
		})

		test("draws no activity on a message that the preferences hide", () => {
			const timeline = [msg("$a", redacted), reaction("$h1", "$a"), redaction("$del", "$a")]
			const preferences = prefs({ show_hidden_events: true, show_redacted_events: false })
			expect(render(timeline, "timeline", preferences)).toEqual([])
		})

		test("keeps state events and hidden events without a target", () => {
			const timeline = [
				msg("$a"),
				msg("$acl", { type: "m.room.server_acl", state_key: "", content: { allow: ["*"]}}),
				msg("$state", { type: "org.example.state", state_key: "", content: {}}),
				msg("$custom", { type: "org.example.custom", content: {}}),
			]
			expect(render(timeline, "timeline", shown))
				.toEqual(["event $a", "event $acl", "event $state", "event $custom"])
		})

		test("keeps a visible message that references a thread reply", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				msg("$ref", {
					content: {
						"msgtype": "m.text",
						"body": "see above",
						"m.relates_to": { rel_type: "m.reference", event_id: "$r1" },
					},
					relation_type: "m.reference",
					relates_to: "$r1",
				}),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root", "event $ref"])
		})

		// The local echo of an event that is still sending, or that failed to send
		const echo = (evt: MemDBEvent, sendError: string): MemDBEvent => ({
			...evt,
			event_id: `~${evt.event_id.slice(1)}`,
			sender: "@me:example.com",
			pending: true,
			transaction_id: evt.event_id,
			send_error: sendError,
		})

		test("draws an edit, reaction and redaction of a thread reply that failed to send", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				msg("$b"),
				echo(edit("$e1", "$r1"), "M_FORBIDDEN: no"),
				echo(reaction("$h1", "$r1"), "M_LIMIT_EXCEEDED: slow down"),
				echo(redaction("$del", "$r1"), "M_FORBIDDEN: no"),
			]
			expect(render(timeline, "timeline", shown))
				.toEqual(["event $root", "summary $root", "event $b", "event ~e1", "event ~h1", "event ~del"])
		})

		test("draws an activity that failed to send even if its target is not in the list", () => {
			const timeline = [msg("$a"), echo(reaction("$h1", "$missing"), "M_FORBIDDEN: no")]
			expect(render(timeline, "timeline", shown)).toEqual(["event $a", "event ~h1"])
		})

		test("draws no edit, reaction or redaction of a thread reply that is still sending", () => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				msg("$b"),
				echo(edit("$e1", "$r1"), "not sent"),
				echo(reaction("$h1", "$r1"), "not sent"),
				echo(redaction("$del", "$r1"), "not sent"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root", "event $b"])
		})

		test.each<TimelineEventViewType>(["thread", "context"])("keeps all activity in the %s view", viewType => {
			const timeline = [
				msg("$root"),
				reply("$r1", "$root"),
				edit("$e1", "$r1"),
				reaction("$h1", "$r1"),
				redaction("$del", "$h1"),
				reaction("$h2", "$missing"),
			]
			expect(render(timeline, viewType, shown))
				.toEqual(["event $root", "event $r1", "event $e1", "event $h1", "event $del", "event $h2"])
		})

		test("gives receipts of undrawn activity to the previous drawn message", () => {
			const rootEvt = msg("$root")
			const other = msg("$b")
			const timeline = [
				rootEvt,
				reply("$r1", "$root"),
				edit("$e1", "$r1"),
				reaction("$h1", "$r1"),
				other,
				reaction("$h2", "$r1"),
				redaction("$del", "$h2"),
				edit("$e2", "$missing"),
			]
			expect(render(timeline, "timeline", shown)).toEqual(["event $root", "summary $root", "event $b"])
			expect(rootEvt.receipt_flattening).toEqual(["$r1", "$e1", "$h1"])
			expect(other.receipt_flattening).toEqual(["$h2", "$del", "$e2"])
			expect(eventProps("$b").receiptFlattening).toBe(other.receipt_flattening)
		})
	})
})
