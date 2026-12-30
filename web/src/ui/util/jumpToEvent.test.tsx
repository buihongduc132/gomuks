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
import type { RoomContextData } from "../roomview/roomcontext.ts"
import { jumpToEvent, jumpToEventInView, jumpToVisibleEvent } from "./jumpToEvent"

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
		},
		scrolledToBottom: true,
	}) as unknown as RoomContextData
	const setRightPanel = vi.fn()
	let panel: { currentRightPanel: unknown, setRightPanel: typeof setRightPanel }
	let decoy: HTMLElement
	let target: HTMLElement

	function makeEventElement(evtID: string): HTMLElement {
		const el = document.createElement("div")
		el.setAttribute("data-event-id", evtID)
		el.scrollIntoView = vi.fn()
		return el
	}

	// Opening the panel renders the thread view. The decoy is an element outside of it with the same event ID.
	function renderPanel() {
		decoy = makeEventElement("$reply")
		const threadView = document.createElement("div")
		threadView.className = "thread-view"
		target = makeEventElement("$reply")
		threadView.appendChild(target)
		document.body.append(decoy, threadView)
	}

	beforeEach(() => {
		document.body.innerHTML = ""
		window.openNestableModal = vi.fn()
		setRightPanel.mockReset()
		setRightPanel.mockImplementation(renderPanel)
		panel = { currentRightPanel: null, setRightPanel }
		window.mainScreenContext = panel as unknown as typeof window.mainScreenContext
		vi.useFakeTimers()
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	const jumps = [
		["jumpToEvent", (evtID: string) => jumpToEvent(roomCtx(), evtID as never)],
		["jumpToEventInView", (evtID: string) =>
			jumpToEventInView(roomCtx(), evtID as never, document.createElement("div"))],
	] as const

	describe.each(jumps)("%s", (_name, jump) => {
		test("opens the thread panel and highlights the reply inside it after 500 ms", () => {
			jump("$reply")
			expect(setRightPanel).toHaveBeenCalledTimes(1)
			expect(setRightPanel.mock.calls[0][0]).toEqual({ type: "thread", threadRoot: "$root" })
			expect(window.openNestableModal).not.toHaveBeenCalled()
			expect(target.classList.contains("jump-highlight")).toBe(false)

			vi.advanceTimersByTime(500)
			expect(target.classList.contains("jump-highlight")).toBe(true)
			expect(target.scrollIntoView).toHaveBeenCalled()
			expect(decoy.classList.contains("jump-highlight")).toBe(false)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("opens no context modal when the thread view has the reply", () => {
			jump("$reply")
			vi.advanceTimersByTime(5000)
			expect(target.scrollIntoView).toHaveBeenCalledTimes(1)
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("uses the context modal when the thread view does not have the reply after 500 ms", () => {
			setRightPanel.mockImplementation(() => {
				const threadView = document.createElement("div")
				threadView.className = "thread-view"
				threadView.appendChild(makeEventElement("$newer"))
				document.body.append(threadView)
			})
			jump("$reply")
			vi.advanceTimersByTime(499)
			expect(window.openNestableModal).not.toHaveBeenCalled()
			vi.advanceTimersByTime(1)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
			expect(window.openNestableModal).toHaveBeenCalledWith({ type: "eventContext", evtID: "$reply" })
		})

		test("ignores a copy of the reply outside the thread view", () => {
			let outside: HTMLElement
			setRightPanel.mockImplementation(() => {
				outside = makeEventElement("$reply")
				const threadView = document.createElement("div")
				threadView.className = "thread-view"
				document.body.append(outside, threadView)
			})
			jump("$reply")
			vi.advanceTimersByTime(500)
			expect(outside!.classList.contains("jump-highlight")).toBe(false)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal when no thread view was rendered", () => {
			let outside: HTMLElement
			setRightPanel.mockImplementation(() => {
				outside = makeEventElement("$reply")
				document.body.append(outside)
			})
			jump("$reply")
			vi.advanceTimersByTime(500)
			expect(outside!.classList.contains("jump-highlight")).toBe(false)
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("opens the panel when it shows another thread", () => {
			panel.currentRightPanel = { type: "thread", threadRoot: "$elsewhere" }
			jump("$reply")
			expect(setRightPanel).toHaveBeenCalledTimes(1)
			expect(setRightPanel.mock.calls[0][0]).toEqual({ type: "thread", threadRoot: "$root" })
			expect(window.openNestableModal).not.toHaveBeenCalled()
		})

		test("uses the context modal when the panel already shows the thread", () => {
			panel.currentRightPanel = { type: "thread", threadRoot: "$root" }
			jump("$reply")
			vi.advanceTimersByTime(500)
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal for an unknown event", () => {
			jump("$unknown")
			vi.advanceTimersByTime(500)
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})

		test("uses the context modal for a known event outside any thread", () => {
			jump("$plain")
			vi.advanceTimersByTime(500)
			expect(setRightPanel).not.toHaveBeenCalled()
			expect(window.openNestableModal).toHaveBeenCalledTimes(1)
		})
	})
})
