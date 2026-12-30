const STAGES = [
  { key: 'untagged', label: 'Untagged', note: 'No stage tag yet' },
  { key: 'baru', label: 'Baru', note: 'New leads' },
  { key: 'konsultasi', label: 'Konsultasi', note: 'In consultation' },
  { key: 'closing', label: 'Closing', note: 'Closed deals' },
];
const LEAD_TYPES = ['B2B', 'B2C'];
const LEAD_TEMPS = ['Hot', 'Warm', 'Cold'];
const BRANCHES = ['Pare', 'Medan', 'Jogja', 'Online'];
const OTHER_TAGS = ['Program Lain', 'Anomali'];
const CLASSIFIED_TAGS = new Set([...STAGES.map((s) => s.key), ...LEAD_TYPES, ...LEAD_TEMPS, ...BRANCHES, ...OTHER_TAGS].map((t) => t.toLowerCase()));

function jakartaMonth() {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

function emptyFilters() {
  return { q: '', agent: '', stage: '', category: '', lead_type: '', leads: '', branch: '', other_tag: '', channel: '', from: '', to: '' };
}

const pageFilters = {
  overview: emptyFilters(),
  pipeline: emptyFilters(),
  leads: emptyFilters(),
};

const state = {
  view: 'overview',
  pageKey: 'overview',
  pageFilters,
  filters: pageFilters.overview,
  agentOptions: [],
  data: null,
  loading: false,
  error: null,
  requestId: 0,
  live: { state: 'connecting', text: 'Connecting' },
  detailRoom: null,
  detailData: null,
  dragRoom: null,
  suppressClick: false,
  mobileStage: 'untagged',
  overview: { data: null, loading: false, error: null, requestId: 0 },
  db: { page: 1, limit: 50, items: [], total: 0, pages: 1, loading: false, error: null, requestId: 0 },
  leads: { page: 1, limit: 50, items: [], total: 0, pages: 1, loading: false, error: null, requestId: 0 },
  cal: { month: jakartaMonth(), data: null, loading: false, error: null, requestId: 0 },
};

const els = {
  sideStages: document.getElementById('sideStages'),
  liveCard: document.getElementById('liveCard'),
  liveText: document.getElementById('liveText'),
  liveSub: document.getElementById('liveSub'),
  closingShare: document.getElementById('closingShare'),
  closingCount: document.getElementById('closingCount'),
  taggedCount: document.getElementById('taggedCount'),
  stageBar: document.getElementById('stageBar'),
  q: document.getElementById('q'),
  agent: document.getElementById('agent'),
  stage: document.getElementById('stage'),
  category: document.getElementById('category'),
  leadType: document.getElementById('leadType'),
  leads: document.getElementById('leads'),
  branch: document.getElementById('branch'),
  otherTag: document.getElementById('otherTag'),
  channel: document.getElementById('channel'),
  dateFrom: document.getElementById('dateFrom'),
  dateTo: document.getElementById('dateTo'),
  clearFilterBtns: [...document.querySelectorAll('[data-clear-filters]')],
  filterToggle: document.getElementById('filterToggle'),
  filterPanel: document.getElementById('filterPanel'),
  filterChips: document.getElementById('filterChips'),
  filterToolbar: document.getElementById('filterToolbar'),
  filterCount: document.getElementById('filterCount'),
  filterPanelTitle: document.getElementById('filterPanelTitle'),
  filterClose: document.getElementById('filterClose'),
  filterDone: document.getElementById('filterDone'),
  pageTitle: document.getElementById('pageTitle'),
  pageSub: document.getElementById('pageSub'),
  pipelineViews: document.getElementById('pipelineViews'),
  sidebar: document.getElementById('sidebar'),
  menuToggle: document.getElementById('menuToggle'),
  sidebarClose: document.getElementById('sidebarClose'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  kpiRow: document.getElementById('kpiRow'),
  viewCount: document.getElementById('viewCount'),
  syncPill: document.getElementById('syncPill'),
  syncPillText: document.getElementById('syncPillText'),
  viewMeta: document.getElementById('viewMeta'),
  viewRoot: document.getElementById('viewRoot'),
  sideLinks: [...document.querySelectorAll('[data-view-link]')],
  viewSwitchBtns: [...document.querySelectorAll('[data-view-target]')],
  detailDialog: document.getElementById('detailDialog'),
  detailMeta: document.getElementById('detailMeta'),
  detailBody: document.getElementById('detailBody'),
  closeDialog: document.getElementById('closeDialog'),
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function formatDateTime(iso) {
  if (!iso) return 'No activity';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No activity';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta',
  }).format(d);
}

function formatDuration(sec) {
  if (sec === null || sec === undefined || Number.isNaN(Number(sec))) return 'No data';
  const s = Math.max(0, Math.round(Number(sec)));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

function kpiDots(seed) {
  let html = '';
  for (let col = 0; col < 7; col++) {
    const height = 1 + ((seed * 5 + col * 3 + ((seed * col) % 4)) % 4);
    for (let row = 0; row < 4; row++) {
      const on = row >= 4 - height;
      const delay = on ? ` style="animation-delay:${col * 110 + row * 45}ms"` : '';
      html += `<span class="kpi-dot${on ? '' : ' is-off'}"${delay}></span>`;
    }
  }
  return html;
}

const KPI_ARROW_ICON = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 14 14 6M8 6h6v6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function kpiCard(k) {
  return `<article class="kpi-card" data-tone="${k.tone}">
    <div class="kpi-head">
      <p class="kpi-label">${escapeHtml(k.label)}</p>
      <span class="kpi-arrow" aria-hidden="true">${KPI_ARROW_ICON}</span>
    </div>
    <p class="kpi-value">${escapeHtml(k.value)}</p>
    <div class="kpi-foot">
      <p class="kpi-sub">${escapeHtml(k.sub)}</p>
      <span class="kpi-dots" aria-hidden="true">${kpiDots(k.seed)}</span>
    </div>
  </article>`;
}

function formatShortDateTime(iso) {
  if (!iso) return 'No activity';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No activity';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta',
  }).format(d);
}

function timeAgo(iso) {
  if (!iso) return 'No activity';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'No activity';
  const diff = Math.max(0, Date.now() - d.getTime());
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(d);
}

function stageLabel(stage) {
  return (STAGES.find((s) => s.key === stage) || { label: stage }).label;
}

function channelLabel(c) {
  if (c.channel_name) return c.channel_name;
  if (c.source === 'wa') return 'WhatsApp';
  return c.source || 'Unknown channel';
}

function senderLabel(c) {
  if (c.last_message_sender_type === 'agent' && /@qismo\.com$/i.test(c.last_message_sender || '')) return 'Agent';
  return c.last_message_sender || '';
}

function messagePreview(c) {
  if (c.last_message) return c.last_message;
  if (c.notes) return 'Qiscus note: ' + c.notes;
  if (c.dashboard_notes) return 'Dashboard note: ' + c.dashboard_notes;
  return 'No message preview';
}

function tagChips(c) {
  const tags = Array.isArray(c.tags) ? c.tags : [];
  const dash = new Set((Array.isArray(c.dashboard_tags) ? c.dashboard_tags : []).map((t) => t.toLowerCase()));
  return tags.map((t) => `<span class="chip chip-tag${dash.has(t.toLowerCase()) ? ' chip-tag-native' : ''}">${escapeHtml(t)}</span>`).join('');
}

function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase().slice(0, 2);
}

function avatarClass(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 'av-' + (h % 6);
}

function filtersQuery() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state.filters)) {
    if (v) p.set(k, v);
  }
  return p;
}

