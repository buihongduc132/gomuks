// gomuks - A Matrix client written in Go.
// Copyright (C) 2024 Tulir Asokan
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { EventID } from "@/api/types"
import type { RoomContextData } from "../roomview/roomcontext.ts"
import { finishThreadJump, jumpToEvent, jumpToEventInView, jumpToVisibleEvent } from "./jumpToEvent"

// Mock heavy deps
vi.mock("../modal", () => ({
	modals: {
		eventContext: vi.fn((_roomCtx: unknown, evtID: string) => ({ type: "eventContext", evtID })),
	},
}))
vi.mock("../roomview/roomcontext.ts", () => ({
	RoomContextData: class MockRoomContextData {
		store = { timeline: [], eventsByID: new Map() }
		scrolledToBottom = true
	},
}))

// Must declare global for TypeScript
declare global {
	interface Window {
		openNestableModal: (modal: unknown) => void
	}
}

const emptyRoomCtx = () =>
	({ store: { timeline: [], eventsByID: new Map() }, scrolledToBottom: true }) as unknown as RoomContextData

describe("jumpToVisibleEvent", () => {
	beforeEach(() => {
		document.body.innerHTML = ""
	})

	test("returns false when evtID is empty", () => {
		expect(jumpToVisibleEvent("")).toBe(false)
	})

	test("returns false when element not found", () => {
		expect(jumpToVisibleEvent("$event123")).toBe(false)
	})

	test("returns true and scrolls element into view when found", () => {
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$event123")
		document.body.appendChild(el)
		el.scrollIntoView = vi.fn()
		el.classList.add = vi.fn()

		expect(jumpToVisibleEvent("$event123")).toBe(true)
		expect(el.scrollIntoView).toHaveBeenCalledWith({ block: "center" })
		expect(el.classList.add).toHaveBeenCalledWith("jump-highlight")
	})

	test("uses parent element for querySelector when provided", () => {
		const parent = document.createElement("div")
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$evt")
		parent.appendChild(el)
		el.scrollIntoView = vi.fn()
		el.classList.add = vi.fn()

		expect(jumpToVisibleEvent("$evt", parent)).toBe(true)
		expect(el.scrollIntoView).toHaveBeenCalled()
	})

	test("updates scrolledToBottom when roomCtx provided", () => {
		const parent = document.createElement("div")
		Object.defineProperty(parent, "scrollHeight", { value: 500 })
		Object.defineProperty(parent, "scrollTop", { value: 100 })
		Object.defineProperty(parent, "clientHeight", { value: 400 })
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$evt")
		parent.appendChild(el)
		el.scrollIntoView = vi.fn()
		el.classList.add = vi.fn()

		const roomCtx = { scrolledToBottom: false } as unknown as RoomContextData
		jumpToVisibleEvent("$evt", parent, roomCtx)
		// scrollHeight(500) - scrollTop(100) - clientHeight(400) = 0, which is < 5
		expect(roomCtx.scrolledToBottom).toBe(true)
	})

	test("adds fadeout classes after timeout", () => {
		vi.useFakeTimers()
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$evt")
		document.body.appendChild(el)
		el.scrollIntoView = vi.fn()

		jumpToVisibleEvent("$evt")
		expect(el.classList.contains("jump-highlight")).toBe(true)

		// Advance past 3000ms to trigger fadeout
		vi.advanceTimersByTime(3000)
		expect(el.classList.contains("jump-highlight-fadeout")).toBe(true)
		expect(el.classList.contains("jump-highlight")).toBe(false)

		// Advance past 1500ms to remove fadeout
		vi.advanceTimersByTime(1500)
		expect(el.classList.contains("jump-highlight-fadeout")).toBe(false)

		vi.useRealTimers()
	})
})

