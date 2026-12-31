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
import equal from "fast-deep-equal"
import { JSX } from "react"
import { EventID, MemDBEvent, MemberEventContent } from "@/api/types"
import { Preferences } from "@/api/types/preferences"
import { getActivityTarget, getEventThreadRoot, hasSendFailed } from "@/util/validation.ts"
import ThreadSummary from "./ThreadSummary.tsx"
import TimelineEvent, { TimelineEventViewType } from "./TimelineEvent.tsx"
import { HiddenEvent, getBodyType } from "./content"
import { CollapsedThread, collectThreads } from "./threads.ts"

interface renderTimelineListParams {
	focusedEventRowID?: number | null
	prevEventOverride?: MemDBEvent
	openThread?: EventID
}

function isHiddenEvent(entry: MemDBEvent): boolean {
	switch (entry.type) {
	case "m.room.server_acl":
		// TODO treat the "all servers are banned" ACL as visible?
		return true
	case "m.room.member": {
		const prevContent = entry.unsigned.prev_content as MemberEventContent
		return prevContent
			&& prevContent.membership === entry.content.membership
			&& prevContent.displayname === entry.content.displayname
			&& prevContent.avatar_url === entry.content.avatar_url
	}
	}
	return getBodyType(entry, Boolean(entry.redacted_by && !entry.viewing_redacted)) === HiddenEvent
}

const unredactableEventTypes = new Set([
	"m.room.power_levels",
	"m.room.create",
	"m.room.member",
])

function shouldHide(entry: MemDBEvent, prefs: Preferences): boolean {
	if (entry.type === "m.room.member") {
		if (!prefs.show_membership_events) {
			return true
		} else if (!prefs.show_profile_changes
			&& (entry.unsigned.prev_content as MemberEventContent)?.membership === entry.content.membership) {
			return true
		}
	}
	if (entry.redacted_by && !prefs.show_redacted_events && !unredactableEventTypes.has(entry.type)) {
		return true
	}
	if ((!prefs.show_hidden_events || entry.sender === "@github:maunium.net") && isHiddenEvent(entry)) {
		return true
	}
	return false
}

// Threads are collapsed in the main timeline, which includes edits, reactions and redactions in them.
// An event that isn't in the list is most likely in a thread too, so its edits and such aren't drawn either.
// The exception is activity that failed to send: its row is the only place that shows the error.
function findHiddenEvents(
	viewType: TimelineEventViewType, timeline: (MemDBEvent | null)[], prefs: Preferences,
): Set<MemDBEvent> {
	const hidden = new Set<MemDBEvent>()
	const drawn = new Set<EventID>()
	for (const evt of timeline) {
		if (!evt) {
			continue
		} else if (shouldHide(evt, prefs)) {
			hidden.add(evt)
		} else if (viewType === "timeline" && !getEventThreadRoot(evt)) {
			const target = getActivityTarget(evt)
			if (target && !drawn.has(target) && isHiddenEvent(evt) && !hasSendFailed(evt)) {
				hidden.add(evt)
			} else {
				drawn.add(evt.event_id)
			}
		}
	}
	return hidden
}

// Events that aren't drawn show their read receipts on the previous drawn event.
// The array identity only changes when the content does to avoid unnecessary re-renders.
function flattenReceipts(timeline: (MemDBEvent | null)[], isDrawn: (evt: MemDBEvent) => boolean) {
	let target: MemDBEvent | null = null
	let flattened: EventID[] = []
	const flush = () => {
		if (target && !equal(target.receipt_flattening ?? [], flattened)) {
			target.receipt_flattening = flattened
		}
	}
	for (const evt of timeline) {
		if (evt && isDrawn(evt)) {
			flush()
			target = evt
			flattened = []
		} else if (evt) {
			flattened.push(evt.event_id)
		}
	}
	flush()
}

export function renderTimelineList(
	viewType: TimelineEventViewType,
	timeline: (MemDBEvent | null)[],
	prefs: Preferences,
	{ focusedEventRowID, prevEventOverride, openThread }: renderTimelineListParams = {},
): (JSX.Element | null)[] {
	let prevEvt: MemDBEvent | null = prevEventOverride ?? null
	const flattenedPrefs = {
		small_replies: prefs.small_replies,
		small_threads: viewType !== "thread" && prefs.small_threads,
		display_read_receipts: prefs.display_read_receipts,
		show_membership_events: prefs.show_membership_events,
		show_profile_changes: prefs.show_profile_changes,
		show_redacted_events: prefs.show_redacted_events,
		show_hidden_events: prefs.show_hidden_events,
	}
	const hidden = findHiddenEvents(viewType, timeline, flattenedPrefs)
	const threads = viewType === "timeline" ? collectThreads(timeline, evt => hidden.has(evt)) : null
	if (viewType === "timeline" && flattenedPrefs.display_read_receipts) {
		flattenReceipts(timeline, evt => !hidden.has(evt) && !getEventThreadRoot(evt))
	}
	let isAfterThread = false
	const renderThread = (thread: CollapsedThread) => <ThreadSummary
		key={`thread-${thread.root}`}
		thread={thread}
		prevEvt={prevEvt}
		isOpen={thread.root === openThread}
	/>
	return timeline.flatMap(entry => {
		if (!entry || hidden.has(entry)) {
			return null
		}
		const threadRoot = threads ? getEventThreadRoot(entry) : undefined
		if (threadRoot) {
			const thread = threads?.get(threadRoot)
			if (!thread || thread.rootVisible || thread.replies[0] !== entry) {
				return null
			}
			const row = renderThread(thread)
			prevEvt = entry
			isAfterThread = true
			return row
		}
		const thisEvt = <TimelineEvent
			key={entry.rowid}
			evt={entry}
			prevEvt={prevEvt}
			smallReplies={flattenedPrefs.small_replies}
			smallThreads={flattenedPrefs.small_threads}
			isFocused={focusedEventRowID === entry.rowid}
			viewType={viewType}
			receiptFlattening={entry.receipt_flattening}
			isAfterThread={isAfterThread}
		/>
		prevEvt = entry
		const thread = threads?.get(entry.event_id)
		isAfterThread = !!thread
		return thread ? [thisEvt, renderThread(thread)] : thisEvt
	})
}
