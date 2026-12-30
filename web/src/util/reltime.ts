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
const deltaFormatter = new Intl.RelativeTimeFormat("en-GB")

export const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const YEAR = 365 * DAY

function pickUnit(x: number): Intl.RelativeTimeFormatUnit {
	x = Math.abs(x)
	if (x < MINUTE) {
		return "second"
	} else if (x < HOUR) {
		return "minute"
	} else if (x < DAY) {
		return "hour"
	} else if (x < WEEK) {
		return "day"
	} else if (x < MONTH) {
		return "week"
	} else if (x < YEAR) {
		return "month"
	}
	return "year"
}

function roundToUnit(x: number, unit: Intl.RelativeTimeFormatUnit) {
	switch (unit) {
	case "second":
		return Math.round(x / 1000)
	case "minute":
		return Math.round(x / MINUTE)
	case "hour":
		return Math.round(x / HOUR)
	case "day":
		return Math.round(x / DAY)
	case "week":
		return Math.round(x / WEEK)
	case "month":
		return Math.round(x / MONTH)
	case "year":
		return Math.round(x / YEAR)
	default:
		throw new Error(`Unknown unit: ${unit}`)
	}
}

export function formatTimeSince(msSince: number): string {
	const unit = pickUnit(msSince)
	return deltaFormatter.format(-roundToUnit(msSince, unit), unit)
}