describe("jumpToEvent", () => {
	beforeEach(() => {
		document.body.innerHTML = ""
		window.openNestableModal = vi.fn()
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	test("jumps to visible event without opening modal", () => {
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$evt1")
		document.body.appendChild(el)
		el.scrollIntoView = vi.fn()
		el.classList.add = vi.fn()

		const roomCtx = {
			store: { timeline: [{ event_rowid: 1 }], eventsByID: new Map() },
			scrolledToBottom: true,
		} as unknown as RoomContextData
		jumpToEvent(roomCtx, "$evt1")
		expect(window.openNestableModal).not.toHaveBeenCalled()
	})

	test("opens modal when event not visible and timeline empty (no retry)", () => {
		const roomCtx = emptyRoomCtx()
		jumpToEvent(roomCtx, "$evt2", false)
		expect(window.openNestableModal).toHaveBeenCalled()
	})

	test("retries with setTimeout when timeline empty and allowRetry=true", () => {
		const roomCtx = emptyRoomCtx()
		jumpToEvent(roomCtx, "$evt3", true)
		// Should not open modal yet
		expect(window.openNestableModal).not.toHaveBeenCalled()
		// Advance timer
		vi.advanceTimersByTime(600)
		// After retry, timeline still empty, so modal opens
		expect(window.openNestableModal).toHaveBeenCalled()
	})
})

describe("jumpToEventInView", () => {
	beforeEach(() => {
		document.body.innerHTML = ""
		window.openNestableModal = vi.fn()
	})

	test("uses modal when parent is null", () => {
		const roomCtx = emptyRoomCtx()
		jumpToEventInView(roomCtx, "$evt4", null)
		expect(window.openNestableModal).toHaveBeenCalled()
	})

	test("uses modal when element not found in parent", () => {
		const parent = document.createElement("div")
		const roomCtx = emptyRoomCtx()
		jumpToEventInView(roomCtx, "$evt5", parent)
		expect(window.openNestableModal).toHaveBeenCalled()
	})

	test("does not open modal when element found", () => {
		const parent = document.createElement("div")
		const el = document.createElement("div")
		el.setAttribute("data-event-id", "$evt6")
		parent.appendChild(el)
		el.scrollIntoView = vi.fn()
		el.classList.add = vi.fn()

		const roomCtx = emptyRoomCtx()
		jumpToEventInView(roomCtx, "$evt6", parent)
		expect(window.openNestableModal).not.toHaveBeenCalled()
	})
})

describe("jump to a collapsed thread reply", () => {
	const reply = {
		event_id: "$reply",
		content: { "m.relates_to": { rel_type: "m.thread", event_id: "$root" }},
		relation_type: "m.thread",
		relates_to: "$root",
	}
	const plain = { event_id: "$plain", content: { body: "hello" }}
	const roomCtx = () => ({
		store: {
			timeline: [{ event_rowid: 1 }],
			eventsByID: new Map<string, unknown>([["$reply", reply], ["$plain", plain]]),
			pendingThreadJump: null,
		},
		scrolledToBottom: true,
	}) as unknown as RoomContextData
	const setRightPanel = vi.fn()
	let panel: { currentRightPanel: unknown, setRightPanel: typeof setRightPanel }

	function makeEventElement(evtID: string): HTMLElement {
		const el = document.createElement("div")
		el.setAttribute("data-event-id", evtID)
		el.scrollIntoView = vi.fn()
		return el
	}

	// A copy of an event elsewhere in the page, for example in the main timeline
	function addOutsideView(evtID: string): HTMLElement {
		const el = makeEventElement(evtID)
		document.body.append(el)
		return el
	}

	// A thread view which has drawn one event
	function addThreadView(evtID: string) {
		const view = document.createElement("div")
		view.className = "thread-view"
		const drawn = makeEventElement(evtID)
		view.append(drawn)
		document.body.append(view)
		return { view, drawn }
	}

	const isHighlighted = (el: HTMLElement) => el.classList.contains("jump-highlight")

	// Every call uses up the pending jump
	function finish(ctx: RoomContextData, view: Element | null, threadRoot: EventID = "$root") {
		finishThreadJump(ctx, threadRoot, view)
		expect(ctx.store.pendingThreadJump).toBeNull()
	}

	beforeEach(() => {
		document.body.innerHTML = ""
		window.openNestableModal = vi.fn()
		setRightPanel.mockReset()
		panel = { currentRightPanel: null, setRightPanel }
		window.mainScreenContext = panel as unknown as typeof window.mainScreenContext
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	const jumps = [
		["jumpToEvent", (ctx: RoomContextData, evtID: EventID) => jumpToEvent(ctx, evtID)],
		["jumpToEventInView", (ctx: RoomContextData, evtID: EventID) =>
			jumpToEventInView(ctx, evtID, document.createElement("div"))],
	] as const

	describe.each(jumps)("%s", (_name, jump) => {
		test("stores the pending jump and opens the panel without a modal or a timer", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			expect(ctx.store.pendingThreadJump).toEqual({ threadRoot: "$root", evtID: "$reply" })
			expect(setRightPanel.mock.calls).toEqual([[{ type: "thread", threadRoot: "$root" }]])
			expect(vi.getTimerCount()).toBe(0)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("highlights the reply inside the loaded thread view without a modal", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			const { view, drawn } = addThreadView("$reply")
			// The view is scrolled up from its end
			Object.defineProperties(view, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 }})
			finish(ctx, view)
			expect(isHighlighted(drawn)).toBe(true)
			expect(drawn.scrollIntoView).toHaveBeenCalledWith({ block: "center" })
			expect(ctx.scrolledToBottom).toBe(false)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("uses the context modal when the thread view does not have the reply", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			finish(ctx, addThreadView("$newer").view)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
			expect(window.openNestableModal).toHaveBeenCalledWith({ type: "eventContext", evtID: "$reply" })
		})

		test("highlights the reply of the thread view, not a copy before it in the page", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			const outside = addOutsideView("$reply")
			const { view, drawn } = addThreadView("$reply")
			finish(ctx, view)
			expect(isHighlighted(drawn)).toBe(true)
			expect(isHighlighted(outside)).toBe(false)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("ignores a copy of the reply outside the thread view", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			const outside = addOutsideView("$reply")
			finish(ctx, addThreadView("$newer").view)
			expect(isHighlighted(outside)).toBe(false)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal and no page-wide lookup when there is no thread view", () => {
			const ctx = roomCtx()
			jump(ctx, "$reply")
			const outside = addOutsideView("$reply")
			finish(ctx, null)
			expect(isHighlighted(outside)).toBe(false)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("drops a pending jump for another thread", () => {
			const ctx = roomCtx()
			const { view, drawn } = addThreadView("$reply")
			for (const otherView of [view, null]) {
				// The view is added after the jump in the app, so jumpToEvent must not find it here
				view.remove()
				jump(ctx, "$reply")
				document.body.append(view)
				finish(ctx, otherView, "$elsewhere")
			}
			expect(isHighlighted(drawn)).toBe(false)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("opens the panel when it shows another thread", () => {
			panel.currentRightPanel = { type: "thread", threadRoot: "$elsewhere" }
			const ctx = roomCtx()
			jump(ctx, "$reply")
			expect(ctx.store.pendingThreadJump).toEqual({ threadRoot: "$root", evtID: "$reply" })
			expect(setRightPanel.mock.calls).toEqual([[{ type: "thread", threadRoot: "$root" }]])
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("uses the context modal when the panel already shows the thread", () => {
			panel.currentRightPanel = { type: "thread", threadRoot: "$root" }
			const ctx = roomCtx()
			jump(ctx, "$reply")
			expect(ctx.store.pendingThreadJump).toBeNull()
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal for an unknown event", () => {
			const ctx = roomCtx()
			jump(ctx, "$unknown")
			expect(ctx.store.pendingThreadJump).toBeNull()
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal for a known event outside any thread", () => {
			const ctx = roomCtx()
			jump(ctx, "$plain")
			expect(ctx.store.pendingThreadJump).toBeNull()
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})
	})

	test("does nothing when there is no pending jump", () => {
		const ctx = roomCtx()
		const { view, drawn } = addThreadView("$reply")
		finish(ctx, view)
		finish(ctx, null)
		expect(isHighlighted(drawn)).toBe(false)
		expect(drawn.scrollIntoView).not.toHaveBeenCalled()
		expect(window.openNestableModal).not.toHaveBeenCalled()
	})
})
