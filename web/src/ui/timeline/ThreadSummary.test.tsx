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
import { RoomStateStore } from "@/api/statestore/room.ts"
import { EventID, MemDBEvent, UserID } from "@/api/types"
import { formatDate, formatFullTime, newSafeDate } from "@/util/datetime.ts"
import ClientContext from "../ClientContext.ts"
import MainScreenContext, { MainScreenContextFields } from "../MainScreenContext.ts"
import { RoomContext, RoomContextData } from "../roomview/roomcontext.ts"
import type { CollapsedThread } from "./threads.ts"

const mocks = vi.hoisted(() => ({
	renderTimelineList: vi.fn(),
	replyIDBody: vi.fn(),
}))

vi.mock("./timelineutil.tsx", () => ({
	renderTimelineList: mocks.renderTimelineList,
}))
vi.mock("./ReplyBody.tsx", () => ({
	ReplyIDBody: (props: { eventID: string }) => {
		mocks.replyIDBody(props)
		return <blockquote data-quoted={props.eventID}/>
	},
}))

// vitest.config.ts has no svgr plugin, so "?react" icons would render as invalid tag names
for (const path of Object.keys(import.meta.glob("/src/icons/**/*.svg"))) {
	vi.doMock(`${path}?react`, () => ({ default: () => <svg/> }))
}
const { default: ThreadSummary } = await import("./ThreadSummary.tsx")

const ME: UserID = "@me:example.com"
const ROOT: EventID = "$root"
const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime()
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE

let nextRow = 1

function reply(overrides: Partial<MemDBEvent> = {}): MemDBEvent {
	const row = nextRow++
	return {
		mem: true,
		pending: false,
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: `$reply${row}`,
		sender: "@alice:example.com",
		type: "m.room.message",
		timestamp: NOW,
		content: { msgtype: "m.text", body: "hi", "m.relates_to": { rel_type: "m.thread", event_id: ROOT }},
		relation_type: "m.thread",
		relates_to: ROOT,
		unsigned: {},
		unread_type: 1,
		...overrides,
	}
}

const replies = (count: number, overrides: Partial<MemDBEvent> = {}) =>
	Array.from({ length: count }, () => reply(overrides))

const thread = (threadReplies: MemDBEvent[], rootVisible: boolean = true): CollapsedThread =>
	({ root: ROOT, replies: threadReplies, rootVisible })

// Stand-in for ThreadReadState: everything after the last marked row is unread, except own replies.
function makeThreadRead(readUpTo: number = Number.MAX_SAFE_INTEGER) {
	let marked = readUpTo
	return {
		init: vi.fn(),
		unreadCount: vi.fn((_root: EventID, list: MemDBEvent[], ownUserID: UserID) =>
			list.filter(evt => evt.sender !== ownUserID && evt.timeline_rowid > marked).length),
		markRead: vi.fn((_root: EventID, list: MemDBEvent[]) => {
			const newest = Math.max(...list.map(evt => evt.timeline_rowid))
			marked = marked === Number.MAX_SAFE_INTEGER ? newest : Math.max(marked, newest)
		}),
	}
}

