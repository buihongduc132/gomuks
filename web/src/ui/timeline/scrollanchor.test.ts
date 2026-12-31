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
import { getScrollAnchors, isAtBottom, restoreScroll } from "./scrollanchor.ts"

// The view covers this part of the page
const VIEW_TOP = 100
const VIEW_HEIGHT = 500

describe("scroll anchoring", () => {
	let view: HTMLDivElement
	let list: HTMLDivElement
	// Where each element is in the content of the view. jsdom has no layout.
	let layout: Map<Element, { top: number, height: number }>

	function fakeLayout(elem: Element, top: () => number, height: () => number) {
		elem.getBoundingClientRect = () => ({
			top: top(), bottom: top() + height(), height: height(), left: 0, right: 800, width: 800, x: 0, y: top(),
		}) as DOMRect
		Object.defineProperty(elem, "offsetHeight", { get: height, configurable: true })
	}

	function row(contentTop: number, height: number, parent: Element = list): HTMLDivElement {
		const elem = document.createElement("div")
		layout.set(elem, { top: contentTop, height })
		fakeLayout(
			elem,
			() => VIEW_TOP + layout.get(elem)!.top - view.scrollTop,
			() => layout.get(elem)!.height,
		)
		parent.appendChild(elem)
		return elem
	}

	const move = (elem: Element, by: number) => {
		layout.get(elem)!.top += by
	}

	const screenTop = (elem: Element) => elem.getBoundingClientRect().top

	beforeEach(() => {
		document.body.innerHTML = ""
		layout = new Map()
		view = document.createElement("div")
		view.className = "timeline-view"
		Object.defineProperties(view, {
			scrollTop: { value: 1000, writable: true },
			clientHeight: { value: VIEW_HEIGHT },
		})
		fakeLayout(view, () => VIEW_TOP, () => VIEW_HEIGHT)
		list = document.createElement("div")
		list.className = "timeline-list"
		view.appendChild(list)
		document.body.appendChild(view)
	})

	describe("isAtBottom", () => {
		test.each([
			[0, true],
			[0.5, true],
			[1, true],
			[2, false],
			[300, false],
		])("with %s px left below the view is %s", (left, expected) => {
			Object.defineProperty(view, "scrollHeight", { value: view.scrollTop + VIEW_HEIGHT + left })
			expect(isAtBottom(view)).toBe(expected)
		})

		test("is true when the content is shorter than the view", () => {
			view.scrollTop = 0
			Object.defineProperty(view, "scrollHeight", { value: 100 })
			expect(isAtBottom(view)).toBe(true)
		})
	})

	// A thread block with an open peek, like ThreadSummary draws it
	function peekedThread(contentTop: number, height: number) {
		const block = row(contentTop, height)
		block.className = "thread-summary"
		const summaryRow = row(contentTop, 40, block)
		const peek = row(contentTop + 40, height - 40, block)
		peek.className = "thread-peek"
		return { block, summaryRow, peek }
	}

	describe("open peek", () => {
		test("stores the visible direct children of every open peek", () => {
			const first = peekedThread(500, 700)
			const above = row(540, 100, first.peek)
			const read = row(1050, 100, first.peek)
			const nested = row(1060, 20, read)
			const empty = row(1150, 0, first.peek)
			const second = peekedThread(1200, 700)
			const other = row(1300, 100, second.peek)
			const below = row(1800, 50, second.peek)
			const anchors = getScrollAnchors(view)
			expect(new Set(anchors.keys())).toEqual(new Set([first.block, read, second.block, other]))
			expect(anchors.get(read)).toBe(screenTop(read))
			for (const elem of [above, nested, empty, below, first.summaryRow, first.peek]) {
				expect(anchors.has(elem)).toBe(false)
			}
		})

		test.each([
			["nothing", 0],
			["older messages", 400],
		])("keeps the peeked reply in place when older replies and %s above the thread are added", (_name, above) => {
			// The block is taller than the view and starts above it
			const { block, summaryRow, peek } = peekedThread(500, 2000)
			const read = row(1050, 100, peek)
			const next = row(1150, 100, peek)
			const before = screenTop(read)
			const anchors = getScrollAnchors(view)
			const older = 300
			for (const elem of [block, summaryRow, peek]) {
				move(elem, above)
			}
			layout.get(block)!.height += older
			layout.get(peek)!.height += older
			peek.insertBefore(row(540 + above, older, peek), read)
			move(read, above + older)
			move(next, above + older)
			restoreScroll(view, anchors)
			expect(screenTop(read)).toBe(before)
			expect(view.scrollTop).toBe(1000 + above + older)
		})
	})

	describe("getScrollAnchors", () => {
		test("stores only the direct children of the list which have a height and are in view", () => {
			const above = row(100, 50)
			const first = row(1010, 100)
			const empty = row(1110, 0)
			const second = row(1110, 100)
			const below = row(2000, 50)
			const nested = row(1020, 20, first)
			const outsideList = row(1020, 20, view)
			const anchors = getScrollAnchors(view)
			expect(new Set(anchors.keys())).toEqual(new Set([first, second]))
			for (const elem of [above, empty, below, nested, outsideList]) {
				expect(anchors.has(elem)).toBe(false)
			}
		})

		test("stores the position on the screen, not the position in the content", () => {
			const first = row(1010, 100)
			expect(getScrollAnchors(view).get(first)).toBe(screenTop(first))
		})

		test("stores a row which is taller than the view and cut at both edges", () => {
			const tall = row(800, 1000)
			expect([...getScrollAnchors(view).keys()]).toEqual([tall])
		})
	})

	describe("restoreScroll", () => {
		test.each([400, -50])("keeps the text in place when all rows move by %i", by => {
			const rows = [row(1010, 100), row(1110, 100), row(1210, 100)]
			const before = screenTop(rows[0])
			const anchors = getScrollAnchors(view)
			rows.forEach(elem => move(elem, by))
			restoreScroll(view, anchors)
			expect(view.scrollTop).toBe(1000 + by)
			expect(screenTop(rows[0])).toBe(before)
		})

		// The browser moves scrollTop by itself while rows move
		test.each([
			["reset it to the start", 0],
			["already followed the new rows", 1400],
			["moved it part of the way", 1150],
		])("puts the row which stayed back when the browser %s", (_name, browserScrollTop) => {
			const threadRow = row(1010, 40)
			const read = row(1050, 100)
			const next = row(1150, 100)
			const before = screenTop(read)
			const anchors = getScrollAnchors(view)
			move(threadRow, -700)
			move(read, 400)
			move(next, 400)
			view.scrollTop = browserScrollTop
			restoreScroll(view, anchors)
			expect(screenTop(read)).toBe(before)
			expect(view.scrollTop).toBe(1400)
		})

		test.each([
			["up", -700],
			["down less than the others", 40],
			["not at all", 0],
		])("is not decided by a first row which moved %s with its thread", (_name, threadMove) => {
			const threadRow = row(1010, 40)
			const read = row(1050, 100)
			const next = row(1150, 100)
			const before = screenTop(read)
			const anchors = getScrollAnchors(view)
			move(threadRow, threadMove)
			move(read, 400)
			move(next, 400)
			restoreScroll(view, anchors)
			expect(view.scrollTop).toBe(1400)
			expect(screenTop(read)).toBe(before)
		})

		test("ignores a row which was removed", () => {
			const gone = row(1010, 100)
			const read = row(1110, 100)
			const anchors = getScrollAnchors(view)
			gone.remove()
			// Whatever a detached element reports must not count
			move(gone, 9999)
			move(read, 300)
			restoreScroll(view, anchors)
			expect(view.scrollTop).toBe(1300)
		})

		test("does not scroll when no stored row is left", () => {
			const gone = row(1010, 100)
			const anchors = getScrollAnchors(view)
			gone.remove()
			row(1500, 100)
			restoreScroll(view, anchors)
			expect(view.scrollTop).toBe(1000)
		})

		test("does not scroll when nothing was stored", () => {
			const anchors = getScrollAnchors(view)
			row(1010, 100)
			restoreScroll(view, anchors)
			expect(view.scrollTop).toBe(1000)
		})
	})
})
