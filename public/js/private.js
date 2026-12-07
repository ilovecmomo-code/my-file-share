/**
 * Password-protected read-only Private Files page controller (/private).
 * Anyone with PRIVATE_PASSWORD (or an active Admin session) can browse,
 * search, copy password-gated /p/:key links, and download private files.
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
  showToast,
  wireCopyButton,
} from './format.js';

const params = new URLSearchParams(window.location.search);
const pendingDownloadKey = params.get('download') || '';

const state = {
  authenticated: false,
  role: null, // 'viewer' | 'admin' | null
  configured: true,
  storageMode: 'supabase',
  files: [],
  totalBytes: 0,
  search: '',
  category: 'all',
  sort: 'newest',
  loading: false,
  error: null,
  triggeredPendingDownload: false,
};

const els = {
  siteName: document.getElementById('site-name'),
  adminShortcut: document.getElementById('admin-shortcut'),
  logoutBtn: document.getElementById('logout-btn'),
  bootView: document.getElementById('boot-view'),
  loginView: document.getElementById('login-view'),
  filesView: document.getElementById('files-view'),

  pendingDownloadNote: document.getElementById('pending-download-note'),
  loginForm: document.getElementById('login-form'),
  passwordInput: document.getElementById('password-input'),
  togglePassword: document.getElementById('toggle-password'),
  loginError: document.getElementById('login-error'),
  loginSubmit: document.getElementById('login-submit'),
  disabledNote: document.getElementById('disabled-note'),
  loginDemoNote: document.getElementById('login-demo-note'),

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

function showView(mode) {
  els.bootView.hidden = mode !== 'boot';
  els.loginView.hidden = mode !== 'login';
  els.filesView.hidden = mode !== 'files';
  els.logoutBtn.hidden = !(mode === 'files' && state.role === 'viewer');
  els.adminShortcut.hidden = !(mode === 'files' && state.role === 'admin');

  if (mode === 'login') {
    els.disabledNote.hidden = state.configured;
    els.loginSubmit.disabled = !state.configured;
    els.passwordInput.disabled = !state.configured;
    els.loginDemoNote.hidden = !(state.storageMode === 'local' && state.configured);
    els.pendingDownloadNote.hidden = !(pendingDownloadKey && state.configured);
    if (state.configured) {
      window.setTimeout(() => els.passwordInput.focus(), 40);
    }
  }
}

function maybeTriggerPendingDownload() {
  if (!pendingDownloadKey || state.triggeredPendingDownload) return;
  // Basic flat key sanity check before navigating to relative /p/<key>
  if (
    pendingDownloadKey.includes('/') ||
    pendingDownloadKey.includes('\\') ||
    pendingDownloadKey.includes('..')
  ) {
    return;
  }
  state.triggeredPendingDownload = true;

  // Clean URL bar so refreshing doesn't re-download
  try {
    const clean = new URL(window.location.href);
    clean.searchParams.delete('download');
    window.history.replaceState({}, '', clean.pathname);
  } catch {
    // Ignore
  }

  const a = document.createElement('a');
  a.href = `/p/${encodeURIComponent(pendingDownloadKey)}`;
  a.setAttribute('download', '');
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('Starting your download…', 'success');
}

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
      list.sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
      );
      break;
    case 'name-desc':
      list.sort((a, b) =>
        b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: 'base' })
      );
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

  const visibleCategories = CATEGORY_ORDER.filter(
    (cat) => cat === 'all' || (counts[cat] || 0) > 0
  );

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
  copyBtn.setAttribute('aria-label', `Copy private download link for ${file.name}`);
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
      ? `1 private file · ${formatBytes(state.totalBytes)}`
      : `${totalCount} private files · ${formatBytes(state.totalBytes)}`;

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
      els.emptyTitle.textContent = 'No private files yet';
      els.emptyDesc.textContent =
        'Files uploaded to the Private folder in Admin will appear here.';
      if (state.role === 'admin') {
        const adminLink = document.createElement('a');
        adminLink.href = '/admin';
        adminLink.className = 'btn btn-secondary btn-sm';
        adminLink.textContent = 'Upload in Admin →';
        els.emptyActions.appendChild(adminLink);
      }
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

async function loadFiles() {
  state.loading = true;
  state.error = null;
  render();

  try {
    const res = await fetch('/api/private/files', { cache: 'no-store' });
    if (res.status === 401) {
      state.authenticated = false;
      state.role = null;
      showView('login');
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to load private files (HTTP ${res.status}).`);
    }
    state.files = Array.isArray(data.files) ? data.files : [];
    state.totalBytes = Number(data.totalBytes || 0);
    state.error = null;
  } catch (err) {
    state.error = err?.message || 'Could not load private files.';
  } finally {
    state.loading = false;
    render();
  }
}

async function checkSession() {
  try {
    const res = await fetch('/api/private/session', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      state.configured = Boolean(data.configured);
      if (data.authenticated) {
        state.authenticated = true;
        state.role = data.role || 'viewer';
        showView('files');
        await loadFiles();
        maybeTriggerPendingDownload();
        return;
      }
    }
  } catch {
    // Show login screen
  }
  state.authenticated = false;
  state.role = null;
  showView('login');
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const password = els.passwordInput.value;
  if (!password) {
    els.loginError.textContent = 'Please enter the access password.';
    els.loginError.hidden = false;
    els.passwordInput.focus();
    return;
  }

  els.loginError.hidden = true;
  els.loginSubmit.disabled = true;
  const spin = document.createElement('span');
  spin.className = 'spinner';
  els.loginSubmit.replaceChildren(spin, document.createTextNode(' Unlocking…'));

  try {
    const res = await fetch('/api/private/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      els.loginError.textContent = data.error || 'Incorrect password.';
      els.loginError.hidden = false;
      els.passwordInput.select();
      return;
    }

    els.passwordInput.value = '';
    state.authenticated = true;
    state.role = data.role || 'viewer';
    showView('files');
    showToast('Private section unlocked.', 'success');
    await loadFiles();
    maybeTriggerPendingDownload();
  } catch {
    els.loginError.textContent = 'Network error. Please try again.';
    els.loginError.hidden = false;
  } finally {
    els.loginSubmit.disabled = !state.configured;
    els.loginSubmit.textContent = 'Unlock Private Files';
  }
}

async function handleLogout() {
  els.logoutBtn.disabled = true;
  try {
    await fetch('/api/private/logout', { method: 'POST' });
  } catch {
    // Proceed anyway
  } finally {
    els.logoutBtn.disabled = false;
  }
  state.authenticated = false;
  state.role = null;
  state.files = [];
  showView('login');
  showToast('Private section locked.');
}

function bindEvents() {
  els.loginForm.addEventListener('submit', handleLoginSubmit);
  els.logoutBtn.addEventListener('click', handleLogout);

  els.togglePassword.addEventListener('click', () => {
    const showing = els.passwordInput.type === 'text';
    els.passwordInput.type = showing ? 'password' : 'text';
    els.togglePassword.setAttribute('aria-pressed', String(!showing));
    els.togglePassword.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });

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

  els.retryBtn.addEventListener('click', loadFiles);
  els.refreshLink.addEventListener('click', () => {
    if (state.authenticated) loadFiles();
  });

  document.addEventListener('keydown', (e) => {
    if (!state.authenticated) return;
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

  const cfg = await fetchPublicConfig();
  if (cfg) {
    state.storageMode = cfg.storageMode || 'supabase';
    if (cfg.siteName) {
      els.siteName.textContent = cfg.siteName;
      document.title = `Private Files — ${cfg.siteName}`;
    }
  }

  await checkSession();
}

init();
