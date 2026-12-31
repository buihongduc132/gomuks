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
import type { MemDBEvent } from "@/api/types"
import ClientContext from "../ClientContext.ts"
import MainScreenContext, { MainScreenContextFields } from "../MainScreenContext.ts"
import { RoomContext, RoomContextData } from "../roomview/roomcontext.ts"
import type { TimelineEventViewType } from "./TimelineEvent.tsx"

vi.mock("../menu", () => ({
	EventFullMenu: () => null,
	EventHoverMenu: () => null,
	MenuPositioner: () => null,
}))
vi.mock("../modal", async () => {
	const { createContext } = await import("react")
	return {
		LightboxContext: createContext(() => {}),
		ModalContext: createContext(() => {}),
		NestableModalContext: createContext(() => {}),
		modals: {},
	}
})
vi.mock("./ReadReceipts.tsx", () => ({ default: () => null }))
vi.mock("./ReplyBody.tsx", () => ({ ReplyBody: () => null, ReplyIDBody: () => null }))
vi.mock("../urlpreview/URLPreview.tsx", () => ({ default: () => null }))

// vitest.config.ts has no svgr plugin, so "?react" icons would render as invalid tag names
for (const path of Object.keys(import.meta.glob("/src/icons/**/*.svg"))) {
	vi.doMock(`${path}?react`, () => ({ default: () => <svg/> }))
}
const { default: TimelineEvent } = await import("./TimelineEvent.tsx")

const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime()
const threadRelation = { rel_type: "m.thread", event_id: "$root" }

let nextRow = 1

function msg(overrides: Partial<MemDBEvent> = {}): MemDBEvent {
	const row = nextRow++
	return {
		mem: true,
		pending: false,
		rowid: row,
		timeline_rowid: row,
		room_id: "!room:example.com",
		event_id: `$evt${row}`,
		sender: "@alice:example.com",
		type: "m.room.message",
		timestamp: NOW + row * 1000,
		content: { msgtype: "m.text", body: `message ${row}` },
		unsigned: {},
		unread_type: 0,
		...overrides,
	}
}

const threadReply = () => msg({
	content: { "msgtype": "m.text", "body": "in thread", "m.relates_to": threadRelation },
	relation_type: "m.thread",
	relates_to: "$root",
})

describe("TimelineEvent after a thread row", () => {
	let container: HTMLDivElement
	let root: Root
	let roomCtx: RoomContextData

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
		localStorage.clear()
		const store = new RoomStateStore({ room_id: "!room:example.com" } as never, {
			userID: "@me:example.com",
			serverPreferenceCache: {},
			localPreferenceCache: {},
		} as never)
		roomCtx = new RoomContextData(store)
		container = document.createElement("div")
		document.body.appendChild(container)
		root = createRoot(container)
	})

	afterEach(() => {
		act(() => root.unmount())
		container.remove()
	})

	function render(evt: MemDBEvent, prevEvt: MemDBEvent, viewType: TimelineEventViewType, isAfterThread?: boolean) {
		const client = { userID: "@me:example.com", requestMemberEvent: vi.fn(), requestEvent: vi.fn() }
		const mainScreen = { clickRightPanelOpener: vi.fn() } as unknown as MainScreenContextFields
		act(() => root.render(
			<ClientContext value={client as never}>
				<MainScreenContext value={mainScreen}>
					<RoomContext value={roomCtx}>
						{createElement(TimelineEvent, { evt, prevEvt, viewType, disableMenu: true, isAfterThread })}
					</RoomContext>
				</MainScreenContext>
			</ClientContext>,
		))
	}

	const hasAvatar = () => container.querySelector("img.avatar") !== null
	const hasSenderName = () => container.textContent!.includes("alice")

	// The row of a loaded root leaves the root as the previous event, a partial row the first reply
	test.each([
		["the root of the row", () => msg()],
		["the first reply of a partial row", threadReply],
	])("shows avatar and sender after a thread row when the previous event is %s", (_name, makePrev) => {
		const prev = makePrev()
		render(msg(), prev, "timeline", true)
		expect(hasAvatar()).toBe(true)
		expect(hasSenderName()).toBe(true)
	})

	test.each([
		["a plain message", () => msg()],
		["a thread reply", threadReply],
	])("merges without a thread row before it after %s of the same sender", (_name, makePrev) => {
		const prev = makePrev()
		render(msg(), prev, "timeline")
		expect(container.textContent).toContain("message")
		expect(hasAvatar()).toBe(false)
		expect(hasSenderName()).toBe(false)
	})

	test("stops merging when a thread row appears above it", () => {
		const prev = msg()
		const evt = msg()
		render(evt, prev, "timeline")
		expect(hasAvatar()).toBe(false)
		render(evt, prev, "timeline", true)
		expect(hasAvatar()).toBe(true)
		expect(hasSenderName()).toBe(true)
	})

	test("still merges two replies in the thread view", () => {
		const prev = threadReply()
		render(threadReply(), prev, "thread")
		expect(container.textContent).toContain("in thread")
		expect(hasAvatar()).toBe(false)
		expect(hasSenderName()).toBe(false)
	})

	test("still merges after a thread reply in the context view", () => {
		const prev = threadReply()
		render(msg(), prev, "context")
		expect(hasAvatar()).toBe(false)
		expect(hasSenderName()).toBe(false)
	})
})
