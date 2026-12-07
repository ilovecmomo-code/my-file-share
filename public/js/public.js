/**
 * Public file-sharing page controller (/).
 * Anyone with the URL can browse, search, filter, sort, copy direct links,
 * and download files without signing in.
 */

import {
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  ICONS,
  createFileIdentityElement,
  fetchPublicConfig,
  formatBytes,
  formatDateFull,
  formatDateShort,
  wireCopyButton,
} from './format.js';

const state = {
  files: [],
  totalBytes: 0,
  search: '',
  category: 'all',
  sort: 'newest',
  loading: true,
  error: null,
};

const els = {
  siteName: document.getElementById('site-name'),
  statsText: document.getElementById('stats-text'),
  searchInput: document.getElementById('search-input'),
  searchKbd: document.getElementById('search-kbd'),
  searchClear: document.getElementById('search-clear'),
  sortSelect: document.getElementById('sort-select'),
  filterStrip: document.getElementById('filter-strip'),
  errorBanner: document.getElementById('error-banner'),
  errorText: document.getElementById('error-text'),
  retryBtn: document.getElementById('retry-btn'),
  skeleton: document.getElementById('loading-skeleton'),
  tableWrap: document.getElementById('table-wrap'),
  tbody: document.getElementById('file-tbody'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  emptyActions: document.getElementById('empty-actions'),
  refreshLink: document.getElementById('refresh-link'),
};

function updateSearchAffordances() {
  const hasQuery = state.search.length > 0;
  els.searchClear.hidden = !hasQuery;
  els.searchKbd.hidden = hasQuery || document.activeElement === els.searchInput;
}

function getFilteredFiles() {
  const query = state.search.trim().toLowerCase();
  let list = state.files.filter((file) => {
    if (state.category !== 'all' && file.category !== state.category) {
      return false;
    }
    if (!query) return true;
    return (
      file.name.toLowerCase().includes(query) ||
      file.ext.toLowerCase().includes(query) ||
      file.category.toLowerCase().includes(query)
    );
  });

  list = [...list];
  switch (state.sort) {
    case 'oldest':
      list.sort((a, b) => new Date(a.uploadedAt) - new Date(b.uploadedAt));
      break;
    case 'name-asc':
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
      break;
    case 'name-desc':
      list.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' }));
      break;
    case 'largest':
      list.sort((a, b) => b.size - a.size);
      break;
    case 'smallest':
      list.sort((a, b) => a.size - b.size);
      break;
    case 'newest':
    default:
      list.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));
      break;
  }
  return list;
}

function renderFilterPills() {
  const counts = { all: state.files.length };
  for (const file of state.files) {
    const cat = file.category || 'other';
    counts[cat] = (counts[cat] || 0) + 1;
  }

  // Always show "All" plus categories that actually have files (keeps bar clean)
  const visibleCategories = CATEGORY_ORDER.filter(
    (cat) => cat === 'all' || (counts[cat] || 0) > 0
  );

  // If selected category no longer has files after a refresh, reset to all
  if (state.category !== 'all' && !counts[state.category]) {
    state.category = 'all';
  }

  els.filterStrip.replaceChildren();
  if (state.files.length === 0) {
    els.filterStrip.hidden = true;
    return;
  }
  els.filterStrip.hidden = false;

  for (const cat of visibleCategories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-pill';
    btn.setAttribute('aria-pressed', String(state.category === cat));

    const label = document.createElement('span');
    label.textContent = CATEGORY_LABELS[cat] || cat;
    const count = document.createElement('span');
    count.className = 'filter-count';
    count.textContent = String(counts[cat] || 0);

    btn.appendChild(label);
    btn.appendChild(count);
    btn.addEventListener('click', () => {
      state.category = cat;
      render();
    });
    els.filterStrip.appendChild(btn);
  }
}

function renderRow(file) {
  const tr = document.createElement('tr');
  tr.className = 'file-row';

  const tdName = document.createElement('td');
  tdName.className = 'col-name-cell';
  tdName.appendChild(createFileIdentityElement(file));

  const tdSize = document.createElement('td');
  tdSize.className = 'cell-size';
  tdSize.textContent = formatBytes(file.size);

  const tdDate = document.createElement('td');
  tdDate.className = 'cell-date';
  tdDate.textContent = formatDateShort(file.uploadedAt);
  tdDate.title = formatDateFull(file.uploadedAt);

  const tdActions = document.createElement('td');
  tdActions.className = 'cell-actions';

  const group = document.createElement('div');
  group.className = 'action-group';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'btn btn-secondary btn-sm';
  copyBtn.dataset.label = 'Copy link';
  copyBtn.setAttribute('aria-label', `Copy direct download link for ${file.name}`);
  copyBtn.appendChild(ICONS.link());
  const copyLabel = document.createElement('span');
  copyLabel.textContent = 'Copy link';
  copyBtn.appendChild(copyLabel);
  wireCopyButton(copyBtn, file.downloadPath, file.name);

  const downloadLink = document.createElement('a');
  downloadLink.href = file.downloadPath;
  downloadLink.setAttribute('download', file.name);
  downloadLink.className = 'btn btn-primary btn-sm';
  downloadLink.setAttribute('aria-label', `Download ${file.name}`);
  downloadLink.appendChild(ICONS.download());
  const dlLabel = document.createElement('span');
  dlLabel.textContent = 'Download';
  downloadLink.appendChild(dlLabel);

  group.appendChild(copyBtn);
  group.appendChild(downloadLink);
  tdActions.appendChild(group);

  tr.appendChild(tdName);
  tr.appendChild(tdSize);
  tr.appendChild(tdDate);
  tr.appendChild(tdActions);
  return tr;
}