const FILTER_LABELS = { agent: 'Agent', stage: 'Stage', category: 'Category', lead_type: 'Tipe Leads', leads: 'Leads', branch: 'Branch', other_tag: 'Other Tag', channel: 'Channel' };
const PAGE_FILTERS = {
  overview: ['agent', 'branch', 'channel', 'from', 'to'],
  pipeline: ['category', 'lead_type', 'leads', 'branch', 'other_tag', 'channel', 'from', 'to'],
  leads: ['stage', 'category', 'lead_type', 'leads', 'branch', 'channel', 'from', 'to'],
};
const PAGE_FILTER_TITLES = { overview: 'Filter overview', pipeline: 'Filter conversations', leads: 'Filter leads' };

function applyPageFilters(pageKey) {
  const fields = PAGE_FILTERS[pageKey] || PAGE_FILTERS.pipeline;
  document.querySelectorAll('[data-filter-field]').forEach((el) => {
    el.hidden = !fields.includes(el.dataset.filterField);
  });
  if (els.filterPanelTitle) els.filterPanelTitle.textContent = PAGE_FILTER_TITLES[pageKey] || 'Filter conversations';
}

function populateAgentOptions() {
  if (!els.agent) return;
  const selected = state.pageFilters.overview.agent || '';
  const names = [...state.agentOptions];
  els.agent.innerHTML = ['<option value="">All agents</option>', ...names.map((name) => `<option value="${escapeHtml(name)}"${name === selected ? ' selected' : ''}>${escapeHtml(name)}</option>`)].join('');
}

function syncFilterControls() {
  els.q.value = state.filters.q || '';
  if (els.agent) els.agent.value = state.filters.agent || '';
  if (els.stage) els.stage.value = state.filters.stage || '';
  els.category.value = state.filters.category || '';
  els.leadType.value = state.filters.lead_type || '';
  els.leads.value = state.filters.leads || '';
  els.branch.value = state.filters.branch || '';
  els.otherTag.value = state.filters.other_tag || '';
  els.channel.value = state.filters.channel || '';
  els.dateFrom.value = state.filters.from || '';
  els.dateTo.value = state.filters.to || '';
}

function renderFilterChips() {
  const chips = [];
  const fields = PAGE_FILTERS[state.pageKey] || PAGE_FILTERS.pipeline;
  for (const [key, label] of Object.entries(FILTER_LABELS)) {
    if (!fields.includes(key)) continue;
    const value = state.filters[key];
    if (!value) continue;
    const display = key === 'stage' ? stageLabel(value) : value;
    chips.push({ key, text: `${label}: ${display}` });
  }
  if (fields.includes('from') || fields.includes('to')) {
    if (state.filters.from || state.filters.to) {
      const range = [state.filters.from || '...', state.filters.to || '...'].join(' to ');
      chips.push({ key: 'date', text: `Date: ${range}` });
    }
  }
  els.filterChips.innerHTML = chips.map((c) => `<button class="filter-chip" type="button" data-remove-filter="${c.key}">${escapeHtml(c.text)} <span class="filter-chip-x" aria-hidden="true">x</span></button>`).join('');
  if (els.filterToolbar) els.filterToolbar.hidden = !chips.length;
  els.filterCount.hidden = !chips.length;
  els.filterCount.textContent = String(chips.length);
  els.clearFilterBtns.forEach((btn) => { btn.hidden = !chips.length; });
}

function removeFilter(key) {
  if (key === 'date') {
    state.filters.from = '';
    state.filters.to = '';
  } else if (key in state.filters) {
    state.filters[key] = '';
  }
  syncFilterControls();
  renderFilterChips();
  refreshFilters();
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw new Error(body?.error || `Request failed with ${res.status}`);
  return body;
}

function stageOptions(selected) {
  return STAGES.map((s) => `<option value="${s.key}"${s.key === selected ? ' selected' : ''}>${escapeHtml(s.label)}</option>`).join('');
}

async function loadDashboard({ silent = false } = {}) {
  const id = ++state.requestId;
  state.loading = true;
  if (!silent && !state.data) {
    if (state.view !== 'overview' && state.view !== 'leads') {
      els.viewRoot.innerHTML = '<p class="view-loading">Loading pipeline from Neon...</p>';
      els.viewMeta.innerHTML = '<span>Loading conversations...</span>';
    }
  } else if (!silent && state.view !== 'overview' && state.view !== 'leads') {
    els.viewMeta.innerHTML = '<span>Updating...</span>';
  }
  try {
    const qs = filtersQuery().toString();
    const data = await fetchJson('/api/dashboard' + (qs ? '?' + qs : ''));
    if (id !== state.requestId) return;
    state.data = data;
    state.error = null;
    state.loading = false;
    renderChrome();
    if (state.view === 'kanban') renderKanban();
    else if (state.view === 'database') await loadDatabase();
    else if (state.view === 'calendar') await loadCalendar();
  } catch (err) {
    if (id !== state.requestId) return;
    state.loading = false;
    state.error = err.message;
    if (state.view === 'overview' || state.view === 'leads') return;
    if (!state.data) {
      els.viewRoot.innerHTML = `<div class="view-error">Could not load the pipeline. ${escapeHtml(err.message)}<br><button class="btn btn-small" type="button" data-retry-dashboard>Retry</button></div>`;
      els.viewMeta.innerHTML = '<span class="meta-error">Dashboard data failed to load.</span>';
    } else {
      renderMeta(`<span class="meta-error">Refresh failed: ${escapeHtml(err.message)}</span>`);
    }
  }
}

function renderChrome() {
  const d = state.data;
  if (!d) return;
  const counts = d.stageCounts || {};
  const total = d.filteredTotal || 0;
  const untagged = counts.untagged || 0;
  const closing = counts.closing || 0;
  const tagged = Math.max(0, total - untagged);
  const shareOf = (n) => (total ? Math.round((n / total) * 100) : 0);
  const shareLabel = (n) => {
    const pct = shareOf(n);
    return n > 0 && pct === 0 ? '<1%' : `${pct}%`;
  };
  const closingShare = shareOf(closing);

  els.sideStages.innerHTML = STAGES.map((stage) => `<div class="side-stage">
    <span class="side-stage-label"><span class="stage-dot" data-stage="${stage.key}" aria-hidden="true"></span>${escapeHtml(stage.label)}</span>
    <span class="side-stage-count">${formatNumber(counts[stage.key] || 0)}</span>
  </div>`).join('');

  els.closingShare.textContent = `${closingShare}%`;
  els.closingCount.textContent = formatNumber(closing);
  els.taggedCount.textContent = formatNumber(tagged);
  const ticks = STAGES.filter((s) => (counts[s.key] || 0) > 0)
    .map((s) => `<span style="flex:${counts[s.key]} 1 0;background:var(--stage-${s.key})" title="${escapeHtml(s.label)}: ${formatNumber(counts[s.key])}"></span>`)
    .join('');
  els.stageBar.innerHTML = ticks || '<span style="flex:1;background:var(--sidebar-line)"></span>';

  const kpis = [
    { label: 'Total conversations', value: formatNumber(total), sub: `${formatNumber(untagged)} untagged`, tone: 'teal', seed: 1 },
    { label: 'Baru', value: formatNumber(counts.baru || 0), sub: `${shareLabel(counts.baru || 0)} of conversations`, tone: 'blue', seed: 2 },
    { label: 'Konsultasi', value: formatNumber(counts.konsultasi || 0), sub: `${shareLabel(counts.konsultasi || 0)} of conversations`, tone: 'orange', seed: 3 },
    { label: 'Closing', value: formatNumber(closing), sub: `${shareLabel(closing)} of conversations`, tone: 'purple', seed: 4 },
  ];
  els.kpiRow.innerHTML = kpis.map(kpiCard).join('');

  if (els.liveSub) {
    const err = String(d.lastError || '');
    els.liveSub.textContent = err
      ? (/429|rate limit/i.test(err) ? 'Qiscus rate limited, retry scheduled' : err)
      : 'Polling Qiscus rooms every 60s';
  }

  const fill = (el, options, current, placeholder) => {
    const html = [`<option value="">${escapeHtml(placeholder)}</option>`];
    for (const opt of options) {
      const value = String(opt.value);
      html.push(`<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(opt.label)}</option>`);
    }
    el.innerHTML = html.join('');
  };
  const tagCounts = new Map((d.tags || []).map((t) => [String(t.tag).toLowerCase(), t.n]));
  const tagOpt = (name) => ({ value: name, label: `${name} (${tagCounts.get(name.toLowerCase()) || 0})` });
  const extraTags = (d.tags || []).map((t) => String(t.tag)).filter((name) => !CLASSIFIED_TAGS.has(name.toLowerCase()));
  const otherTags = [...new Set([...OTHER_TAGS, ...extraTags])].map(tagOpt);
  fill(els.category, (d.categories || []).map((c) => ({ value: c.category, label: `${c.category} (${c.n})` })), state.filters.category, 'All categories');
  fill(els.leadType, LEAD_TYPES.map(tagOpt), state.filters.lead_type, 'All lead types');
  fill(els.leads, LEAD_TEMPS.map(tagOpt), state.filters.leads, 'All leads');
  fill(els.branch, BRANCHES.map(tagOpt), state.filters.branch, 'All branches');
  fill(els.otherTag, otherTags, state.filters.other_tag, 'All other tags');
  fill(els.channel, (d.channels || []).map((c) => ({ value: c.channel, label: `${c.channel} (${c.n})` })), state.filters.channel, 'All channels');
}

