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
import { act } from "react"
import { type Root, createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { RoomStateStore } from "@/api/statestore/room.ts"
import { EventID, MemDBEvent, RawDBEvent, UnreadType, UserID } from "@/api/types"
import ClientContext from "../ClientContext.ts"
import { RoomContext, RoomContextData, useRoomContext } from "../roomview/roomcontext.ts"

const mocks = vi.hoisted(() => ({
	finishThreadJump: vi.fn(),
	composerCtx: null as unknown,
}))

vi.mock("../util/jumpToEvent.tsx", () => ({
	finishThreadJump: mocks.finishThreadJump,
	jumpToEvent: vi.fn(),
	jumpToEventInView: vi.fn(),
	jumpToVisibleEvent: vi.fn(),
}))
vi.mock("../composer/MessageComposer.tsx", () => {
	const Composer = () => {
		mocks.composerCtx = useRoomContext()
		return <div data-composer/>
	}
	return { default: Composer }
})
vi.mock("./TimelineEvent.tsx", () => ({
	default: ({ evt }: { evt: MemDBEvent }) => <div data-event-id={evt.event_id}/>,
}))
vi.mock("./ThreadSummary.tsx", () => ({ default: () => null }))

// vitest.config.ts has no svgr plugin, so "?react" icons would render as invalid tag names
for (const path of Object.keys(import.meta.glob("/src/icons/**/*.svg"))) {
	vi.doMock(`${path}?react`, () => ({ default: () => <svg/> }))
}
const { default: ThreadView } = await import("./ThreadView.tsx")

const ME: UserID = "@me:example.com"
const ROOT: EventID = "$root"
const NOW = 1700000000000

interface Load {
	resolve: (res: { events: RawDBEvent[], next_batch?: string }) => void
	reject: (err: Error) => void
}

let nextRow = 1

function reply(id: EventID, overrides: Partial<RawDBEvent> = {}): RawDBEvent {
	const row = nextRow++
	return {
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: id,
		sender: "@alice:example.com",
		type: "m.room.message",
		timestamp: NOW + row,
		content: { msgtype: "m.text", body: id, "m.relates_to": { rel_type: "m.thread", event_id: ROOT }},
		relation_type: "m.thread",
		relates_to: ROOT,
		unsigned: {},
		unread_type: UnreadType.None,
		...overrides,
	}
}

const drawnIn = (elem: Element) =>
	[...elem.querySelectorAll("[data-event-id]")].map(el => el.getAttribute("data-event-id"))

describe("ThreadView", () => {
	let container: HTMLDivElement
	let root: Root
	let mounted: boolean
	let store: RoomStateStore
	let loads: Load[]
	// What finishThreadJump could see at the time of each call
	let jumpCalls: { drawn: (string | null)[], pendingJump: unknown }[]
	const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
		localStorage.clear()
		window.HTMLElement.prototype.scrollIntoView = vi.fn()
		nextRow = 1
		loads = []
		jumpCalls = []
		mocks.composerCtx = null
		mocks.finishThreadJump.mockReset()
		mocks.finishThreadJump.mockImplementation((ctx: RoomContextData, _root: EventID, view: Element | null) => {
			jumpCalls.push({ drawn: view ? drawnIn(view) : [], pendingJump: ctx.store.pendingThreadJump })
		})
		store = new RoomStateStore({ room_id: "!room:example.com" } as never, {
			userID: ME,
			serverPreferenceCache: {},
			localPreferenceCache: {},
			widgetListeners: new Set(),
		} as never)
		container = document.createElement("div")
		document.body.appendChild(container)
		root = createRoot(container)
		mounted = false
	})

	afterEach(() => {
		close()
		container.remove()
		window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView
		vi.restoreAllMocks()
	})

	function open() {
		const client = {
			userID: ME,
			store: { preferenceSub: { subscribe: () => () => {}, getData: () => 0 }},
			rpc: {
				paginateManual: vi.fn(() => new Promise((resolve, reject) => loads.push({ resolve, reject }))),
			},
			requestEvent: vi.fn(),
		}
		const parentCtx = new RoomContextData(store)
		mounted = true
		act(() => root.render(
			<ClientContext value={client as never}>
				<RoomContext value={parentCtx}>
					<ThreadView threadRoot={ROOT}/>
				</RoomContext>
			</ClientContext>,
		))
	}

	function close() {
		if (mounted) {
			mounted = false
			act(() => root.unmount())
			root = createRoot(container)
		}
	}

	// The server returns the newest event first
	const finishLoad = (events: RawDBEvent[] = [], nextBatch?: string) => act(async () => {
		loads[loads.length - 1].resolve({ events: [...events].reverse(), next_batch: nextBatch })
	})

	const failLoad = () => {
		vi.spyOn(console, "error").mockImplementation(() => {})
		return act(async () => {
			loads[loads.length - 1].reject(new Error("nope"))
		})
	}

	// Adds an own event the same way the client does before the server confirms it
	function send(id: EventID, sendError: string = "not sent", overrides: Partial<RawDBEvent> = {}): RawDBEvent {
		const evt = reply(id, { sender: ME, timeline_rowid: 0, send_error: sendError, ...overrides })
		act(() => {
			store.pendingEvents.push(evt.rowid)
			store.applyEvent(evt, true)
			store.notifyTimelineSubscribers()
		})
		return evt
	}

	const drawn = () => drawnIn(container.querySelector(".timeline-list")!)

	const lastThreadEventID = () => (mocks.composerCtx as RoomContextData).lastThreadEventID

	// Per call: got the context of the thread view, the root, got an element.
	// Plain values only, because printing a room context in a failure diff throws.
	const jumpArgs = () => mocks.finishThreadJump.mock.calls.map(([ctx, threadRoot, view]) =>
		[ctx === mocks.composerCtx, threadRoot, view instanceof window.Element])

	describe("pending events", () => {
		test("draws a sending and a failed reply of the thread after the loaded messages", async () => {
			send("~failed", "M_FORBIDDEN")
			send("~sending")
			open()
			await finishLoad([reply("$r1"), reply("$r2")])
			expect(drawn()).toEqual(["$r1", "$r2", "~failed", "~sending"])
		})

		test("draws a reply that is sent while the view is open", async () => {
			open()
			await finishLoad([reply("$r1")])
			send("~sending")
			expect(drawn()).toEqual(["$r1", "~sending"])
		})

		test("draws no pending event of another thread or of the main timeline", async () => {
			open()
			await finishLoad([reply("$r1")])
			send("~other", "not sent", {
				content: { msgtype: "m.text", body: "x", "m.relates_to": { rel_type: "m.thread", event_id: "$else" }},
				relates_to: "$else",
			})
			send("~main", "not sent", {
				content: { msgtype: "m.text", body: "x" }, relation_type: undefined, relates_to: undefined,
			})
			send("~mine")
			expect(drawn()).toEqual(["$r1", "~mine"])
		})

		test("draws a reply once after the sent event is appended", async () => {
			open()
			await finishLoad([reply("$r1")])
			const pending = send("~sending")
			act(() => store.applySendComplete({ ...pending, event_id: "$sent", send_error: undefined }))
			act(() => store.applySync({
				events: [{ ...pending, event_id: "$sent", send_error: undefined, timeline_rowid: 100 }],
				timeline: [{ timeline_rowid: 100, event_rowid: pending.rowid }],
			} as never, false))
			expect(drawn()).toEqual(["$r1", "$sent"])
			expect(lastThreadEventID()).toBe("$sent")
		})

		test("draws a reply once when the load returns it while it still counts as pending", async () => {
			const pending = send("~sending")
			open()
			await finishLoad([{ ...pending, event_id: "$sent", send_error: undefined, timeline_rowid: 100 }])
			expect(drawn()).toEqual(["$sent"])
		})

		test("never takes a pending event as the last thread event", async () => {
			send("~before")
			open()
			await finishLoad([reply("$r1"), reply("$r2")])
			expect(lastThreadEventID()).toBe("$r2")
			send("~after")
			send("~failed", "M_FORBIDDEN")
			expect(drawn()).toEqual(["$r1", "$r2", "~before", "~after", "~failed"])
			expect(lastThreadEventID()).toBe("$r2")
		})

		test("has no last thread event when the thread has only pending events", async () => {
			open()
			await finishLoad([])
			send("~sending")
			expect(drawn()).toEqual(["~sending"])
			expect(lastThreadEventID()).toBeNull()
		})
	})

	describe("pending thread jump", () => {
		test("finishes the jump once, after the first load drew the replies", async () => {
			store.pendingThreadJump = { threadRoot: ROOT, evtID: "$r1" }
			open()
			expect(mocks.finishThreadJump).not.toHaveBeenCalled()
			await finishLoad([reply("$r1")])
			expect(jumpArgs()).toEqual([[true, ROOT, true]])
			expect(jumpCalls).toEqual([{ drawn: ["$r1"], pendingJump: { threadRoot: ROOT, evtID: "$r1" }}])
		})

		test("finishes the jump also when the first load fails", async () => {
			open()
			expect(mocks.finishThreadJump).not.toHaveBeenCalled()
			await failLoad()
			expect(jumpArgs()).toEqual([[true, ROOT, true]])
		})

		test("does not finish a jump again after loading more history", async () => {
			open()
			await finishLoad([reply("$r2")], "older")
			const button = [...container.querySelectorAll("button")]
				.find(btn => btn.textContent === "Load more history")!
			act(() => {
				button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
			})
			expect(loads).toHaveLength(2)
			await finishLoad([reply("$r1")])
			expect(drawn()).toEqual(["$r1", "$r2"])
			expect(mocks.finishThreadJump).toHaveBeenCalledTimes(1)
		})

		test.each([
			["ends", () => finishLoad([reply("$r1")])],
			["fails", () => failLoad()],
		])("clears the jump of its thread when closed before the load %s", async (_, endLoad) => {
			store.pendingThreadJump = { threadRoot: ROOT, evtID: "$r1" }
			open()
			close()
			expect(store.pendingThreadJump).toBeNull()
			await endLoad()
			expect(store.pendingThreadJump).toBeNull()
			expect(mocks.finishThreadJump).not.toHaveBeenCalled()
		})

		test("keeps a jump for another thread when closed before the load ends", async () => {
			open()
			store.pendingThreadJump = { threadRoot: "$else", evtID: "$x" }
			close()
			expect(store.pendingThreadJump).toEqual({ threadRoot: "$else", evtID: "$x" })
			await finishLoad([reply("$r1")])
			expect(store.pendingThreadJump).toEqual({ threadRoot: "$else", evtID: "$x" })
		})

		test("keeps a second jump when the load of the closed view ends", async () => {
			const jump = { threadRoot: ROOT, evtID: "$r1" as EventID }
			store.pendingThreadJump = jump
			open()
			close()
			// The user jumps again while the first load still runs
			store.pendingThreadJump = jump
			open()
			await act(async () => loads[0].resolve({ events: []}))
			await finishLoad([reply("$r1")])
			expect(jumpCalls).toEqual([{ drawn: ["$r1"], pendingJump: jump }])
		})

		test("does not jump when reopened before the load of the closed view ends", async () => {
			store.pendingThreadJump = { threadRoot: ROOT, evtID: "$r1" }
			open()
			close()
			// The user opens the panel again, without a jump, and this load ends first
			open()
			await finishLoad([reply("$r1")])
			expect(jumpCalls).toEqual([{ drawn: ["$r1"], pendingJump: null }])
		})
	})
})
