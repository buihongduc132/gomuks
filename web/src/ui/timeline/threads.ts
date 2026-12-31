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
import type { EventID, MemDBEvent } from "@/api/types"
import { getEventThreadRoot } from "@/util/validation.ts"

export interface CollapsedThread {
	root: EventID
	replies: MemDBEvent[]
	// False if the root message isn't drawn in the same list, which means there may be older replies too.
	rootVisible: boolean
}

export function collectThreads(
	entries: (MemDBEvent | null)[], isHidden: (evt: MemDBEvent) => boolean,
): Map<EventID, CollapsedThread> {
	const threads = new Map<EventID, CollapsedThread>()
	const visibleRoots = new Set<EventID>()
	for (const evt of entries) {
		if (!evt || isHidden(evt)) {
			continue
		}
		const root = getEventThreadRoot(evt)
		if (!root) {
			visibleRoots.add(evt.event_id)
		} else if (!evt.redacted_by) {
			const thread = threads.get(root)
			if (thread) {
				thread.replies.push(evt)
			} else {
				threads.set(root, { root, replies: [evt], rootVisible: false })
			}
		}
	}
	for (const thread of threads.values()) {
		thread.rootVisible = visibleRoots.has(thread.root)
	}
	return threads
}
