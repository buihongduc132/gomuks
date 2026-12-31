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
import { EventID, MemDBEvent, RawDBEvent, UnreadType } from "@/api/types"
import { NonNullCachedEventDispatcher } from "@/util/eventdispatcher.ts"
import ClientContext from "./ClientContext.ts"
import { jumpToEvent } from "./util/jumpToEvent.tsx"

// The real MainScreen, jumpToEvent and ThreadView. The views around them are replaced.
vi.mock("./roomlist/RoomList.tsx", () => ({ default: () => null }))
vi.mock("./roomview/RoomPreview.tsx", () => ({ default: () => null }))
vi.mock("./StylePreferences.tsx", () => ({ default: () => null }))
vi.mock("./keybindings.ts", () => ({
	default: class {
		activeRoom = null
		listen = () => () => {}
	},
}))
vi.mock("./modal", async () => {
	const { createContext } = await import("react")
	return {
		ModalContext: createContext(() => {}),
		NestableModalContext: createContext(() => {}),
		ModalWrapper: ({ children }: { children: React.ReactNode }) => children,
		modals: { eventContext: (_roomCtx: unknown, evtID: string) => ({ type: "eventContext", evtID }) },
	}
})
// Like the real one: it registers itself as the active room and holds the right panel
vi.mock("./roomview/RoomView.tsx", async () => {
	const { useEffect, useState } = await import("react")
	const { RoomContext, RoomContextData } = await import("./roomview/roomcontext.ts")
	const { default: RightPanel } = await import("./rightpanel/RightPanel.tsx")
	const RoomView = ({ room, rightPanel }: { room: never, rightPanel: never }) => {
		const [roomCtx] = useState(() => new RoomContextData(room))
		useEffect(() => {
			window.activeRoomContext = roomCtx
			return () => {
				if (window.activeRoomContext === roomCtx) {
					window.activeRoomContext = undefined
				}
			}
		}, [roomCtx])
		return <RoomContext value={roomCtx}>
			{rightPanel ? <RightPanel {...rightPanel as object as { type: "members" }}/> : null}
		</RoomContext>
	}
	return { default: RoomView }
})
vi.mock("./rightpanel/RightPanel.tsx", async () => {
	const { default: ThreadView } = await import("./timeline/ThreadView.tsx")
	return {
		default: (props: { type: string, threadRoot: EventID }) => props.type === "thread"
			? <ThreadView key={props.threadRoot} threadRoot={props.threadRoot}/>
			: null,
	}
})
vi.mock("./composer/MessageComposer.tsx", () => ({ default: () => null }))
vi.mock("./timeline/TimelineEvent.tsx", () => ({
	default: ({ evt }: { evt: MemDBEvent }) => <div data-event-id={evt.event_id}/>,
}))
vi.mock("./timeline/ThreadSummary.tsx", () => ({ default: () => null }))

// vitest.config.ts has no svgr plugin, so "?react" icons would render as invalid tag names
for (const path of Object.keys(import.meta.glob("/src/icons/**/*.svg"))) {
	vi.doMock(`${path}?react`, () => ({ default: () => <svg/> }))
}
const { default: MainScreen } = await import("./MainScreen.tsx")

const ROOM = "!room:example.com"
const OTHER_ROOM = "!other:example.com"
const ROOT: EventID = "$root"
const REPLY: EventID = "$reply"

const reply: RawDBEvent = {
	rowid: 1,
	timeline_rowid: 1,
	room_id: ROOM,
	event_id: REPLY,
	sender: "@alice:example.com",
	type: "m.room.message",
	timestamp: 1700000000000,
	content: { msgtype: "m.text", body: "in thread", "m.relates_to": { rel_type: "m.thread", event_id: ROOT }},
	relation_type: "m.thread",
	relates_to: ROOT,
	unsigned: {},
	unread_type: UnreadType.None,
}

