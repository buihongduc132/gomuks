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

export const isAtBottom = (view: Element) => view.scrollTop + view.clientHeight + 1 >= view.scrollHeight

// Maps the rows inside the viewport to their position in it.
export type ScrollAnchors = Map<Element, number>

export function getScrollAnchors(view: Element): ScrollAnchors {
	const { top, bottom } = view.getBoundingClientRect()
	const anchors: ScrollAnchors = new Map()
	for (const row of view.querySelectorAll(".timeline-list > *, .thread-peek > *")) {
		const rect = row.getBoundingClientRect()
		if (rect.height > 0 && rect.bottom > top && rect.top < bottom) {
			anchors.set(row, rect.top)
		}
	}
	return anchors
}

// Keeps the rows that were in the viewport in place after something was added above them. Thread rows move up
// when older replies are loaded, so follow the row that was pushed down the most, i.e. one that didn't move up.
// Positions are relative to the viewport, because the browser may change scrollTop on its own when rows move.
export function restoreScroll(view: Element, anchors: ScrollAnchors) {
	const changes = [...anchors]
		.filter(([row]) => view.contains(row))
		.map(([row, oldTop]) => row.getBoundingClientRect().top - oldTop)
	if (changes.length > 0) {
		view.scrollTop += Math.max(...changes)
	}
}
