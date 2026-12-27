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

// rdio-search-panel: call search table and paginator (server pages of
// 200, client pages of 10), PLAY/DOWNLOAD toggle, and the cascading
// filter form.

import { getAppContext } from '../../application/context.js';
import { computeFilterOptions, resolveCallSearchCriteria } from '../../domain/search-filters.js';
import { clientSlice, needsRefetch, serverOffset } from '../../../../common/frontend/domain/search-pagination.js';
import { formatDuration, formatMonthDay, formatTime, talkgroupText, toLocalInputValue } from '../../../../common/frontend/presentation/display-format.js';
import { announce, escapeHtml } from '../../../../common/frontend/presentation/ui/primitives.js';

const SERVER_PAGE = 200;
const CLIENT_PAGE = 10;

// the controls the operator narrows the call list with; a search in flight makes the whole set
// of them unavailable at once.
const FILTER_CONTROLS = ['sort', 'date', 'system', 'talkgroup', 'group', 'tag'];

class RdioSearchPanel extends HTMLElement {
  connectedCallback() {
    const { store } = getAppContext();

    this.innerHTML = `
      <div class="rdio-list">
        <table>
          <thead><tr><th></th><th>Date</th><th>Time</th><th>Dur</th><th>System</th><th>Talkgroup</th><th>Name</th></tr></thead>
          <tbody></tbody>
        </table>
        <div class="progress-bar"></div>
        <div class="paginator">
          <rdio-toggle aria-label="Download mode" icon="save_alt"></rdio-toggle>
          <rdio-paginator page-size="${CLIENT_PAGE}" length="0" material></rdio-paginator>
        </div>
      </div>
      <div class="rdio-filters">
        <form autocomplete="off">
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label>Sort order</label><select name="sort" data-landing><option value="1">Ascending</option><option value="-1" selected>Descending</option></select></div></div></rdio-form-field>
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label>Date</label><input name="date" type="datetime-local" /></div></div></rdio-form-field>
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label>System</label><select name="system"><option value="">All Systems</option></select></div></div></rdio-form-field>
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label id="search-talkgroup-label">Talkgroup</label><button type="button" name="talkgroup" id="search-talkgroup" aria-labelledby="search-talkgroup-label search-talkgroup" aria-expanded="false" aria-controls="search-talkgroup-list">All Talkgroups</button></div></div><div class="talkgroup-backdrop" hidden></div><div class="talkgroup-list" id="search-talkgroup-list" role="group" aria-labelledby="search-talkgroup-label" hidden></div></rdio-form-field>
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label>Group</label><select name="group"><option value="">All Groups</option></select></div></div></rdio-form-field>
          <rdio-form-field><div class="rdio-field-box"><div class="rdio-field-flex"><label>Tag</label><select name="tag"><option value="">All Tags</option></select></div></div></rdio-form-field>
          <div class="reset"><button type="button" class="rdio-button-mini">Reset</button></div>
        </form>
      </div>
    `;

    this.form = this.querySelector('form');
    this.table = this.querySelector('table');
    this.tbody = this.querySelector('tbody');
    this.paginator = this.querySelector('rdio-paginator');
    this.downloadMode = this.querySelector('rdio-toggle');
    this.progressBar = this.querySelector('.progress-bar');
    this.resetButton = this.form.querySelector('.reset button');
    this.talkgroupButton = this.form.querySelector('#search-talkgroup');
    this.talkgroupList = this.form.querySelector('.talkgroup-list');
    this.talkgroupBackdrop = this.form.querySelector('.talkgroup-backdrop');

    // the labels of the talkgroups the operator ticked; none of them
    // ticked means all of them.
    this.talkgroups = [];

    this.form.addEventListener('change', (ev) => {
      if (ev.target.name === 'sort' || ev.target.name === 'date' || ['system', 'group', 'tag'].includes(ev.target.name)) {
        this.formChangeHandler();
      }
    });

    this.form.querySelector('.reset').addEventListener('click', () => this.resetForm());

    this.talkgroupButton.addEventListener('click', () => this.toggleTalkgroupList());
    this.talkgroupList.addEventListener('change', (ev) => this.tickTalkgroup(ev.target));

    // the backdrop takes the press that dismisses the list, the way a
    // native select does, so it never lands on the control beneath it.
    this.talkgroupBackdrop.addEventListener('click', () => this.closeTalkgroupList());

    const talkgroupField = this.talkgroupButton.closest('rdio-form-field');

    talkgroupField.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || this.talkgroupList.hidden) return;

