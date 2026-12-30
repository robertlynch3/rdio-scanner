/*
 * *****************************************************************************
 * Copyright (C) 2019-2026 Chrystian Huot <chrystian.huot@saubeo.solutions>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>
 * ****************************************************************************
 */

// Replay history ring.

export const HISTORY_SIZE = 5;

export function recordHistory(history, call) {
  if (!call) return history;

  if (history.some((c) => c?.id === call.id)) return history;

  const next = [call, ...history];
  next.length = HISTORY_SIZE;
  return next;
}

// the calls successive REPLAY presses step through: the call on screen,
// then the ones heard before it. a call replayed out of the history steps
// back from its own row, not from the top of the list.
export function replayWalk(history, current) {
  const index = history.findIndex((c) => c && c.id === current?.id);

  return [current, ...history.slice(index + 1)].filter(Boolean);
}

// REPLAY presses walk the history within a 1s timer window: first
// press replays the current call, then 1st, 2nd, ... history item.
export function advanceReplayOffset(offset, historyLength) {
  return Math.min(historyLength, offset + 1);
}