describe("MainScreen jump to a thread reply of the open room", () => {
	let container: HTMLDivElement
	let root: Root
	let room: RoomStateStore
	let otherRoom: RoomStateStore
	let finishLoads: (() => void)[]
	const originalScrollIntoView = window.HTMLElement.prototype.scrollIntoView

	beforeEach(() => {
		(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
		localStorage.clear()
		history.replaceState(null, "", "/")
		window.HTMLElement.prototype.scrollIntoView = vi.fn()
		window.openNestableModal = vi.fn()
		window.closeModal = vi.fn()
		window.closeNestableModal = vi.fn()
		vi.spyOn(console, "log").mockImplementation(() => {})
		vi.spyOn(console, "info").mockImplementation(() => {})
		vi.useFakeTimers()
		finishLoads = []
		const clientStore = {
			rooms: new Map(),
			inviteRooms: new Map(),
			roomListEntries: new Map(),
			currentRoomListFilter: null,
			activeRoomID: null,
			activeRoomIsPreview: false,
			userID: "@me:example.com",
			serverPreferenceCache: {},
			localPreferenceCache: {},
			widgetListeners: new Set(),
			preferences: { window_title: "gomuks" },
			preferenceSub: { subscribe: () => () => {}, getData: () => 0 },
		}
		room = new RoomStateStore({ room_id: ROOM } as never, clientStore as never)
		room.stateLoaded = true
		room.applyEvent(reply)
		// A loaded timeline, so the jump does not wait for one
		room.timeline = [{ timeline_rowid: 1, event_rowid: 1 }]
		clientStore.rooms.set(ROOM, room)
		otherRoom = new RoomStateStore({ room_id: OTHER_ROOM } as never, clientStore as never)
		otherRoom.stateLoaded = true
		clientStore.rooms.set(OTHER_ROOM, otherRoom)
		const client = {
			userID: "@me:example.com",
			store: clientStore,
			syncStatus: new NonNullCachedEventDispatcher({ type: "ok", error_count: 0 }),
			initComplete: { current: true, once: () => () => {} },
			loadRoomStateIfNecessary: vi.fn(),
			requestEvent: vi.fn(),
			rpc: {
				paginateManual: vi.fn(() => new Promise(resolve => {
					finishLoads.push(() => resolve({ events: [{ ...reply }]}))
				})),
			},
		}
		container = document.createElement("div")
		document.body.appendChild(container)
		root = createRoot(container)
		act(() => root.render(<ClientContext value={client as never}><MainScreen/></ClientContext>))
		act(() => window.mainScreenContext.setActiveRoom(ROOM))
	})

	afterEach(() => {
		act(() => root.unmount())
		container.remove()
		window.activeRoomContext = undefined
		window.HTMLElement.prototype.scrollIntoView = originalScrollIntoView
		vi.useRealTimers()
		vi.restoreAllMocks()
	})

	// Runs what was deferred until after the next render
	const settle = () => act(async () => {
		await vi.advanceTimersByTimeAsync(100)
	})
	const load = () => act(async () => {
		finishLoads.splice(0).forEach(finish => finish())
	})
	const replyElement = () => container.querySelector(`.thread-view [data-event-id="${REPLY}"]`)

	async function expectJumpInPanel() {
		await settle()
		expect(window.mainScreenContext.currentRightPanel).toEqual({ type: "thread", threadRoot: ROOT })
		// Kept until the new view has loaded
		expect(room.pendingThreadJump).toEqual({ threadRoot: ROOT, evtID: REPLY })
		await load()
		expect(replyElement()?.classList.contains("jump-highlight")).toBe(true)
		expect(room.pendingThreadJump).toBeNull()
		expect(window.openNestableModal).not.toHaveBeenCalled()
	}

	const permalink = () => act(() =>
		window.mainScreenContext.setActiveRoom(ROOM, { openEventID: REPLY }))

	// Passes without the fix: shows that this setup can show a jump at all
	test("control: a direct jump opens the panel and highlights the reply", async () => {
		act(() => jumpToEvent(window.activeRoomContext!, REPLY))
		await expectJumpInPanel()
	})

	test("opens the thread panel when it was closed", async () => {
		expect(window.mainScreenContext.currentRightPanel).toBeNull()
		permalink()
		await expectJumpInPanel()
	})

	test("does not jump when another room is opened before the jump runs", async () => {
		permalink()
		act(() => window.mainScreenContext.setActiveRoom(OTHER_ROOM))
		await settle()
		expect(window.activeRoomContext!.store).toBe(otherRoom)
		expect(window.mainScreenContext.currentRightPanel).toBeNull()
		expect(container.querySelector(".thread-view")).toBeNull()
		expect(room.pendingThreadJump).toBeNull()
		expect(otherRoom.pendingThreadJump).toBeNull()
		expect(window.openNestableModal).not.toHaveBeenCalled()
	})

	test("ends with the thread panel open when it already showed the thread", async () => {
		act(() => window.mainScreenContext.setRightPanel({ type: "thread", threadRoot: ROOT }))
		await load()
		expect(replyElement()).not.toBeNull()
		permalink()
		await expectJumpInPanel()
	})
})