function renderMeta(extra = '') {
  const d = state.data;
  if (!d) return;
  const bits = [];
  if (d.filteredTotal !== d.total) bits.push(`<strong>${formatNumber(d.filteredTotal)}</strong> of ${formatNumber(d.total)} conversations match`);
  else bits.push(`<strong>${formatNumber(d.total)}</strong> conversations`);
  bits.push(d.lastSync ? `Last sync ${escapeHtml(formatDateTime(d.lastSync))}` : 'No sync yet');
  if (d.lastError) bits.push(`<span class="meta-error">${escapeHtml(/429|rate limit/i.test(d.lastError) ? 'Qiscus rate limited, retry scheduled' : d.lastError)}</span>`);
  if (extra) bits.push(extra);
  els.viewMeta.innerHTML = bits.map((b) => `<span>${b}</span>`).join('');
}

async function loadOverview() {
  const id = ++state.overview.requestId;
  state.overview.loading = true;
  if (!state.overview.data) els.viewRoot.innerHTML = '<p class="view-loading">Loading overview...</p>';
  try {
    const qs = filtersQuery().toString();
    const data = await fetchJson('/api/overview' + (qs ? '?' + qs : ''));
    if (id !== state.overview.requestId) return;
    state.overview = { ...state.overview, data, loading: false, error: null };
    for (const a of data.agents || []) {
      const name = a.name || a.agent;
      if (name && !state.agentOptions.includes(name)) state.agentOptions.push(name);
    }
    populateAgentOptions();
    if (state.view === 'overview') renderOverview();
  } catch (err) {
    if (id !== state.overview.requestId) return;
    state.overview.loading = false;
    state.overview.error = err.message;
    if (state.view !== 'overview') return;
    els.viewRoot.innerHTML = `<div class="view-error">Could not load the overview. ${escapeHtml(err.message)}<br><button class="btn btn-small" type="button" data-retry-overview>Retry</button></div>`;
  }
}