describe("ThreadSummary", () => {
	let container: HTMLDivElement
	let root: Root
	let store: RoomStateStore
	let roomCtx: RoomContextData
	let threadRead: ReturnType<typeof makeThreadRead>
	let mainScreen: { setRightPanel: ReturnType<typeof vi.fn>, currentRightPanel: null }
	// jsdom has no scrollIntoView. Records the element, the options and how much of the peek was drawn then.
	let scrolls: { target: Element, options: unknown, drawn: number }[]
	const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
		localStorage.clear()
		vi.useFakeTimers()
		vi.setSystemTime(NOW)
		scrolls = []
		window.HTMLElement.prototype.scrollIntoView = function(this: HTMLElement, options?: unknown) {
			scrolls.push({ target: this, options, drawn: this.querySelectorAll("[data-peeked]").length })
		}
		mocks.replyIDBody.mockReset()
		mocks.renderTimelineList.mockReset()
		mocks.renderTimelineList.mockImplementation((_viewType: string, list: MemDBEvent[]) =>
			list.map(evt => <div key={evt.rowid} data-peeked={evt.event_id}/>))
		store = new RoomStateStore({ room_id: "!room:example.com" } as never, {
			userID: ME,
			serverPreferenceCache: {},
			localPreferenceCache: {},
		} as never)
		roomCtx = new RoomContextData(store)
		useThreadRead(makeThreadRead())
		mainScreen = { setRightPanel: vi.fn(), currentRightPanel: null }
		window.mainScreenContext = mainScreen as unknown as MainScreenContextFields
		container = document.createElement("div")
		// The summary is a row of the timeline
		container.className = "timeline-view"
		document.body.appendChild(container)
		root = createRoot(container)
	})

	afterEach(() => {
		act(() => root.unmount())
		container.remove()
		window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView
		vi.useRealTimers()
	})

	function useThreadRead(fake: ReturnType<typeof makeThreadRead>) {
		threadRead = fake
		Object.defineProperty(store, "threadRead", { value: fake, configurable: true })
	}

	function render(value: CollapsedThread, isOpen: boolean = false, prevEvt: MemDBEvent | null = null) {
		const client = { userID: ME, requestMemberEvent: vi.fn(), requestEvent: vi.fn() }
		act(() => root.render(
			<ClientContext value={client as never}>
				<MainScreenContext value={mainScreen as unknown as MainScreenContextFields}>
					<RoomContext value={roomCtx}>
						{createElement(ThreadSummary, { thread: value, prevEvt, isOpen })}
					</RoomContext>
				</MainScreenContext>
			</ClientContext>,
		))
	}

	const text = () => container.textContent!.replace(/\u00a0/g, " ")

	const buttons = () => [...container.querySelectorAll("button")]

	function button(label: string): HTMLButtonElement {
		const found = buttons().find(btn => btn.textContent!.replace(/\u00a0/g, " ").includes(label))
		expect(found, `button "${label}"`).toBeTruthy()
		return found!
	}

	const click = (elem: Element) => act(() => {
		elem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
	})

	const peeked = () => [...container.querySelectorAll("[data-peeked]")].map(el => el.getAttribute("data-peeked"))

	// Everything that is left in the row after removing the allowed copy. Separators and punctuation are ignored.
	function leftover(...copy: string[]): string {
		return copy.reduce((remaining, part) => {
			expect(remaining).toContain(part)
			return remaining.replace(part, " ")
		}, text()).replace(/[^\p{L}\p{N}]/gu, "")
	}

	describe("copy", () => {
		test("uses the singular for one reply and shows no other text", () => {
			render(thread(replies(1)))
			expect(leftover("1 reply", "Last reply just now", "View thread ›", "Peek inline")).toBe("")
		})

		test("uses the plural for more replies and shows no other text", () => {
			render(thread(replies(3, { timestamp: NOW - 5 * MINUTE })))
			expect(leftover("3 replies", "Last reply 5 minutes ago", "View thread ›", "Peek inline")).toBe("")
		})

		test("says recent when the root is not loaded", () => {
			render(thread(replies(1), false))
			expect(text()).toContain("1 recent reply")
			render(thread(replies(3), false))
			// The row is the first item in the list here, so it carries a date separator
			expect(leftover(
				formatDate(newSafeDate(NOW)), "3 recent replies", "Last reply just now", "View thread ›", "Peek inline",
			)).toBe("")
		})

		test("shows the unread count and no other text", () => {
			useThreadRead(makeThreadRead(0))
			render(thread(replies(2)))
			expect(leftover("2 replies", "2 new", "Last reply just now", "View thread ›", "Peek inline")).toBe("")
		})

		test("shows no unread or failed text when there is none", () => {
			render(thread(replies(2)))
			expect(text()).not.toContain("new")
			expect(text()).not.toContain("failed")
		})

		test("counts own replies that were not sent", () => {
			render(thread([
				reply(),
				reply({ sender: ME, send_error: "M_FORBIDDEN: no", transaction_id: "t1", event_id: "~t1" }),
				reply({ sender: ME }),
			]))
			expect(text()).toContain("1 failed")
		})

		test("does not count a reply that is still sending as failed", () => {
			render(thread([
				reply(),
				reply({ sender: ME, send_error: "not sent", transaction_id: "t2", event_id: "~t2", pending: true }),
			]))
			expect(text()).toContain("2 replies")
			expect(text()).not.toContain("failed")
		})

		test("counts sending and failed replies, and only the failed one as failed", () => {
			render(thread([
				reply(),
				reply({ sender: ME, send_error: "M_FORBIDDEN: no", transaction_id: "t3", event_id: "~t3" }),
				reply({ sender: ME, send_error: "not sent", transaction_id: "t4", event_id: "~t4", pending: true }),
			]))
			expect(text()).toContain("3 replies")
			expect(text()).toContain("1 failed")
		})

		test.each([
			[MINUTE - 1, "Last reply just now"],
			[MINUTE, "Last reply 1 minute ago"],
		])("words an age of %i ms as %s", (age, expected) => {
			render(thread(replies(1, { timestamp: NOW - age })))
			expect(text()).toContain(expected)
		})

		test("shows the age and full time of the newest reply", () => {
			const newest = NOW - 5 * MINUTE
			render(thread([reply({ timestamp: NOW - 2 * DAY }), reply({ timestamp: newest })]))
			expect(text()).toContain("Last reply 5 minutes ago")
			const titles = [...container.querySelectorAll("[title]")].map(el => el.getAttribute("title"))
			expect(titles.join("\n")).toContain(formatFullTime(newSafeDate(newest)))
		})

		test("takes the time from the newest reply which is not pending", () => {
			const sent = NOW - 5 * MINUTE
			render(thread([
				reply({ timestamp: NOW - 2 * DAY }),
				reply({ timestamp: sent }),
				reply({
					sender: ME, timestamp: NOW - MINUTE, pending: true, event_id: "~t5", send_error: "M_FORBIDDEN: no",
				}),
				reply({ sender: ME, timestamp: NOW, pending: true, event_id: "~t6", send_error: "not sent" }),
			]))
			expect(text()).toContain("Last reply 5 minutes ago")
			expect(container.querySelector(".last-reply")!.getAttribute("title"))
				.toBe(formatFullTime(newSafeDate(sent)))
		})

		test("takes the time from the last reply when all replies are pending", () => {
			render(thread([
				reply({ sender: ME, timestamp: NOW - 10 * MINUTE, pending: true, event_id: "~t7" }),
				reply({ sender: ME, timestamp: NOW - 3 * MINUTE, pending: true, event_id: "~t8" }),
			]))
			expect(text()).toContain("Last reply 3 minutes ago")
		})

		test("refreshes the relative time while mounted", () => {
			render(thread(replies(1)))
			expect(text()).toContain("Last reply just now")
			act(() => {
				vi.advanceTimersByTime(5 * MINUTE)
			})
			expect(text()).toContain("Last reply 5 minutes ago")
		})
	})

	describe("participants", () => {
		const senders = (...names: string[]) =>
			thread(names.map(name => reply({ sender: `@${name}:example.com` })))

		function addMember(rowid: number, name: string) {
			store.applyState({
				rowid,
				timeline_rowid: 0,
				room_id: "!room:example.com",
				event_id: `$member-${name}`,
				sender: `@${name}:example.com`,
				type: "m.room.member",
				state_key: `@${name}:example.com`,
				timestamp: NOW,
				content: { membership: "join", avatar_url: `mxc://example.com/${name}` },
				unsigned: {},
				unread_type: 0,
			})
		}

		const profiled = (name: string, id: string) => reply({
			sender: `@${name}:example.com`,
			content: {
				"msgtype": "m.text",
				"body": "hi",
				"m.relates_to": { rel_type: "m.thread", event_id: ROOT },
				"com.beeper.per_message_profile": {
					id, displayname: `Profile ${id}`, avatar_url: `mxc://example.com/${id}`,
				},
			},
		})

		const shownAvatars = () => [...container.querySelectorAll("img")]
			.map(img => /_gomuks\/media\/example\.com\/(\w+)/.exec(img.getAttribute("src") ?? "")?.[1])

		test("shows the first 3 distinct senders in reply order", () => {
			["alice", "bob", "carol", "dave"].forEach((name, index) => addMember(1000 + index, name))
			render(senders("dave", "carol", "dave", "bob", "alice"))
			expect(shownAvatars()).toEqual(["dave", "carol", "bob"])
		})

		test("counts each per-message profile as its own sender", () => {
			["bridge", "bob"].forEach((name, index) => addMember(1000 + index, name))
			const plain = () => reply({ sender: "@bridge:example.com" })
			render(thread([
				plain(),
				profiled("bridge", "nick1"),
				plain(),
				profiled("bridge", "nick1"),
				profiled("bridge", "nick2"),
				reply({ sender: "@bob:example.com" }),
			]))
			expect(shownAvatars()).toEqual(["bridge", "nick1", "nick2"])
		})

		test("shows one avatar per distinct sender", () => {
			render(senders("alice", "bob", "alice", "bob", "alice"))
			expect(container.querySelectorAll("img")).toHaveLength(2)
		})

		test("shows at most 3 avatars", () => {
			render(senders("alice", "bob", "carol", "dave", "erin"))
			expect(container.querySelectorAll("img")).toHaveLength(3)
		})
	})

	describe("panel", () => {
		test("opens the thread from the View thread button", () => {
			render(thread(replies(2)))
			click(button("View thread"))
			expect(mainScreen.setRightPanel).toHaveBeenCalledTimes(1)
			expect(mainScreen.setRightPanel).toHaveBeenCalledWith({ type: "thread", threadRoot: ROOT })
		})

		test("opens the thread from a click on the reply count", () => {
			render(thread(replies(2)))
			const count = [...container.querySelectorAll("*")]
				.filter(el => el.textContent!.includes("2 replies")).pop()!
			click(count)
			expect(mainScreen.setRightPanel).toHaveBeenCalledTimes(1)
			expect(mainScreen.setRightPanel).toHaveBeenCalledWith({ type: "thread", threadRoot: ROOT })
		})

		test("sends the same request again while open, which closes the panel", () => {
			render(thread(replies(2)), true)
			click(button("View thread"))
			expect(mainScreen.setRightPanel).toHaveBeenCalledWith({ type: "thread", threadRoot: ROOT })
		})
	})

	describe("peek", () => {
		test("shows the replies in place and collapses them again", () => {
			const list = replies(2)
			render(thread(list))
			const peek = button("Peek inline")
			expect(peek.getAttribute("aria-expanded")).toBe("false")
			expect(peeked()).toEqual([])

			click(peek)
			expect(peeked()).toEqual(list.map(evt => evt.event_id))
			const [viewType, timeline, preferences] = mocks.renderTimelineList.mock.lastCall!
			expect(viewType).toBe("thread")
			expect(timeline).toEqual(list)
			expect(preferences).toBe(store.preferences)
			const collapse = button("Collapse")
			expect(collapse.getAttribute("aria-expanded")).toBe("true")
			expect(text()).not.toContain("Peek inline")

			click(collapse)
			expect(peeked()).toEqual([])
			expect(button("Peek inline").getAttribute("aria-expanded")).toBe("false")
		})

		test("scrolls the thread block into view after the replies are drawn", () => {
			render(thread(replies(2)))
			expect(scrolls).toEqual([])
			click(button("Peek inline"))
			expect(scrolls).toEqual([{
				target: container.querySelector(".thread-summary"),
				options: { block: "nearest" },
				drawn: 2,
			}])
		})

		// jsdom has no layout. The view is 500 px high, the content grows by 100 px for each peeked reply.
		function layoutView(contentHeight: number) {
			Object.defineProperties(container, {
				clientHeight: { value: 500, configurable: true },
				scrollTop: { value: Math.max(0, contentHeight - 500), writable: true, configurable: true },
				scrollHeight: { get: () => contentHeight + peeked().length * 100, configurable: true },
			})
		}

		test("stops following the bottom when the peek makes the content taller than the view", () => {
			render(thread(replies(2)))
			layoutView(500)
			roomCtx.scrolledToBottom = true
			click(button("Peek inline"))
			expect(roomCtx.scrolledToBottom).toBe(false)
		})

		test("follows the bottom again after collapsing, without a scroll event", () => {
			render(thread(replies(2)))
			layoutView(500)
			roomCtx.scrolledToBottom = true
			click(button("Peek inline"))
			click(button("Collapse"))
			expect(roomCtx.scrolledToBottom).toBe(true)
		})

		test("keeps following the bottom when a short room stays at the bottom with the peek open", () => {
			render(thread(replies(2)))
			layoutView(100)
			roomCtx.scrolledToBottom = true
			click(button("Peek inline"))
			expect(peeked()).toHaveLength(2)
			expect(roomCtx.scrolledToBottom).toBe(true)
		})

		test.each([
			["at the bottom", 500, false],
			["above the bottom", 900, true],
		])("does not change the bottom state on mount with a view %s", (_name, contentHeight, before) => {
			layoutView(contentHeight)
			// The view is not at the top for the second case
			container.scrollTop = 0
			roomCtx.scrolledToBottom = before
			render(thread(replies(2)))
			expect(roomCtx.scrolledToBottom).toBe(before)
			expect(scrolls).toEqual([])
		})

		test("does not scroll or change the bottom state when a reply arrives during the peek", () => {
			const list = replies(2)
			render(thread(list))
			click(button("Peek inline"))
			layoutView(900)
			container.scrollTop = 0
			scrolls = []
			roomCtx.scrolledToBottom = true
			render(thread([...list, reply()]))
			expect(peeked()).toHaveLength(3)
			expect(scrolls).toEqual([])
			expect(roomCtx.scrolledToBottom).toBe(true)
		})

		test("does not scroll when it collapses", () => {
			render(thread(replies(2)))
			click(button("Peek inline"))
			scrolls = []
			click(button("Collapse"))
			expect(scrolls).toEqual([])
		})

		test("does not touch the panel", () => {
			render(thread(replies(2)))
			click(button("Peek inline"))
			click(button("Collapse"))
			expect(mainScreen.setRightPanel).not.toHaveBeenCalled()
		})
	})

	describe("unread", () => {
		test("shows the badge without marking a collapsed thread read", () => {
			useThreadRead(makeThreadRead(0))
			render(thread(replies(2)))
			expect(text()).toContain("2 new")
			expect(threadRead.markRead).not.toHaveBeenCalled()
		})

		test("hides the badge and marks read while the panel is open", () => {
			useThreadRead(makeThreadRead(0))
			const list = replies(2)
			render(thread(list), true)
			expect(text()).not.toContain("new")
			expect(threadRead.markRead).toHaveBeenLastCalledWith(ROOT, list)
		})

		test("marks a reply that arrives while the panel is open", () => {
			useThreadRead(makeThreadRead(0))
			const list = replies(2)
			render(thread(list), true)
			const more = [...list, reply()]
			render(thread(more), true)
			expect(text()).not.toContain("new")
			expect(threadRead.markRead).toHaveBeenLastCalledWith(ROOT, more)
			render(thread(more), false)
			expect(text()).not.toContain("new")
		})

		test("counts a reply that arrives after the panel is closed", () => {
			useThreadRead(makeThreadRead(0))
			const list = replies(2)
			render(thread(list), true)
			render(thread(list), false)
			render(thread([...list, reply()]), false)
			expect(text()).toContain("1 new")
		})

		test("hides the badge and marks read on peek", () => {
			useThreadRead(makeThreadRead(0))
			const list = replies(2)
			render(thread(list))
			click(button("Peek inline"))
			expect(text()).not.toContain("new")
			expect(threadRead.markRead).toHaveBeenLastCalledWith(ROOT, list)
			click(button("Collapse"))
			expect(text()).not.toContain("new")
		})
	})

	describe("root not loaded", () => {
		const prevOn = (timestamp: number) =>
			reply({ timestamp, content: { msgtype: "m.text", body: "x" }, relation_type: undefined })
		const separators = (date: number) => text().split(formatDate(newSafeDate(date))).length - 1

		test("quotes the root above the row", () => {
			render(thread(replies(1), false))
			const quoted = container.querySelector("[data-quoted]")!
			expect(quoted?.getAttribute("data-quoted")).toBe(ROOT)
			expect(mocks.replyIDBody).toHaveBeenLastCalledWith(expect.objectContaining({ roomCtx, eventID: ROOT }))
			expect(quoted.compareDocumentPosition(button("View thread")) & Node.DOCUMENT_POSITION_FOLLOWING)
				.toBeTruthy()
		})

		test("gives a partial row that is the first item a date separator", () => {
			render(thread(replies(2), false), false, null)
			expect(separators(NOW)).toBe(1)
		})

		test("shows one date separator when the day changes", () => {
			render(thread(replies(2), false), false, prevOn(NOW - DAY))
			expect(separators(NOW)).toBe(1)
			const separator = [...container.querySelectorAll("*")]
				.filter(el => el.textContent === formatDate(newSafeDate(NOW))).pop()!
			expect(separator.compareDocumentPosition(button("View thread")) & Node.DOCUMENT_POSITION_FOLLOWING)
				.toBeTruthy()
		})

		test("shows no date separator within one day", () => {
			render(thread(replies(2), false), false, prevOn(NOW - MINUTE))
			expect(separators(NOW)).toBe(0)
			expect(container.querySelector("[data-quoted]")).toBeTruthy()
		})

		test("shows no quote and no date separator when the root is loaded", () => {
			render(thread(replies(2), true), false, prevOn(NOW - DAY))
			expect(container.querySelector("[data-quoted]")).toBeNull()
			expect(separators(NOW)).toBe(0)
			expect(text()).toContain("2 replies")
		})
	})
})