function render() {
  els.skeleton.hidden = !state.loading;
  els.errorBanner.hidden = !state.error;
  if (state.error) {
    els.errorText.textContent = state.error;
  }

  if (state.loading) {
    els.tableWrap.hidden = true;
    els.emptyState.hidden = true;
    els.filterStrip.hidden = true;
    els.statsText.textContent = 'Loading files…';
    return;
  }

  const totalCount = state.files.length;
  els.statsText.textContent =
    totalCount === 1
      ? `1 file · ${formatBytes(state.totalBytes)}`
      : `${totalCount} files · ${formatBytes(state.totalBytes)}`;

  renderFilterPills();

  if (state.error && totalCount === 0) {
    els.tableWrap.hidden = true;
    els.emptyState.hidden = true;
    return;
  }

  const filtered = getFilteredFiles();
  if (filtered.length === 0) {
    els.tableWrap.hidden = true;
    els.emptyState.hidden = false;
    els.emptyActions.replaceChildren();

    const isFiltered = state.search.trim().length > 0 || state.category !== 'all';
    if (isFiltered && totalCount > 0) {
      els.emptyTitle.textContent = 'No matching files';
      els.emptyDesc.textContent =
        'Try a different search term or reset your active category filter.';
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'btn btn-secondary btn-sm';
      resetBtn.textContent = 'Clear filters';
      resetBtn.addEventListener('click', () => {
        state.search = '';
        state.category = 'all';
        els.searchInput.value = '';
        updateSearchAffordances();
        render();
      });
      els.emptyActions.appendChild(resetBtn);
    } else {
      els.emptyTitle.textContent = 'No files shared yet';
      els.emptyDesc.textContent =
        'Files uploaded from the admin panel will appear here with direct download links.';
      const adminLink = document.createElement('a');
      adminLink.href = '/admin';
      adminLink.className = 'btn btn-secondary btn-sm';
      adminLink.textContent = 'Go to Admin →';
      els.emptyActions.appendChild(adminLink);
    }
    return;
  }

  els.emptyState.hidden = true;
  els.tableWrap.hidden = false;

  const fragment = document.createDocumentFragment();
  for (const file of filtered) {
    fragment.appendChild(renderRow(file));
  }
  els.tbody.replaceChildren(fragment);
}

async function loadFiles({ silent = false } = {}) {
  if (!silent) {
    state.loading = true;
    state.error = null;
    render();
  }

  try {
    const res = await fetch('/api/files', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to load files (HTTP ${res.status}).`);
    }
    state.files = Array.isArray(data.files) ? data.files : [];
    state.totalBytes = Number(data.totalBytes || 0);
    state.error = null;
  } catch (err) {
    state.error = err?.message || 'Could not load files. Please try again.';
  } finally {
    state.loading = false;
    render();
  }
}

function bindEvents() {
  els.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    updateSearchAffordances();
    render();
  });

  els.searchInput.addEventListener('focus', updateSearchAffordances);
  els.searchInput.addEventListener('blur', updateSearchAffordances);

  els.searchClear.addEventListener('click', () => {
    state.search = '';
    els.searchInput.value = '';
    updateSearchAffordances();
    render();
    els.searchInput.focus();
  });

  els.sortSelect.addEventListener('change', (e) => {
    state.sort = e.target.value;
    render();
  });

  els.retryBtn.addEventListener('click', () => loadFiles());
  els.refreshLink.addEventListener('click', () => loadFiles());

  // Press "/" anywhere outside inputs to jump straight to search
  document.addEventListener('keydown', (e) => {
    if (
      e.key === '/' &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
    ) {
      e.preventDefault();
      els.searchInput.focus();
    } else if (e.key === 'Escape' && document.activeElement === els.searchInput && state.search) {
      state.search = '';
      els.searchInput.value = '';
      updateSearchAffordances();
      render();
    }
  });
}

async function init() {
  bindEvents();
  updateSearchAffordances();

  // Apply custom site name if configured via SITE_NAME env var
  fetchPublicConfig().then((cfg) => {
    if (cfg?.siteName) {
      els.siteName.textContent = cfg.siteName;
      document.title = `${cfg.siteName} — Shared Files`;
    }
  });

  await loadFiles();
}

init();