function renderOverview() {
  const o = state.overview.data;
  if (!o) return;
  els.viewRoot.setAttribute('aria-labelledby', 'tab-overview');
  const summary = o.summary || {};
  const agents = Array.isArray(o.agents) ? o.agents : [];
  const stages = o.stages || {};
  const channels = Array.isArray(o.channels) ? o.channels : [];
  const totalRooms = summary.total_rooms || 0;
  const waiting = summary.waiting || 0;
  const closing = stages.closing || 0;
  const handledTotal = summary.handledTotal || 0;
  const maxHandled = Math.max(1, ...agents.map((a) => a.handled || 0));
  const frt = o.frt || {};
  const frtByName = new Map((frt.agents || []).map((a) => [String(a.name || '').trim().toLowerCase(), a]));
  const selectedAgent = state.filters.agent || '';
  const selectedFrt = selectedAgent ? frtByName.get(selectedAgent.trim().toLowerCase()) : null;
  const avgFrt = selectedAgent ? (selectedFrt?.seconds ?? null) : (frt.avgSeconds ?? null);
  const frtSub = frt.error ? 'Qiscus Analytics unavailable' : `${frt.timeframe || 'This month'}, ${selectedAgent || 'all agents'}`;

  const kpis = [
    { label: 'Total leads', value: formatNumber(summary.total_leads), sub: `${formatNumber(totalRooms)} conversations`, tone: 'teal', seed: 1 },
    { label: 'Handled rooms', value: formatNumber(handledTotal), sub: `${formatNumber(agents.length)} active agents`, tone: 'blue', seed: 2 },
    { label: 'Avg first response', value: avgFrt !== null ? formatDuration(avgFrt) : '--', sub: frtSub, tone: 'orange', seed: 3 },
    { label: 'Waiting now', value: formatNumber(waiting), sub: `${formatNumber(closing)} in closing stage`, tone: 'purple', seed: 4 },
  ];

  const agentRows = agents.length
    ? agents.map((a) => {
      const name = a.name || a.agent || 'Unknown agent';
      const handled = a.handled || 0;
      const active = Math.max(0, handled - (a.closing || 0));
      const width = Math.round((handled / maxHandled) * 100);
      const frtAgent = frtByName.get(String(name).trim().toLowerCase());
      const frtText = frtAgent && frtAgent.seconds !== null ? formatDuration(frtAgent.seconds) : '--';
      const subline = frtAgent?.division || '';
      return `<tr class="ov-agent-row">
        <td>
          <div class="lead-cell">
            <span class="deal-avatar ${avatarClass(name)}" aria-hidden="true">${escapeHtml(initialsOf(String(name).split('@')[0].replace(/[._-]+/g, ' ')))}</span>
            <div class="lead-text">
              <p class="lead-name ov-agent-name" title="${escapeHtml(name)}">${escapeHtml(name)}</p>
              ${subline ? `<p class="lead-sub">${escapeHtml(subline)}</p>` : ''}
            </div>
          </div>
        </td>
        <td>
          <div class="ov-load">
            <span class="ov-load-bar" aria-hidden="true"><span style="width:${width}%"></span></span>
            <strong>${formatNumber(handled)}</strong>
          </div>
        </td>
        <td>${formatNumber(active)}</td>
        <td>${formatNumber(a.waiting || 0)}</td>
        <td>${formatNumber(a.closing || 0)}</td>
        <td>${escapeHtml(frtText)}</td>
        <td>${escapeHtml(timeAgo(a.last_activity))}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="7" class="muted">No agent activity matches these filters.</td></tr>';

  const stageRows = STAGES.map((s) => {
    const n = stages[s.key] || 0;
    const pct = totalRooms ? Math.round((n / totalRooms) * 100) : 0;
    return `<div class="ov-bar-row">
      <div class="ov-bar-top">
        <span><span class="stage-dot" data-stage="${s.key}" aria-hidden="true"></span>${escapeHtml(s.label)}</span>
        <strong>${formatNumber(n)} <span class="ov-bar-pct">${pct}%</span></strong>
      </div>
      <div class="ov-bar-track"><span style="width:${pct}%;background:var(--stage-${s.key})"></span></div>
    </div>`;
  }).join('');

  const channelRows = channels.length
    ? channels.map((c) => {
      const n = c.n || 0;
      const pct = totalRooms ? Math.round((n / totalRooms) * 100) : 0;
      return `<div class="ov-bar-row">
        <div class="ov-bar-top">
          <span>${escapeHtml(c.channel || 'Unknown channel')}</span>
          <strong>${formatNumber(n)} <span class="ov-bar-pct">${pct}%</span></strong>
        </div>
        <div class="ov-bar-track"><span style="width:${pct}%"></span></div>
      </div>`;
    }).join('')
    : '<p class="ov-empty">No channel data matches these filters.</p>';

  els.viewRoot.innerHTML = `
    <div class="overview-view">
      <div class="ov-kpis">${kpis.map(kpiCard).join('')}</div>
      <div class="ov-grid">
        <section class="ov-card ov-agents" aria-labelledby="ovAgentsTitle">
          <header class="ov-card-head">
            <div>
              <h2 class="ov-card-title" id="ovAgentsTitle">Agent workload</h2>
              <p class="ov-card-sub">Rooms grouped by the agent who sent the last message</p>
            </div>
          </header>
          <p class="ov-note">First response time from Qiscus Analytics: average time from room assignment to the agent's first reply, by assignment date (${escapeHtml(frt.timeframe || 'This month')}).</p>
          <div class="table-wrap" role="region" aria-label="Agent workload" tabindex="0">
            <table>
              <caption class="sr-only">Agent workload and first response time</caption>
              <thead>
                <tr><th>Agent</th><th>Handled</th><th>Active</th><th>Waiting</th><th>Closing</th><th>First response</th><th>Last activity</th></tr>
              </thead>
              <tbody>${agentRows}</tbody>
            </table>
          </div>
        </section>
        <div class="ov-side">
          <section class="ov-card" aria-labelledby="ovStagesTitle">
            <header class="ov-card-head">
              <div>
                <h2 class="ov-card-title" id="ovStagesTitle">Stage distribution</h2>
                <p class="ov-card-sub">Rooms by pipeline stage</p>
              </div>
            </header>
            <div class="ov-bars">${stageRows}</div>
          </section>
          <section class="ov-card" aria-labelledby="ovChannelsTitle">
            <header class="ov-card-head">
              <div>
                <h2 class="ov-card-title" id="ovChannelsTitle">Channel mix</h2>
                <p class="ov-card-sub">Top channels by room count</p>
              </div>
            </header>
            <div class="ov-bars">${channelRows}</div>
          </section>
        </div>
      </div>
    </div>`;
}

function renderCard(c) {
  const roomId = escapeHtml(c.room_id);
  const channel = channelLabel(c);
  const category = c.category || 'General';
  const senderType = c.last_message_sender_type;
  const senderPrefix = senderType === 'agent' ? 'Agent' : senderType === 'customer' ? 'Customer' : 'Sender';
  const senderName = senderLabel(c);
  const sender = senderName ? `${senderPrefix}: ${escapeHtml(senderName)}` : escapeHtml(channel);
  const name = c.customer_name || 'Unknown customer';
  const tagsHtml = `<div class="deal-tags"><span class="chip chip-category" data-cat="${escapeHtml(category)}">${escapeHtml(category)}</span>${tagChips(c)}</div>`;
  return `<article class="deal-card" draggable="true" tabindex="0" data-room="${roomId}" data-stage="${escapeHtml(c.stage)}" aria-label="Room ${roomId}, ${escapeHtml(name)}, ${escapeHtml(stageLabel(c.stage))}. Press Enter to open.">
    ${tagsHtml}
    <h3 class="deal-name">${escapeHtml(name)}</h3>
    <p class="deal-meta"><span class="meta-dot" aria-hidden="true"></span><span class="deal-channel">${escapeHtml(channel)}</span><span class="deal-room">#${roomId}</span></p>
    <p class="deal-msg">${escapeHtml(messagePreview(c))}</p>
    <div class="deal-foot">
      <span class="deal-avatar ${avatarClass(name)}" aria-hidden="true">${escapeHtml(initialsOf(name))}</span>
      <span class="deal-time">${escapeHtml(timeAgo(c.last_message_at || c.updated_at))}</span>
      <label>
        <span class="sr-only">Move room ${roomId} to stage</span>
        <select class="stage-select" data-room="${roomId}">${stageOptions(c.stage)}</select>
      </label>
    </div>
    <p class="sr-only">${sender}</p>
  </article>`;
}

function renderKanban() {
  const d = state.data;
  if (!d) return;
  els.viewRoot.setAttribute('aria-labelledby', 'tab-kanban');
  const activeStage = STAGES.some((s) => s.key === state.mobileStage) ? state.mobileStage : 'untagged';
  const stageTabs = STAGES.map((stage) => {
    const count = d.stageCounts?.[stage.key] || 0;
    const active = stage.key === activeStage;
    return `<button class="stage-tab${active ? ' is-active' : ''}" type="button" role="tab" aria-selected="${active}" data-mobile-stage="${stage.key}">
      <span class="stage-tab-label"><span class="stage-dot" data-stage="${stage.key}" aria-hidden="true"></span>${escapeHtml(stage.label)}</span>
      <span class="stage-tab-count">${formatNumber(count)}</span>
    </button>`;
  }).join('');
  const board = STAGES.map((stage) => {
    const cards = d.cards?.[stage.key] || [];
    const count = d.stageCounts?.[stage.key] || 0;
    const cardsHtml = cards.length
      ? cards.map(renderCard).join('')
      : '<p class="col-empty">No chats here. Drop a card to move it into this stage.</p>';
    return `<section class="board-col${stage.key === activeStage ? ' is-mobile-active' : ''}" data-stage="${stage.key}" aria-label="${escapeHtml(stage.label)} stage">
      <header class="col-head">
        <h2 class="col-title"><span class="stage-dot" data-stage="${stage.key}" aria-hidden="true"></span>${escapeHtml(stage.label)}</h2>
        <span class="col-count">${formatNumber(count)}</span>
      </header>
      <p class="col-sub">${escapeHtml(stage.note)}</p>
      <div class="col-cards">${cardsHtml}</div>
    </section>`;
  }).join('');
  els.viewRoot.innerHTML = `<div class="board-wrap">
    <div class="stage-tabs" role="tablist" aria-label="Pipeline stages">${stageTabs}</div>
    <div class="board" id="board">${board}</div>
  </div>`;
  if (els.viewCount) els.viewCount.textContent = `${formatNumber(d.filteredTotal)} rooms`;
  renderMeta('Drag cards between columns or use the stage menu. Click a card to open it. Each column shows the 50 most recent.');
}

async function loadDatabase() {
  const id = ++state.db.requestId;
  state.db.loading = true;
  if (!state.db.items.length) {
    els.viewRoot.innerHTML = '<p class="view-loading">Loading conversations...</p>';
    renderMeta('Database view loads 50 rows per page.');
  }
  try {
    const p = filtersQuery();
    p.set('page', state.db.page);
    p.set('limit', state.db.limit);
    const data = await fetchJson('/api/conversations?' + p.toString());
    if (id !== state.db.requestId) return;
    state.db = { ...state.db, items: data.items || [], total: data.total || 0, pages: data.pages || 1, page: data.page || 1, loading: false, error: null };
    renderDatabase();
  } catch (err) {
    if (id !== state.db.requestId) return;
    state.db.loading = false;
    state.db.error = err.message;
    els.viewRoot.innerHTML = `<div class="view-error">Could not load the database view. ${escapeHtml(err.message)}<br><button class="btn btn-small" type="button" data-retry-db>Retry</button></div>`;
    renderMeta('Database view failed to load.');
  }
}

function renderDatabase() {
  const db = state.db;
  els.viewRoot.setAttribute('aria-labelledby', 'tab-database');
  if (els.viewCount) els.viewCount.textContent = `${formatNumber(db.total)} rooms`;
  if (!db.items.length) {
    els.viewRoot.innerHTML = '<p class="empty">No conversations match these filters.</p>';
    renderMeta('Database view shows 50 rows per page.');
    return;
  }
  const rows = db.items.map((c) => {
    const roomId = escapeHtml(c.room_id);
    return `<tr class="db-row" data-room="${roomId}">
      <td class="db-room">#${roomId}</td>
      <td>${escapeHtml(c.customer_name || 'Unknown customer')}</td>
      <td>${escapeHtml(channelLabel(c))}</td>
      <td>
        <label>
          <span class="sr-only">Move room ${roomId} to stage</span>
          <select class="db-stage" data-room="${roomId}">${stageOptions(c.stage)}</select>
        </label>
      </td>
      <td>${escapeHtml(c.category || 'General')}</td>
      <td><div class="db-tags">${tagChips(c) || '<span class="muted">No tags</span>'}</div></td>
      <td class="db-msg">${escapeHtml(messagePreview(c))}</td>
      <td>${escapeHtml(formatShortDateTime(c.last_message_at || c.updated_at))}</td>
    </tr>`;
  }).join('');
  const start = (db.page - 1) * db.limit + 1;
  const end = Math.min(db.total, db.page * db.limit);
  els.viewRoot.innerHTML = `
    <div class="db-view">
      <div class="table-wrap" role="region" aria-label="Conversation database" tabindex="0">
        <table>
          <caption class="sr-only">Conversation database</caption>
          <thead>
            <tr><th>Room</th><th>Customer</th><th>Channel</th><th>Stage</th><th>Category</th><th>Tags</th><th>Last message</th><th>Activity</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="pager">
        <span>Showing ${formatNumber(start)} to ${formatNumber(end)} of ${formatNumber(db.total)} conversations. Page ${db.page} of ${db.pages}.</span>
        <span>
          <button class="btn btn-small" type="button" data-db-page="prev"${db.page <= 1 ? ' disabled' : ''}>Previous</button>
          <button class="btn btn-small" type="button" data-db-page="next"${db.page >= db.pages ? ' disabled' : ''}>Next</button>
        </span>
      </div>
    </div>`;
  renderMeta('Change the stage menu in any row to move that conversation.');
}

async function loadLeads() {
  const id = ++state.leads.requestId;
  state.leads.loading = true;
  if (!state.leads.items.length) {
    els.viewRoot.innerHTML = '<p class="view-loading">Loading leads...</p>';
  }
  try {
    const p = filtersQuery();
    p.set('page', state.leads.page);
    p.set('limit', state.leads.limit);
    const data = await fetchJson('/api/leads?' + p.toString());
    if (id !== state.leads.requestId) return;
    state.leads = { ...state.leads, items: data.items || [], total: data.total || 0, pages: data.pages || 1, page: data.page || 1, loading: false, error: null };
    renderLeads();
  } catch (err) {
    if (id !== state.leads.requestId) return;
    state.leads.loading = false;
    state.leads.error = err.message;
    els.viewRoot.innerHTML = `<div class="view-error">Could not load leads. ${escapeHtml(err.message)}<br><button class="btn btn-small" type="button" data-retry-leads>Retry</button></div>`;
  }
}

function renderLeads() {
  const leads = state.leads;
  els.viewRoot.setAttribute('aria-labelledby', 'tab-leads');
  if (!leads.items.length) {
    els.viewRoot.innerHTML = '<p class="empty">No leads match these filters.</p>';
    return;
  }
  const rows = leads.items.map((c) => {
    const name = c.customer_name || 'Unknown customer';
    const stage = STAGES.find((s) => s.key === c.stage) || STAGES[0];
    const tags = Array.isArray(c.tags) ? c.tags : [];
    const chips = `<span class="chip chip-category" data-cat="${escapeHtml(c.category || 'General')}">${escapeHtml(c.category || 'General')}</span>` + tags.map((t) => `<span class="chip chip-tag">${escapeHtml(t)}</span>`).join('');
    return `<tr class="db-row lead-row" data-room="${escapeHtml(c.room_id)}">
      <td>
        <div class="lead-cell">
          <span class="deal-avatar ${avatarClass(name)}" aria-hidden="true">${escapeHtml(initialsOf(name))}</span>
          <div class="lead-text">
            <p class="lead-name">${escapeHtml(name)}</p>
            <p class="lead-sub">${escapeHtml(c.user_id || ('#' + c.room_id))}</p>
          </div>
        </div>
      </td>
      <td><span class="stage-badge"><span class="stage-dot" data-stage="${escapeHtml(c.stage)}" aria-hidden="true"></span>${escapeHtml(stage.label)}</span></td>
      <td><div class="db-tags">${chips}</div></td>
      <td>${escapeHtml(c.channel || 'Unknown channel')}</td>
      <td>${formatNumber(c.room_count)}</td>
      <td>${escapeHtml(formatShortDateTime(c.last_activity))}</td>
    </tr>`;
  }).join('');
  const start = (leads.page - 1) * leads.limit + 1;
  const end = Math.min(leads.total, leads.page * leads.limit);
  els.viewRoot.innerHTML = `
    <div class="db-view leads-view">
      <div class="table-wrap" role="region" aria-label="Leads list" tabindex="0">
        <table>
          <caption class="sr-only">Leads and customers</caption>
          <thead>
            <tr><th>Lead</th><th>Stage</th><th>Tags</th><th>Channel</th><th>Rooms</th><th>Activity</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="pager">
        <span>Showing ${formatNumber(start)} to ${formatNumber(end)} of ${formatNumber(leads.total)} leads. Page ${leads.page} of ${leads.pages}.</span>
        <span>
          <button class="btn btn-small" type="button" data-leads-page="prev"${leads.page <= 1 ? ' disabled' : ''}>Previous</button>
          <button class="btn btn-small" type="button" data-leads-page="next"${leads.page >= leads.pages ? ' disabled' : ''}>Next</button>
        </span>
      </div>
    </div>`;
}

async function loadCalendar() {
  const id = ++state.cal.requestId;
  state.cal.loading = true;
  if (!state.cal.data) {
    els.viewRoot.innerHTML = '<p class="view-loading">Loading calendar...</p>';
    renderMeta('Calendar view groups conversations by last activity date.');
  }
  try {
    const p = filtersQuery();
    p.set('month', state.cal.month);
    const data = await fetchJson('/api/calendar?' + p.toString());
    if (id !== state.cal.requestId) return;
    state.cal.data = data;
    state.cal.loading = false;
    state.cal.error = null;
    renderCalendar();
  } catch (err) {
    if (id !== state.cal.requestId) return;
    state.cal.loading = false;
    state.cal.error = err.message;
    els.viewRoot.innerHTML = `<div class="view-error">Could not load the calendar view. ${escapeHtml(err.message)}<br><button class="btn btn-small" type="button" data-retry-cal>Retry</button></div>`;
    renderMeta('Calendar view failed to load.');
  }
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

function shiftMonth(month, delta) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function renderCalendar() {
  const cal = state.cal;
  const data = cal.data;
  const month = data?.month || cal.month;
  const [year, monthIndex] = month.split('-').map(Number);
  const days = data?.days || {};
  const todayKey = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const first = new Date(Date.UTC(year, monthIndex - 1, 1));
  const startOffset = (first.getUTCDay() + 6) % 7;
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(Date.UTC(year, monthIndex - 1, 1 - startOffset + i));
    const key = d.toISOString().slice(0, 10);
    const inMonth = d.getUTCMonth() === monthIndex - 1;
    const day = days[key];
    const total = day?.total || 0;
    const items = day?.items || [];
    const chips = items.map((c) => `<button class="cal-chip" type="button" data-view="${escapeHtml(c.room_id)}" data-stage="${escapeHtml(c.stage)}" title="Room ${escapeHtml(c.room_id)}: ${escapeHtml(c.customer_name || 'Unknown customer')}, ${escapeHtml(stageLabel(c.stage))}">
        <span class="stage-dot" data-stage="${escapeHtml(c.stage)}" aria-hidden="true"></span><span class="cal-chip-name">${escapeHtml(c.customer_name || 'Room ' + c.room_id)}</span>
      </button>`).join('');
    const more = total > items.length ? `<span class="cal-more">+${formatNumber(total - items.length)} more</span>` : '';
    cells.push(`<div class="cal-day${inMonth ? '' : ' is-out'}${key === todayKey ? ' is-today' : ''}">
      <div class="cal-day-head"><span>${d.getUTCDate()}</span>${total ? `<span class="cal-day-total">${formatNumber(total)}</span>` : ''}</div>
      <div class="cal-chips">${chips}</div>
      ${more}
    </div>`);
  }
  const legend = STAGES.map((s) => `<span><span class="stage-dot" data-stage="${s.key}" aria-hidden="true"></span>${escapeHtml(s.label)}</span>`).join('');
  els.viewRoot.setAttribute('aria-labelledby', 'tab-calendar');
  els.viewRoot.innerHTML = `
    <div class="cal-view">
      <div class="cal-head">
        <h2 class="cal-title">${escapeHtml(monthLabel(month))}</h2>
        <div class="cal-legend" aria-label="Stage colors">${legend}</div>
        <div class="cal-nav">
          <button class="btn btn-small" type="button" data-cal-nav="prev" aria-label="Previous month">Previous</button>
          <button class="btn btn-small" type="button" data-cal-nav="today">This month</button>
          <button class="btn btn-small" type="button" data-cal-nav="next" aria-label="Next month">Next</button>
        </div>
      </div>
      <div class="cal-scroll">
        <div class="cal-grid">
          ${weekdays.map((w) => `<div class="cal-weekday">${w}</div>`).join('')}
          ${cells.join('')}
        </div>
      </div>
    </div>`;
  if (els.viewCount) els.viewCount.textContent = `${formatNumber(data?.total || 0)} in ${monthLabel(month)}`;
  renderMeta('Grouped by last activity date in Asia/Jakarta. Each day shows up to 2 chats.');
}

const VIEW_META = {
  overview: { title: 'Overview', sub: 'Team workload and response KPIs across Qiscus conversations' },
  kanban: { title: 'Pipeline Management', sub: 'Qiscus conversations across every channel, sorted by recent activity' },
  leads: { title: 'Leads', sub: 'All leads and customers with stage tags, channels, and recent activity' },
  database: { title: 'Pipeline Management', sub: 'Every Qiscus conversation with filters and stage controls' },
  calendar: { title: 'Pipeline Management', sub: 'Conversation activity by day in Asia/Jakarta' },
};

function setView(view) {
  if (view === 'pipeline') view = 'kanban';
  if (!VIEW_META[view] || state.view === view) return;
  const navKey = view === 'overview' ? 'overview' : view === 'leads' ? 'leads' : 'pipeline';
  if (state.pageKey !== navKey) {
    state.pageKey = navKey;
    state.filters = state.pageFilters[navKey];
    syncFilterControls();
    renderFilterChips();
    applyPageFilters(navKey);
    closeFilterPanel();
  }
  state.view = view;
  els.sideLinks.forEach((link) => {
    const active = link.dataset.viewLink === navKey;
    link.classList.toggle('is-active', active);
    link.setAttribute('aria-selected', String(active));
    link.tabIndex = active ? 0 : -1;
  });
  els.viewSwitchBtns.forEach((btn) => {
    const active = btn.dataset.viewTarget === view;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  const isSummaryView = view === 'overview' || view === 'leads';
  if (els.pipelineViews) els.pipelineViews.hidden = isSummaryView;
  const meta = VIEW_META[view];
  if (els.pageTitle) els.pageTitle.textContent = meta.title;
  if (els.pageSub) els.pageSub.textContent = meta.sub;
  if (els.kpiRow) els.kpiRow.hidden = isSummaryView;
  els.viewRoot.setAttribute('aria-labelledby', 'tab-' + view);
  if (view === 'overview') {
    loadOverview();
    if (!state.data) loadDashboard({ silent: true });
    return;
  }
  if (view === 'leads') { loadLeads(); return; }
  if (!state.data) { loadDashboard(); return; }
  if (view === 'kanban') renderKanban();
  else if (view === 'database') loadDatabase();
  else if (view === 'calendar') loadCalendar();
}

async function moveCard(roomId, stage) {
  if (!STAGES.some((s) => s.key === stage)) return;
  const d = state.data;
  let card = null;
  let oldStage = null;
  if (d?.cards) {
    for (const [st, list] of Object.entries(d.cards)) {
      const idx = list.findIndex((c) => String(c.room_id) === String(roomId));
      if (idx >= 0) { card = list[idx]; oldStage = st; list.splice(idx, 1); break; }
    }
  }
  if (card && oldStage === stage) return;
  if (card) {
    card.stage = stage;
    card.manual_stage = stage;
    if (!d.cards[stage]) d.cards[stage] = [];
    d.cards[stage].unshift(card);
    if (d.stageCounts) {
      d.stageCounts[oldStage] = Math.max(0, (d.stageCounts[oldStage] || 0) - 1);
      d.stageCounts[stage] = (d.stageCounts[stage] || 0) + 1;
    }
    if (state.view === 'kanban') {
      renderChrome();
      renderKanban();
    }
  }
  try {
    await fetchJson(`/api/conversations/${encodeURIComponent(roomId)}/stage`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage }),
    });
    if (state.view === 'database') {
      loadDatabase();
      loadDashboard({ silent: true });
    } else {
      loadDashboard({ silent: true });
    }
  } catch (err) {
    renderMeta(`<span class="meta-error">Move failed: ${escapeHtml(err.message)}</span>`);
    loadDashboard({ silent: true });
  }
}

async function openDetail(roomId) {
  state.detailRoom = roomId;
  els.detailMeta.textContent = `Room ${roomId}`;
  els.detailBody.innerHTML = '<p class="empty">Loading conversation detail...</p>';
  if (!els.detailDialog.open) els.detailDialog.showModal();
  try {
    const data = await fetchJson('/api/conversations/' + encodeURIComponent(roomId));
    state.detailData = data;
    renderDetail(data);
  } catch (err) {
    els.detailBody.innerHTML = `<p class="empty">Could not load this conversation. ${escapeHtml(err.message)}</p><p><button class="btn btn-small" type="button" data-retry-detail>Retry</button></p>`;
  }
}

function setDetailStatus(text, isError = false) {
  const el = document.getElementById('detailStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('is-error', isError);
}

async function saveMeta(patch) {
  const roomId = state.detailRoom;
  if (!roomId) return;
  try {
    const res = await fetchJson(`/api/conversations/${encodeURIComponent(roomId)}/meta`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (state.detailData) {
      state.detailData = { ...state.detailData, conversation: res.conversation };
      renderDetail(state.detailData, 'Saved');
    }
    loadDashboard({ silent: true });
  } catch (err) {
    setDetailStatus('Save failed: ' + err.message, true);
  }
}

function renderDetail(data, statusText = '') {
  state.detailData = data;
  const c = data.conversation;
  const qiscusTags = Array.isArray(c.qiscus_tags) ? c.qiscus_tags : [];
  const dashTags = Array.isArray(c.dashboard_tags) ? c.dashboard_tags : [];
  const messages = data.messages || [];
  const msgsHtml = messages.length
    ? messages.map((m) => `<article class="msg-item">
        <p class="msg-meta">${escapeHtml(m.direction || 'message')} · ${escapeHtml(m.sender_name || m.sender_email || 'Unknown sender')} · ${escapeHtml(formatDateTime(m.created_at || m.received_at))}</p>
        <p class="msg-text">${escapeHtml(m.text || '(no text)')}</p>
      </article>`).join('')
    : '<p class="empty">No message bodies stored yet. The room row is current; message bodies arrive from Qiscus webhooks.</p>';
  const qiscusTagsHtml = qiscusTags.length
    ? qiscusTags.map((t) => `<span class="chip chip-tag">${escapeHtml(t)}</span>`).join('')
    : '<span class="tag-empty">No Qiscus tags</span>';
  const dashTagsHtml = dashTags.length
    ? dashTags.map((t, i) => `<span class="chip chip-tag chip-tag-native">${escapeHtml(t)}<button class="tag-remove" type="button" data-remove-dash-tag="${i}" aria-label="Remove dashboard tag ${escapeHtml(t)}">Remove</button></span>`).join('')
    : '<span class="tag-empty">No dashboard tags</span>';
  els.detailBody.innerHTML = `
    <dl class="detail-grid">
      <div><dt>Room ID</dt><dd>${escapeHtml(c.room_id)}</dd></div>
      <div><dt>Stage</dt><dd><span class="stage-label">${escapeHtml(stageLabel(c.stage))}</span>${c.manual_stage ? ' (moved manually)' : ''}</dd></div>
      <div><dt>Customer</dt><dd>${escapeHtml(c.customer_name || 'Unknown customer')}</dd></div>
      <div><dt>User ID</dt><dd>${escapeHtml(c.user_id || 'Unknown')}</dd></div>
      <div><dt>Channel</dt><dd>${escapeHtml(channelLabel(c))}</dd></div>
      <div><dt>Category</dt><dd>${escapeHtml(c.category || 'General')}</dd></div>
      <div><dt>Waiting</dt><dd>${c.is_waiting ? 'Yes' : 'No'}</dd></div>
      <div><dt>Agent replied</dt><dd>${c.is_agent_replied ? 'Yes' : 'No'}</dd></div>
      <div><dt>Last activity</dt><dd>${escapeHtml(formatDateTime(c.last_message_at || c.updated_at))}</dd></div>
      <div><dt>Last customer message</dt><dd>${escapeHtml(c.last_customer_message || 'None stored')}</dd></div>
      <div><dt>Detail synced</dt><dd>${c.detail_synced_at ? escapeHtml(formatDateTime(c.detail_synced_at)) : 'Not synced yet'}</dd></div>
    </dl>

    <section class="detail-section">
      <h3>Tags</h3>
      <div class="tag-groups">
        <div class="tag-group">
          <p class="tag-source">Qiscus tags</p>
          <div class="tag-row">${qiscusTagsHtml}</div>
        </div>
        <div class="tag-group">
          <p class="tag-source">Dashboard tags</p>
          <div class="tag-row">${dashTagsHtml}</div>
        </div>
      </div>
      <form class="inline-form" id="dashTagForm">
        <label class="sr-only" for="dashTagInput">Add dashboard tag</label>
        <input id="dashTagInput" type="text" maxlength="50" placeholder="Add dashboard tag, separate with commas" autocomplete="off">
        <button class="btn btn-small" type="submit">Add tag</button>
      </form>
    </section>

    <section class="detail-section">
      <h3>Notes</h3>
      <div class="notes-grid">
        <div class="detail-notes">
          <strong>Qiscus notes</strong>
          <p class="notes-text">${escapeHtml(c.notes || 'No Qiscus notes')}</p>
        </div>
        <div class="detail-notes">
          <strong>Dashboard notes</strong>
          <label class="sr-only" for="dashNotesInput">Dashboard notes</label>
          <textarea id="dashNotesInput" class="dash-notes-input" rows="4" maxlength="5000" placeholder="Add a pipeline note for the team">${escapeHtml(c.dashboard_notes || '')}</textarea>
          <div class="save-row">
            <button class="btn btn-small btn-primary" type="button" id="saveDashNotes">Save notes</button>
            <span class="detail-status" id="detailStatus" role="status" aria-live="polite">${escapeHtml(statusText)}</span>
          </div>
        </div>
      </div>
    </section>

    <section class="detail-section">
      <h3>Stored messages</h3>
      <div class="messages">${msgsHtml}</div>
    </section>`;
}

function closeFilterPanel() {
  els.filterPanel.hidden = true;
  els.filterToggle.setAttribute('aria-expanded', 'false');
}

function clearFilters() {
  const pageKey = state.pageKey || 'overview';
  state.pageFilters[pageKey] = emptyFilters();
  state.filters = state.pageFilters[pageKey];
  state.db.page = 1;
  state.db.items = [];
  state.leads.page = 1;
  state.leads.items = [];
  syncFilterControls();
  renderFilterChips();
  closeFilterPanel();
  refreshFilters();
}

function refreshFilters() {
  state.db.page = 1;
  state.db.items = [];
  state.leads.page = 1;
  state.leads.items = [];
  if (state.view === 'leads') loadLeads();
  else if (state.view === 'overview') { loadOverview(); loadDashboard({ silent: true }); }
  else loadDashboard();
}

let searchTimer = null;
els.q.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const target = state.filters;
  const value = els.q.value.trim();
  searchTimer = setTimeout(() => {
    target.q = value;
    if (state.filters === target) refreshFilters();
  }, 320);
});
const bindFilterSelect = (el, key) => el.addEventListener('change', () => {
  state.filters[key] = el.value;
  renderFilterChips();
  refreshFilters();
});
bindFilterSelect(els.agent, 'agent');
bindFilterSelect(els.stage, 'stage');
bindFilterSelect(els.category, 'category');
bindFilterSelect(els.leadType, 'lead_type');
bindFilterSelect(els.leads, 'leads');
bindFilterSelect(els.branch, 'branch');
bindFilterSelect(els.otherTag, 'other_tag');
bindFilterSelect(els.channel, 'channel');
bindFilterSelect(els.dateFrom, 'from');
bindFilterSelect(els.dateTo, 'to');
els.clearFilterBtns.forEach((btn) => btn.addEventListener('click', clearFilters));
els.filterToggle.addEventListener('click', () => {
  if (els.filterPanel.hidden) {
    els.filterPanel.hidden = false;
    els.filterToggle.setAttribute('aria-expanded', 'true');
  } else {
    closeFilterPanel();
  }
});
els.filterClose.addEventListener('click', closeFilterPanel);
els.filterDone.addEventListener('click', closeFilterPanel);
els.filterChips.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-remove-filter]');
  if (chip) removeFilter(chip.dataset.removeFilter);
});
document.addEventListener('click', (e) => {
  if (els.filterPanel.hidden) return;
  if (els.filterPanel.contains(e.target) || els.filterToggle.contains(e.target)) return;
  closeFilterPanel();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !els.filterPanel.hidden) closeFilterPanel();
});
renderFilterChips();
applyPageFilters(state.pageKey);

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    els.q.focus();
    els.q.select();
  }
});

function openMenu() {
  els.sidebar.classList.add('is-open');
  els.sidebarBackdrop.hidden = false;
  els.menuToggle.setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  els.sidebar.classList.remove('is-open');
  els.sidebarBackdrop.hidden = true;
  els.menuToggle.setAttribute('aria-expanded', 'false');
}
els.menuToggle.addEventListener('click', () => {
  if (els.sidebar.classList.contains('is-open')) closeMenu(); else openMenu();
});
els.sidebarClose.addEventListener('click', closeMenu);
els.sidebarBackdrop.addEventListener('click', closeMenu);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
window.addEventListener('resize', () => { if (window.innerWidth > 920) closeMenu(); });

els.sideLinks.forEach((link, index) => {
  link.addEventListener('click', () => { setView(link.dataset.viewLink); closeMenu(); });
  link.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const dir = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
    const next = els.sideLinks[(index + dir + els.sideLinks.length) % els.sideLinks.length];
    next.focus();
    setView(next.dataset.viewLink);
    closeMenu();
  });
});
els.viewSwitchBtns.forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.viewTarget)));

els.viewRoot.addEventListener('click', (e) => {
  const openBtn = e.target.closest('[data-view]');
  if (openBtn) { openDetail(openBtn.dataset.view); return; }
  const retry = e.target.closest('[data-retry-overview], [data-retry-dashboard], [data-retry-db], [data-retry-leads], [data-retry-cal]');
  if (retry) {
    if (retry.matches('[data-retry-overview]')) loadOverview();
    else if (retry.matches('[data-retry-dashboard]')) loadDashboard();
    else if (retry.matches('[data-retry-db]')) loadDatabase();
    else if (retry.matches('[data-retry-leads]')) loadLeads();
    else loadCalendar();
    return;
  }
  const pageBtn = e.target.closest('[data-db-page]');
  if (pageBtn) {
    if (!pageBtn.disabled) {
      const dir = pageBtn.dataset.dbPage === 'next' ? 1 : -1;
      state.db.page = Math.max(1, Math.min(state.db.pages, state.db.page + dir));
      loadDatabase();
    }
    return;
  }
  const leadPageBtn = e.target.closest('[data-leads-page]');
  if (leadPageBtn) {
    if (!leadPageBtn.disabled) {
      const dir = leadPageBtn.dataset.leadsPage === 'next' ? 1 : -1;
      state.leads.page = Math.max(1, Math.min(state.leads.pages, state.leads.page + dir));
      loadLeads();
    }
    return;
  }
  const navBtn = e.target.closest('[data-cal-nav]');
  if (navBtn) {
    const nav = navBtn.dataset.calNav;
    if (nav === 'today') state.cal.month = jakartaMonth();
    else state.cal.month = shiftMonth(state.cal.month, nav === 'next' ? 1 : -1);
    loadCalendar();
    return;
  }
  const stageTab = e.target.closest('[data-mobile-stage]');
  if (stageTab) {
    state.mobileStage = stageTab.dataset.mobileStage;
    renderKanban();
    return;
  }
  if (e.target.closest('select, button, a, input, label')) return;
  if (state.suppressClick) return;
  const card = e.target.closest('.deal-card');
  if (card) { openDetail(card.dataset.room); return; }
  const row = e.target.closest('tr.db-row');
  if (row) { openDetail(row.dataset.room); }
});

els.viewRoot.addEventListener('change', (e) => {
  const select = e.target.closest('.stage-select, .db-stage');
  if (!select) return;
  const roomId = select.dataset.room;
  const stage = select.value;
  if (roomId && stage) moveCard(roomId, stage);
});

els.viewRoot.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (e.target.closest('select, button, a, input, label')) return;
  const card = e.target.closest('.deal-card');
  if (!card) return;
  e.preventDefault();
  openDetail(card.dataset.room);
});

els.viewRoot.addEventListener('dragstart', (e) => {
  const card = e.target.closest('.deal-card');
  if (!card) return;
  state.suppressClick = true;
  state.dragRoom = card.dataset.room;
  card.classList.add('is-dragging');
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', state.dragRoom);
  }
});

els.viewRoot.addEventListener('dragend', (e) => {
  const card = e.target.closest('.deal-card');
  if (card) card.classList.remove('is-dragging');
  els.viewRoot.querySelectorAll('.board-col.is-drag-over').forEach((c) => c.classList.remove('is-drag-over'));
  state.dragRoom = null;
  setTimeout(() => { state.suppressClick = false; }, 0);
});

els.viewRoot.addEventListener('dragover', (e) => {
  const col = e.target.closest('.board-col');
  if (!col) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  els.viewRoot.querySelectorAll('.board-col.is-drag-over').forEach((c) => { if (c !== col) c.classList.remove('is-drag-over'); });
  col.classList.add('is-drag-over');
});

els.viewRoot.addEventListener('dragleave', (e) => {
  const col = e.target.closest('.board-col');
  if (!col) return;
  if (e.relatedTarget && col.contains(e.relatedTarget)) return;
  col.classList.remove('is-drag-over');
});

els.viewRoot.addEventListener('drop', (e) => {
  const col = e.target.closest('.board-col');
  if (!col) return;
  e.preventDefault();
  col.classList.remove('is-drag-over');
  const roomId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || state.dragRoom;
  const stage = col.dataset.stage;
  state.dragRoom = null;
  if (roomId && stage) moveCard(roomId, stage);
});

els.detailBody.addEventListener('click', (e) => {
  if (e.target.closest('[data-retry-detail]') && state.detailRoom) { openDetail(state.detailRoom); return; }
  const removeBtn = e.target.closest('[data-remove-dash-tag]');
  if (removeBtn) {
    const idx = Number(removeBtn.dataset.removeDashTag);
    const existing = state.detailData?.conversation?.dashboard_tags || [];
    const next = existing.filter((_, i) => i !== idx);
    saveMeta({ dashboard_tags: next });
    return;
  }
  if (e.target.closest('#saveDashNotes')) {
    const input = document.getElementById('dashNotesInput');
    saveMeta({ dashboard_notes: input ? input.value : '' });
  }
});

els.detailBody.addEventListener('submit', (e) => {
  const form = e.target.closest('#dashTagForm');
  if (!form) return;
  e.preventDefault();
  const input = document.getElementById('dashTagInput');
  const additions = String(input?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!additions.length) return;
  const existing = state.detailData?.conversation?.dashboard_tags || [];
  const merged = [...existing];
  for (const tag of additions) {
    if (!merged.some((t) => t.toLowerCase() === tag.toLowerCase())) merged.push(tag);
  }
  saveMeta({ dashboard_tags: merged });
});
els.closeDialog.addEventListener('click', () => els.detailDialog.close());
els.detailDialog.addEventListener('click', (e) => { if (e.target === els.detailDialog) els.detailDialog.close(); });

function setLive(stateName, text) {
  state.live = { state: stateName, text };
  if (els.liveCard) els.liveCard.dataset.state = stateName;
  if (els.liveText) els.liveText.textContent = text;
  if (els.syncPill) els.syncPill.dataset.state = stateName;
  if (els.syncPillText) els.syncPillText.textContent = stateName === 'live' ? 'Qiscus live' : text;
}

async function refreshDetailCached() {
  if (!state.detailRoom || !els.detailDialog.open) return;
  const active = document.activeElement;
  if (active && els.detailBody.contains(active) && /INPUT|TEXTAREA/.test(active.tagName)) return;
  try {
    const data = await fetchJson('/api/conversations/' + encodeURIComponent(state.detailRoom) + '?cached=1');
    if (state.detailRoom && els.detailDialog.open) {
      state.detailData = data;
      renderDetail(data);
    }
  } catch {}
}

function refreshCurrent() {
  if (state.view === 'leads') loadLeads();
  else if (state.view === 'overview') { loadOverview(); loadDashboard({ silent: true }); }
  else loadDashboard({ silent: true });
}

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshCurrent();
    refreshDetailCached();
  }, 500);
}

function connectEvents() {
  if (!('EventSource' in window)) {
    setLive('reconnecting', 'Polling');
    setInterval(refreshCurrent, 30000);
    return;
  }
  const es = new EventSource('/api/events');
  es.onopen = () => setLive('live', 'Live');
  es.onerror = () => setLive('reconnecting', 'Reconnecting');
  es.addEventListener('update', scheduleRefresh);
}
connectEvents();
setInterval(refreshCurrent, 60000);

if (state.view === 'overview') {
  loadOverview();
  loadDashboard({ silent: true });
} else {
  loadDashboard();
}
