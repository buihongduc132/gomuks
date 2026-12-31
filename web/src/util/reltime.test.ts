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
import { describe, expect, test } from "vitest"
import { MINUTE, formatTimeSince } from "./reltime"

const SECOND = 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe("MINUTE", () => {
	test("is one minute in milliseconds", () => {
		expect(MINUTE).toBe(60_000)
	})
})

describe("formatTimeSince", () => {
	test.each([
		[30 * SECOND, "30 seconds ago"],
		[MINUTE, "1 minute ago"],
		[5 * MINUTE, "5 minutes ago"],
		[3 * HOUR, "3 hours ago"],
		[2 * DAY, "2 days ago"],
		[14 * DAY, "2 weeks ago"],
		[60 * DAY, "2 months ago"],
		[730 * DAY, "2 years ago"],
	])("formats an age of %i ms as %s", (age, expected) => {
		expect(formatTimeSince(age)).toBe(expected)
	})
})