      this.talkgroupButton.focus();
      this.closeTalkgroupList();
    });

    talkgroupField.addEventListener('focusout', (ev) => {
      if (ev.relatedTarget && !talkgroupField.contains(ev.relatedTarget)) this.closeTalkgroupList();
    });

    this.paginator.addEventListener('page', () => {
      this.refreshResults();

      // the page the list moved to is the operator's own move; saying it
      // after the refresh keeps it the newest word the page says.
      announce(`Page ${this.paginator.pageIndex + 1}`);
    });

    this.downloadMode.addEventListener('change', () => this.renderResults());

    this.querySelector('tbody').addEventListener('click', (ev) => this.rowClick(ev));

    // the counter rides every call-list answer, so the results render,
    // the progress bar ends, and the form comes back even when the
    // answer equals the list already on screen. The hold is the same news:
    // a paused feed renders its play controls out of reach.
    this.unsubscribe = store.subscribe(['playbackList', 'playbackListSeq', 'call', 'livefeedMode', 'config', 'pause'], () => {
      const seq = getAppContext().store.getState().playbackListSeq ?? 0;

      // when the counter moves, the search that left is over and the
      // form is the operator's again; a store change that is not an
      // answer, a call starting or a mode changing, leaves the search in
      // flight.
      if (seq !== this.lastAnsweredSeq) {
        this.lastAnsweredSeq = seq;
        this.resultsPending = false;
      }

      this.refreshFilters();
      this.refreshResults();
      this.renderProgress();
    });

    this.refreshFilters();
  }

  disconnectedCallback() {
    this.unsubscribe?.();
  }

  open() {
    this.searchCalls();
  }

  selection() {
    const value = (name) => {
      const v = this.form.elements[name]?.value;
      return v === '' || v === null ? undefined : v;
    };

    return {
      sort: Number(this.form.elements.sort.value),
      date: value('date'),
      system: value('system'),
      talkgroups: this.talkgroups,
      group: value('group'),
      tag: value('tag'),
    };
  }

  refreshFilters() {
    const { config } = getAppContext().store.getState();

    if (!config) return;

    const selection = this.selection();
    const options = computeFilterOptions(config, selection);

    // A filter names a talkgroup by a label and asks for the reference that label stands
    // for, so an option keeps its label as its value and only its visible text follows the
    // rule the call list follows: the label an operator wrote, else the form the type the
    // configuration carries for it numbers that reference in.
    const selectedSystem = config.systems.find((system) => system.label === selection.system);

    const talkgroupOptionText = (label) => {
      const talkgroup = selectedSystem?.talkgroups.find((tg) => tg.label === label);

      return talkgroup ? talkgroupText(talkgroup, talkgroup.id, selectedSystem) : label;
    };

    const fill = (name, allLabel, labels, optionText = (label) => label) => {
      const select = this.form.elements[name];
      const current = select.value;

      select.innerHTML = `<option value="">${allLabel}</option>`;

      for (const label of labels) {
        const option = document.createElement('option');
        option.value = label;
        option.textContent = optionText(label);
        select.append(option);
      }

      select.value = labels.includes(current) ? current : '';
    };

    fill('system', 'All Systems', options.systems);
    this.fillTalkgroups(options.talkgroups, talkgroupOptionText);
    fill('group', 'All Groups', options.groups);
    fill('tag', 'All Tags', options.tags);
  }

  fillTalkgroups(labels, optionText) {
    // a label two talkgroups share is one filter that stands for both.
    const options = [...new Set(labels)].map((label) => ({ label, text: optionText(label) }));

    this.talkgroups = this.talkgroups.filter((label) => labels.includes(label));

    // this runs on every call that arrives, and rebuilding an open list
    // would take the operator's scroll position and keyboard focus.
    const offered = JSON.stringify(options);

    if (offered !== this.offeredTalkgroups) {
      this.offeredTalkgroups = offered;

      this.talkgroupList.replaceChildren(...[{ label: '', text: 'All Talkgroups' }, ...options].map(({ label, text }) => {
        const row = document.createElement('label');
        const checkbox = document.createElement('input');
        const name = document.createElement('span');

        checkbox.type = 'checkbox';
        checkbox.value = label;
        name.textContent = text;
        row.append(checkbox, name);

        return row;
      }));
    }

    this.renderTalkgroups();
  }

  renderTalkgroups() {
    const picked = [];

    for (const row of this.talkgroupList.children) {
      const [checkbox, name] = row.children;

      checkbox.checked = checkbox.value ? this.talkgroups.includes(checkbox.value) : !this.talkgroups.length;

      if (checkbox.value && checkbox.checked) picked.push(name.textContent);
    }

    if (picked.length > 1) this.talkgroupButton.textContent = `${picked.length} talkgroups`;
    else this.talkgroupButton.textContent = picked[0] ?? 'All Talkgroups';
  }

  tickTalkgroup({ value, checked }) {
    // the first row stands for no filter: ticking it clears the others,
    // and it stays ticked until one of them is.
    if (!value) this.talkgroups = [];
    else if (checked) this.talkgroups = [...this.talkgroups, value];
    else this.talkgroups = this.talkgroups.filter((label) => label !== value);

    this.renderTalkgroups();
  }

  toggleTalkgroupList() {
    if (!this.talkgroupList.hidden) {
      this.closeTalkgroupList();

      return;
    }

    if (this.resultsPending) return;

    this.talkgroupsBefore = this.talkgroups;

    // the list opens to the side of the field that has the more room.
    const { top, bottom } = this.talkgroupButton.getBoundingClientRect();

    this.talkgroupList.classList.toggle('above', top > window.innerHeight - bottom);

    this.showTalkgroupList(true);
  }

  // the search waits for the list to close: each search holds the form
  // until it is answered, and picking five talkgroups is one search.
  closeTalkgroupList() {
    if (this.talkgroupList.hidden) return;

    this.showTalkgroupList(false);

    const before = this.talkgroupsBefore;

    if (before.length !== this.talkgroups.length || before.some((label) => !this.talkgroups.includes(label))) {
      this.formChangeHandler();
    }
  }

  showTalkgroupList(open) {
    this.talkgroupList.hidden = !open;
    this.talkgroupBackdrop.hidden = !open;
    this.talkgroupButton.setAttribute('aria-expanded', String(open));
  }

  formChangeHandler() {
    const { useCases } = getAppContext();

    // the form is the operator's while no search is in flight; a
    // change that started a search must not start a second one.
    if (this.resultsPending) return;

    if (useCases.livefeedMode === 'playback') useCases.stopPlaybackMode();

    this.paginator.firstPage();
    this.refreshFilters();
    this.searchCalls();
  }

  resetForm() {
    if (this.resultsPending) return;

    this.form.reset();
    this.talkgroups = [];
    this.showTalkgroupList(false);
    this.paginator.firstPage();
    this.formChangeHandler();
  }

  searchCalls() {
    const { store, useCases } = getAppContext();

    if (useCases.livefeedMode === 'playback') return;

    const selection = this.selection();

    const options = {
      limit: SERVER_PAGE,
      offset: serverOffset(this.paginator.pageIndex, CLIENT_PAGE, SERVER_PAGE),
      sort: selection.sort,
    };

    if (selection.date) options.date = new Date(Date.parse(selection.date)).toISOString();

    // the history narrows by reference: a filter sent as the read label
    // reads as no filter, and the answer comes back unfiltered.
    const criteria = resolveCallSearchCriteria(store.getState().config, selection);

    if (criteria.group) options.group = criteria.group;
    if (criteria.system) options.system = criteria.system;
    if (criteria.tag) options.tag = criteria.tag;
    if (criteria.talkgroup) options.talkgroup = criteria.talkgroup;

    this.resultsPending = true;
    this.renderProgress();

    // a form that goes quiet for no stated reason cannot be trusted:
    // the search says it left, the count says where it landed.
    announce('Searching calls');

    useCases.searchCalls(options);
  }

  refreshResults() {
    const { useCases } = getAppContext();

    const from = this.paginator.pageIndex * CLIENT_PAGE;
    const list = useCases.playbackList;

    // a page move while a search is in flight asks the server for nothing:
    // the running request will answer with the window the list is drawn
    // from, and the move itself stands.
    if (this.resultsPending) {
      this.renderResults();

      return;
    }

    if (list && needsRefetch(from, list.options?.offset ?? 0, SERVER_PAGE)) {
      this.searchCalls();
    } else {
      this.renderResults();
    }
  }

  renderResults() {
    const { store, useCases } = getAppContext();
    const state = store.getState();
    const list = state.playbackList;

    // the date field is bounded to the window the search is answering with:
    // the two ends the server names are the ends of the whole match, not of
    // the page shown.
    const answered = list && list.count > 0 ? [list.dateStart, list.dateStop] : [];

    this.form.elements.date.min = toLocalInputValue(answered[0]);
    this.form.elements.date.max = toLocalInputValue(answered[1]);

    // the answer counter rides every answer, so the page says the
    // count once per answer, not once per paint, and says nothing
    // before the first answer arrives.
    const seq = state.playbackListSeq ?? 0;

    if (seq !== this.lastAnnouncedSeq) {
      this.lastAnnouncedSeq = seq;

      if (list) announce(`${list.count} calls`);
    }

    if (!list) {
      this.tbody.innerHTML = '';
      return;
    }

    this.paginator.setLength(list.count);

    const from = this.paginator.pageIndex * CLIENT_PAGE;
    const to = from + CLIENT_PAGE - 1;

    const rows = clientSlice(list.results ?? [], from, to, SERVER_PAGE, CLIENT_PAGE);
    const downloadMode = this.downloadMode.checked;

    this.tbody.innerHTML = rows.map((row) => {
      if (!row) return '<tr><td colspan="7"></td></tr>';

      let control = '';

      if (downloadMode) {
        control = `<button type="button" class="row-action" data-download="${row.id}" aria-label="Download"><i class="material-icons">save_alt</i></button>`;
      } else if (row.id === useCases.playbackPending) {
        control = '<button type="button" class="row-action" disabled aria-label="Loading"><i class="material-icons spin">cached</i></button>';
      } else if (state.call && row.id === state.call.id) {
        control = `<button type="button" class="row-action" data-stop="${row.id}" aria-label="Stop"><i class="material-icons">stop</i></button>`;
      } else if (state.pause) {
        // a held feed starts nothing: the control keeps its name and its place, out of reach.
        control = '<button type="button" class="row-action" disabled aria-label="Play"><i class="material-icons">play_arrow</i></button>';
      } else {
        control = `<button type="button" class="row-action" data-play="${row.id}" aria-label="Play"><i class="material-icons">play_arrow</i></button>`;
      }

      const date = new Date(row.dateTime);

      return `<tr><td>${control}</td><td><span>${formatMonthDay(date)}</span></td><td><span>${formatTime(date)}</span></td><td><span>${formatDuration(row.audioLength)}</span></td><td><span>${escapeHtml(row.systemData?.label ?? row.system)}</span></td><td><span>${escapeHtml(talkgroupText(row.talkgroupData, row.talkgroup, row.systemData))}</span></td><td><span>${escapeHtml(row.talkgroupData?.name ?? '')}</span></td></tr>`;
    }).join('');
  }

  // one place paints the search's state: the in-flight bar and whether
  // the form is the operator's to use.
  renderProgress() {
    const pending = !!this.resultsPending;

    this.progressBar.classList.toggle('pending', pending);
    this.progressBar.setAttribute('aria-busy', String(pending));

    for (const control of this.filterControls()) {
      control.setAttribute('aria-disabled', String(pending));
      control.classList.toggle('locked', pending);
    }

    // Reset is part of the form the search is holding: a control that answers nothing has to say so.
    this.resetButton.setAttribute('aria-disabled', String(pending));
  }

  filterControls() {
    return FILTER_CONTROLS.map((name) => this.form.elements[name]);
  }

  rowClick(ev) {
    const { useCases } = getAppContext();

    const button = ev.target.closest('button[data-play],button[data-download],button[data-stop]');

    if (!button) return;

    if (button.dataset.play) useCases.loadAndPlay(Number(button.dataset.play));
    else if (button.dataset.download) useCases.download(Number(button.dataset.download));
    else if (button.dataset.stop) useCases.stopPlayingCall();
  }
}

customElements.define('rdio-search-panel', RdioSearchPanel);
