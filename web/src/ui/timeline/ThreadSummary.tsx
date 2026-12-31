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
import { use, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { getAvatarThumbnailURL } from "@/api/media.ts"
import { applyPerMessageSender, maybeRedactMemberEvent, useRoomMember } from "@/api/statestore"
import type { MemDBEvent } from "@/api/types"
import { formatFullTime, isSameDay, newSafeDate } from "@/util/datetime.ts"
import { MINUTE, formatTimeSince } from "@/util/reltime.ts"
import { getDisplayname, hasSendFailed } from "@/util/validation.ts"
import ClientContext from "../ClientContext.ts"
import MainScreenContext from "../MainScreenContext.ts"
import { useRoomContext } from "../roomview/roomcontext.ts"
import DateSeparator from "./DateSeparator.tsx"
import { ReplyIDBody } from "./ReplyBody.tsx"
import { getPerMessageProfile } from "./content"
import { isAtBottom } from "./scrollanchor.ts"
import type { CollapsedThread } from "./threads.ts"
import { renderTimelineList } from "./timelineutil.tsx"
import "./ThreadSummary.css"

const maxParticipants = 3

function getParticipants(replies: MemDBEvent[]): MemDBEvent[] {
	const participants = new Map<string, MemDBEvent>()
	for (const evt of replies) {
		const id = getPerMessageProfile(evt)?.id ?? evt.sender
		if (!participants.has(id)) {
			participants.set(id, evt)
			if (participants.size === maxParticipants) {
				break
			}
		}
	}
	return [...participants.values()]
}

const ThreadParticipant = ({ evt }: { evt: MemDBEvent }) => {
	const memberEvt = useRoomMember(use(ClientContext), useRoomContext().store, evt.sender)
	const perMessageSender = getPerMessageProfile(evt)
	const memberEvtContent = applyPerMessageSender(maybeRedactMemberEvent(memberEvt), perMessageSender)
	return <img
		className="small avatar"
		loading="lazy"
		src={getAvatarThumbnailURL(perMessageSender?.id ?? evt.sender, memberEvtContent)}
		title={getDisplayname(evt.sender, memberEvtContent)}
		alt=""
	/>
}

const LastReplyTime = ({ evt }: { evt: MemDBEvent }) => {
	const [now, setNow] = useState(Date.now)
	useEffect(() => {
		const interval = setInterval(() => setNow(Date.now()), MINUTE)
		return () => clearInterval(interval)
	}, [])
	const age = now - evt.timestamp
	return <span className="last-reply" title={formatFullTime(newSafeDate(evt.timestamp))}>
		Last reply {age < MINUTE ? "just now" : formatTimeSince(age)}
	</span>
}

export interface ThreadSummaryProps {
	thread: CollapsedThread
	prevEvt: MemDBEvent | null
	isOpen: boolean
}

const ThreadSummary = ({ thread: { root, replies, rootVisible }, prevEvt, isOpen }: ThreadSummaryProps) => {
	const roomCtx = useRoomContext()
	const room = roomCtx.store
	const client = use(ClientContext)!
	const mainScreen = use(MainScreenContext)
	const [isPeeking, setPeeking] = useState(false)
	const peekID = useId()
	const summaryRef = useRef<HTMLDivElement>(null)
	const wasPeeking = useRef(false)
	const isReading = isOpen || isPeeking
	useEffect(() => {
		if (isReading) {
			room.threadRead.markRead(root, replies)
		}
	}, [isReading, room, root, replies])

	useLayoutEffect(() => {
		if (wasPeeking.current === isPeeking) {
			return
		}
		wasPeeking.current = isPeeking
		if (isPeeking) {
			// The replies are added below the row, so they may be outside the view.
			summaryRef.current?.scrollIntoView({ block: "nearest" })
		}
		// There's no scroll event if only the height changes.
		const view = summaryRef.current?.closest(".timeline-view")
		if (view) {
			roomCtx.scrolledToBottom = isAtBottom(view)
		}
	}, [isPeeking, roomCtx])

	const unreadCount = isReading ? 0 : room.threadRead.unreadCount(root, replies, client.userID)
	const failedCount = replies.filter(hasSendFailed).length
	const replyCount = `${replies.length} ${rootVisible ? "" : "recent "}${replies.length === 1 ? "reply" : "replies"}`
	const firstReplyDate = newSafeDate(replies[0].timestamp)
	const needsDateSeparator = !rootVisible
		&& (!prevEvt || !isSameDay(firstReplyDate, newSafeDate(prevEvt.timestamp)))
	return <>
		{needsDateSeparator && <DateSeparator date={firstReplyDate}/>}
		<div className="thread-summary" ref={summaryRef}>
			{!rootVisible && <ReplyIDBody
				roomCtx={roomCtx}
				eventID={root}
				isThread={true}
				threadRoot={root}
				small={false}
			/>}
			<div className="thread-summary-row">
				<button
					className={`open-thread ${isOpen ? "selected" : ""}`}
					onClick={() => mainScreen.setRightPanel({ type: "thread", threadRoot: root })}
				>
					<span className="participants">
						{getParticipants(replies).map(evt => <ThreadParticipant key={evt.rowid} evt={evt}/>)}
					</span>
					<span className="reply-count">{replyCount}</span>
					{unreadCount > 0 && <span className="unread-count">{unreadCount} new</span>}
					{failedCount > 0 && <span className="failed-count">{failedCount} failed</span>}
					<LastReplyTime evt={replies.findLast(evt => !evt.pending) ?? replies[replies.length - 1]}/>
					<span className="view-thread">View thread ›</span>
				</button>
				<button
					className="peek-thread"
					aria-expanded={isPeeking}
					aria-controls={isPeeking ? peekID : undefined}
					onClick={() => setPeeking(!isPeeking)}
				>
					{isPeeking ? "Collapse" : "Peek inline"}
				</button>
			</div>
			{isPeeking && <div className="thread-peek" id={peekID}>
				{renderTimelineList("thread", replies, room.preferences, {
					focusedEventRowID: roomCtx.focusedEventRowID,
				})}
			</div>}
		</div>
	</>
}

export default ThreadSummary
