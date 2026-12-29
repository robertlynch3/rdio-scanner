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

// Cascading search filter recomputation: selection is
// { system?, talkgroups?, group?, tag? } in filter labels, talkgroups being a
// list of them.

export function computeFilterOptions(config, selection) {
  const selectedSystem = config.systems.find((system) => system.label === selection.system);
  const selectedTalkgroups = selectedSystem?.talkgroups.filter((talkgroup) => selection.talkgroups?.includes(talkgroup.label)) ?? [];
  const selectedGroup = selection.group;
  const selectedTag = selection.tag;

  const systems = config.systems
    .filter((system) => {
      const group = selectedGroup === undefined ||
        system.talkgroups.some((talkgroup) => talkgroup.groups.includes(selectedGroup));
      const tag = selectedTag === undefined ||
        system.talkgroups.some((talkgroup) => talkgroup.tag === selectedTag);
      return group && tag;
    })
    .map((system) => system.label);

  const talkgroups = selectedSystem === undefined
    ? []
    : selectedSystem.talkgroups
        .filter((talkgroup) => {
          const group = selectedGroup === undefined ||
            talkgroup.groups.includes(selectedGroup);
          const tag = selectedTag === undefined ||
            talkgroup.tag === selectedTag;
          return group && tag;
        })
        .map((talkgroup) => talkgroup.label);

  const groups = Object.keys(config.groups)
    .filter((group) => {
      const system = selectedSystem === undefined ||
        selectedSystem.talkgroups.some((talkgroup) => talkgroup.groups.includes(group));
      const talkgroup = !selectedTalkgroups.length ||
        selectedTalkgroups.some((selected) => selected.groups.includes(group));
      const tag = selectedTag === undefined ||
        selectedTalkgroups.some((selected) => selected.tag === selectedTag) ||
        config.systems
          .flatMap((system) => system.talkgroups)
          .some((talkgroup) => talkgroup.groups.includes(group) && talkgroup.tag === selectedTag);
      return system && talkgroup && tag;
    })
    .sort((a, b) => a.localeCompare(b));

  const tags = Object.keys(config.tags)
    .filter((tag) => {
      const system = selectedSystem === undefined ||
        selectedSystem.talkgroups.some((talkgroup) => talkgroup.tag === tag);
      const talkgroup = !selectedTalkgroups.length ||
        selectedTalkgroups.some((selected) => selected.tag === tag);
      const group = selectedGroup === undefined ||
        selectedTalkgroups.some((selected) => selected.groups.includes(selectedGroup)) ||
        config.systems
          .flatMap((system) => system.talkgroups)
          .some((talkgroup) => talkgroup.tag === tag && talkgroup.groups.includes(selectedGroup));
      return system && talkgroup && group;
    })
    .sort((a, b) => a.localeCompare(b));

  return { systems, talkgroups, groups, tags };
}

// search criteria: systems and talkgroups travel as references,
// groups and tags as labels the server expands.
export function resolveCallSearchCriteria(config, selection) {
  const criteria = {};

  const selectedSystem = config?.systems?.find((system) => system.label === selection.system);

  // a reference of zero is the server's unfiltered marker, so a system
  // the configuration never numbered cannot narrow the history.
  if (selectedSystem?.id) criteria.system = selectedSystem.id;

  const talkgroupIds = (selectedSystem?.talkgroups ?? [])
    .filter((talkgroup) => talkgroup.id && selection.talkgroups?.includes(talkgroup.label))
    .map((talkgroup) => talkgroup.id);

  // one talkgroup travels as its reference, several as the list of them.
  if (selectedSystem?.id && talkgroupIds.length) {
    criteria.talkgroup = talkgroupIds.length === 1 ? talkgroupIds[0] : talkgroupIds;
  }

  if (selection.group) criteria.group = selection.group;
  if (selection.tag) criteria.tag = selection.tag;

  return criteria;
}
