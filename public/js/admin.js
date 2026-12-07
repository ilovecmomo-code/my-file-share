/**
 * Password-protected Admin page controller (/admin).
 * Handles cookie-based login, drag-and-drop direct signed uploads with
 * real-time XHR byte progress & cancellation, quota display, and deletion.
 */

import {
  ICONS,
  createFileIdentityElement,
  fetchPublicConfig,
  formatBytes,
  formatDateFull,
  formatDateShort,
  formatSpeed,
  showToast,
  wireCopyButton,
} from './format.js';
import {
  DEFAULT_CONFIG,
  buildAcceptAttribute,
  validateClientFile,
} from './rules.js';

const MAX_CONCURRENT_UPLOADS = 2;

const state = {
  config: { ...DEFAULT_CONFIG },
  authenticated: false,
  files: [],
  totalBytes: 0,
  search: '',
  loadingFiles: false,
  filesError: null,
  selectedKeys: new Set(),
  queue: [], // Upload task objects
  activeUploads: 0,
  dragDepth: 0,
  pendingDelete: null, // { keys: string[], label: string }
};

let nextTaskId = 1;

const els = {
  siteName: document.getElementById('site-name'),
  logoutBtn: document.getElementById('logout-btn'),
  bootView: document.getElementById('boot-view'),
  loginView: document.getElementById('login-view'),
  dashboardView: document.getElementById('dashboard-view'),
  loginForm: document.getElementById('login-form'),
  passwordInput: document.getElementById('password-input'),
  togglePassword: document.getElementById('toggle-password'),
  loginError: document.getElementById('login-error'),
  loginSubmit: document.getElementById('login-submit'),
  loginDemoNote: document.getElementById('login-demo-note'),
  demoBadge: document.getElementById('demo-badge'),

  quotaNumbers: document.getElementById('quota-numbers'),
  quotaBarWrap: document.getElementById('quota-bar-wrap'),
  quotaFill: document.getElementById('quota-fill'),
  quotaCount: document.getElementById('quota-count'),
  quotaRules: document.getElementById('quota-rules'),

  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('file-input'),
  dropzoneHint: document.getElementById('dropzone-hint'),
  allowedTags: document.getElementById('allowed-tags'),

  uploadQueue: document.getElementById('upload-queue'),
  queueTitle: document.getElementById('queue-title'),
  clearQueueBtn: document.getElementById('clear-queue-btn'),
  queueList: document.getElementById('queue-list'),

  adminSearch: document.getElementById('admin-search'),
  adminSearchClear: document.getElementById('admin-search-clear'),
  adminRefreshBtn: document.getElementById('admin-refresh-btn'),
  batchBar: document.getElementById('batch-bar'),
  batchCount: document.getElementById('batch-count'),
  batchClearBtn: document.getElementById('batch-clear-btn'),
  batchDeleteBtn: document.getElementById('batch-delete-btn'),
  adminErrorBanner: document.getElementById('admin-error-banner'),
  adminErrorText: document.getElementById('admin-error-text'),
  adminRetryBtn: document.getElementById('admin-retry-btn'),
  adminSkeleton: document.getElementById('admin-skeleton'),
  adminTableWrap: document.getElementById('admin-table-wrap'),
  selectAll: document.getElementById('select-all'),
  adminTbody: document.getElementById('admin-tbody'),
  adminEmpty: document.getElementById('admin-empty'),
  adminEmptyTitle: document.getElementById('admin-empty-title'),
  adminEmptyDesc: document.getElementById('admin-empty-desc'),

  deleteDialog: document.getElementById('delete-dialog'),
  deleteDialogTitle: document.getElementById('delete-dialog-title'),
  deleteDialogDesc: document.getElementById('delete-dialog-desc'),
  deleteDialogTarget: document.getElementById('delete-dialog-target'),
  deleteCancelBtn: document.getElementById('delete-cancel-btn'),
  deleteConfirmBtn: document.getElementById('delete-confirm-btn'),
};

/* ---------- Views & Config ---------- */

function showView(mode) {
  els.bootView.hidden = mode !== 'boot';
  els.loginView.hidden = mode !== 'login';
  els.dashboardView.hidden = mode !== 'dashboard';
  els.logoutBtn.hidden = mode !== 'dashboard';

  if (mode === 'login') {
    window.setTimeout(() => els.passwordInput.focus(), 40);
  }
}

function applyConfigUI() {
  const cfg = state.config;
  if (cfg.siteName) {
    els.siteName.textContent = cfg.siteName;
    document.title = `Admin — ${cfg.siteName}`;
  }

  const isLocal = cfg.storageMode === 'local';
  els.loginDemoNote.hidden = !isLocal;
  els.demoBadge.hidden = !isLocal;

  els.fileInput.setAttribute('accept', buildAcceptAttribute(cfg.allowedExtensions));
  els.dropzoneHint.textContent = `Up to ${cfg.maxFileSizeMb} MB per file · PDF, images, Office docs, text, CSV/JSON, archives, audio & video`;
  els.quotaRules.textContent = `Max ${cfg.maxFileSizeMb} MB per file · ${cfg.allowedExtensions.length} allowed types`;

  const frag = document.createDocumentFragment();
  for (const ext of cfg.allowedExtensions) {
    const tag = document.createElement('span');
    tag.className = 'ext-tag';
    tag.textContent = `.${ext}`;
    frag.appendChild(tag);
  }
  els.allowedTags.replaceChildren(frag);
}

function renderQuota() {
  const quotaBytes = state.config.storageQuotaBytes || DEFAULT_CONFIG.storageQuotaBytes;
  const pctRaw = quotaBytes > 0 ? (state.totalBytes / quotaBytes) * 100 : 0;
  const pctClamped = Math.min(100, Math.max(0, pctRaw));
  const pctDisplay = pctRaw > 0 && pctRaw < 0.1 ? '<0.1' : pctRaw.toFixed(1).replace(/\.0$/, '');

  els.quotaNumbers.textContent = `${formatBytes(state.totalBytes)} / ${formatBytes(quotaBytes)} (${pctDisplay}%)`;
  els.quotaBarWrap.setAttribute('aria-valuenow', String(Math.round(pctClamped)));
  els.quotaFill.style.width = `${pctClamped}%`;
  els.quotaFill.classList.toggle('is-warn', pctRaw >= 75 && pctRaw < 90);
  els.quotaFill.classList.toggle('is-high', pctRaw >= 90);

  const count = state.files.length;
  els.quotaCount.textContent = count === 1 ? '1 file uploaded' : `${count} files uploaded`;
}

function handleSessionExpired() {
  state.authenticated = false;
  state.selectedKeys.clear();
  showView('login');
  els.loginError.textContent = 'Your admin session expired. Please sign in again.';
  els.loginError.hidden = false;
  showToast('Session expired — please sign in again.', 'error');
}

/* ---------- Auth ---------- */

async function checkSession() {
  try {
    const res = await fetch('/api/session', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.authenticated) {
      state.authenticated = true;
      showView('dashboard');
      await loadFiles();
      return;
    }
  } catch {
    // Ignore and show login screen
  }
  state.authenticated = false;
  showView('login');
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const password = els.passwordInput.value;
  if (!password) {
    els.loginError.textContent = 'Please enter the admin password.';
    els.loginError.hidden = false;
    els.passwordInput.focus();
    return;
  }

  els.loginError.hidden = true;
  els.loginSubmit.disabled = true;
  const spin = document.createElement('span');
  spin.className = 'spinner';
  els.loginSubmit.replaceChildren(spin, document.createTextNode(' Signing in…'));

  try {
    const res = await fetch('/api/login', {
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
    showView('dashboard');
    showToast('Signed in to Admin.', 'success');
    await loadFiles();
  } catch {
    els.loginError.textContent = 'Network error. Please check your connection and try again.';
    els.loginError.hidden = false;
  } finally {
    els.loginSubmit.disabled = false;
    els.loginSubmit.textContent = 'Unlock Admin';
  }
}

async function handleLogout() {
  els.logoutBtn.disabled = true;
  try {
    await fetch('/api/logout', { method: 'POST' });
  } catch {
    // Proceed to clear client view either way
  } finally {
    els.logoutBtn.disabled = false;
  }
  // Abort any in-flight uploads on sign-out
  for (const task of state.queue) {
    if (task.xhr) task.xhr.abort();
  }
  state.queue = [];
  state.selectedKeys.clear();
  state.authenticated = false;
  renderQueue();
  showView('login');
  showToast('Signed out.');
}

/* ---------- Drag & Drop Upload Queue ---------- */

function enqueueFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  for (const file of files) {
    const check = validateClientFile(file, state.config);
    const task = {
      id: nextTaskId++,
      file,
      name: file.name,
      size: file.size,
      loaded: 0,
      percent: 0,
      speed: 0,
      status: check.ok ? 'queued' : 'error', // queued | preparing | uploading | done | error | canceled
      detail: check.ok ? 'Waiting in queue…' : check.reason,
      xhr: null,
      el: null,
    };
    state.queue.unshift(task);
  }

  renderQueue();
  pumpQueue();
}

function pumpQueue() {
  while (state.activeUploads < MAX_CONCURRENT_UPLOADS) {
    const next = [...state.queue].reverse().find((t) => t.status === 'queued');
    if (!next) break;
    startUploadTask(next);
  }
}

async function startUploadTask(task) {
  state.activeUploads++;
  task.status = 'preparing';
  task.detail = 'Validating & requesting upload URL…';
  updateTaskRow(task);
  updateQueueHeader();

  try {
    const res = await fetch('/api/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: task.file.name,
        size: task.file.size,
        type: task.file.type || '',
      }),
    });

    if (res.status === 401) {
      task.status = 'error';
      task.detail = 'Session expired.';
      updateTaskRow(task);
      handleSessionExpired();
      return;
    }

    const signed = await res.json().catch(() => ({}));
    if (!res.ok || !signed.uploadUrl) {
      throw new Error(signed.error || `Server rejected file (HTTP ${res.status}).`);
    }

    // Check if user canceled during preparation
    if (task.status === 'canceled') return;

    await uploadViaXhr(task, signed.uploadUrl, signed.contentType || task.file.type || 'application/octet-stream');

    task.status = 'done';
    task.percent = 100;
    task.loaded = task.size;
    task.detail = `${formatBytes(task.size)} uploaded`;
    task.xhr = null;
    updateTaskRow(task);
    showToast(`Uploaded ${signed.name || task.name}`, 'success');
    await loadFiles({ silent: true });
  } catch (err) {
    task.xhr = null;
    if (task.status === 'canceled') {
      task.detail = 'Canceled by user.';
    } else {
      task.status = 'error';
      task.detail = err?.message || 'Upload failed.';
    }
    updateTaskRow(task);
  } finally {
    state.activeUploads = Math.max(0, state.activeUploads - 1);
    updateQueueHeader();
    pumpQueue();
  }
}

function uploadViaXhr(task, uploadUrl, contentType) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    task.xhr = xhr;
    task.status = 'uploading';
    task.loaded = 0;
    task.percent = 0;
    task.detail = `0 B / ${formatBytes(task.size)}`;
    updateTaskRow(task);

    const startTime = performance.now();
    let lastLoaded = 0;
    let lastTime = startTime;

    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      if (dt >= 0.15) {
        const instSpeed = (event.loaded - lastLoaded) / dt;
        task.speed = task.speed > 0 ? task.speed * 0.55 + instSpeed * 0.45 : instSpeed;
        lastLoaded = event.loaded;
        lastTime = now;
      }

      task.loaded = event.loaded;
      task.percent = Math.min(99, Math.round((event.loaded / event.total) * 100));
      const speedText = task.speed > 0 ? ` · ${formatSpeed(task.speed)}` : '';
      task.detail = `${formatBytes(event.loaded)} / ${formatBytes(event.total)}${speedText}`;
      updateTaskRow(task);
    });

    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      let message = `Storage upload failed (HTTP ${xhr.status}).`;
      try {
        const parsed = JSON.parse(xhr.responseText);
        if (parsed?.message || parsed?.error) {
          message = parsed.message || parsed.error;
        }
      } catch {
        // Ignore non-JSON error body
      }
      reject(new Error(message));
    });

    xhr.addEventListener('error', () => {
      reject(new Error('Network error while uploading directly to storage.'));
    });

    xhr.addEventListener('abort', () => {
      task.status = 'canceled';
      reject(new Error('Canceled'));
    });

    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);
    xhr.send(task.file);
  });
}

function updateQueueHeader() {
  const active = state.queue.filter((t) =>
    ['queued', 'preparing', 'uploading'].includes(t.status)
  ).length;
  const done = state.queue.filter((t) => t.status === 'done').length;

  els.queueTitle.textContent =
    active > 0
      ? `Uploading (${active} remaining${done > 0 ? `, ${done} done` : ''})`
      : `Upload Queue (${state.queue.length})`;

  const hasFinished = state.queue.some((t) =>
    ['done', 'error', 'canceled'].includes(t.status)
  );
  els.clearQueueBtn.hidden = !hasFinished;
}

function createTaskRow(task) {
  const item = document.createElement('div');
  item.className = 'queue-item';
  item.dataset.taskId = String(task.id);

  const top = document.createElement('div');
  top.className = 'queue-item-top';

  const nameEl = document.createElement('span');
  nameEl.className = 'queue-file-name';
  nameEl.textContent = task.name;
  nameEl.title = task.name;

  const statusRow = document.createElement('div');
  statusRow.className = 'queue-status-row';

  const statusEl = document.createElement('span');
  statusEl.className = 'queue-status';

  const actionBtn = document.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'btn btn-ghost btn-sm';
  actionBtn.style.height = '24px';
  actionBtn.style.padding = '0 7px';
  actionBtn.style.fontSize = '11.5px';

  actionBtn.addEventListener('click', () => {
    if (task.status === 'queued') {
      task.status = 'canceled';
      task.detail = 'Canceled.';
      updateTaskRow(task);
      updateQueueHeader();
    } else if (task.status === 'preparing' || task.status === 'uploading') {
      task.status = 'canceled';
      if (task.xhr) task.xhr.abort();
      else {
        task.detail = 'Canceled.';
        updateTaskRow(task);
        updateQueueHeader();
      }
    } else if (task.status === 'error' || task.status === 'canceled') {
      const check = validateClientFile(task.file, state.config);
      if (check.ok) {
        task.status = 'queued';
        task.percent = 0;
        task.loaded = 0;
        task.speed = 0;
        task.detail = 'Waiting in queue…';
        updateTaskRow(task);
        updateQueueHeader();
        pumpQueue();
      } else {
        removeTask(task.id);
      }
    } else {
      removeTask(task.id);
    }
  });

  statusRow.appendChild(statusEl);
  statusRow.appendChild(actionBtn);
  top.appendChild(nameEl);
  top.appendChild(statusRow);

  const track = document.createElement('div');
  track.className = 'progress-track';
  const bar = document.createElement('div');
  bar.className = 'progress-bar';
  track.appendChild(bar);

  const detail = document.createElement('div');
  detail.className = 'queue-detail';

  item.appendChild(top);
  item.appendChild(track);
  item.appendChild(detail);

  task.el = { item, statusEl, actionBtn, bar, detail };
  updateTaskRow(task);
  return item;
}

function updateTaskRow(task) {
  if (!task.el) return;
  const { item, statusEl, actionBtn, bar, detail } = task.el;

  item.classList.toggle('is-done', task.status === 'done');
  item.classList.toggle('is-error', task.status === 'error');
  statusEl.classList.toggle('is-done', task.status === 'done');
  statusEl.classList.toggle('is-error', task.status === 'error');

  bar.style.width = `${task.status === 'error' ? 100 : task.percent}%`;
  detail.textContent = task.detail;

  switch (task.status) {
    case 'queued':
      statusEl.textContent = 'Queued';
      actionBtn.textContent = 'Cancel';
      break;
    case 'preparing':
      statusEl.textContent = 'Preparing…';
      actionBtn.textContent = 'Cancel';
      break;
    case 'uploading':
      statusEl.textContent = `${task.percent}%`;
      actionBtn.textContent = 'Cancel';
      break;
    case 'done':
      statusEl.textContent = 'Done';
      actionBtn.textContent = 'Dismiss';
      break;
    case 'canceled':
      statusEl.textContent = 'Canceled';
      actionBtn.textContent = 'Retry';
      break;
    case 'error': {
      statusEl.textContent = 'Failed';
      const retryable = validateClientFile(task.file, state.config).ok;
      actionBtn.textContent = retryable ? 'Retry' : 'Dismiss';
      break;
    }
  }
}

function removeTask(taskId) {
  state.queue = state.queue.filter((t) => t.id !== taskId);
  renderQueue();
}

function renderQueue() {
  if (state.queue.length === 0) {
    els.uploadQueue.hidden = true;
    els.queueList.replaceChildren();
    return;
  }
  els.uploadQueue.hidden = false;
  updateQueueHeader();

  const frag = document.createDocumentFragment();
  for (const task of state.queue) {
    if (task.el?.item) {
      updateTaskRow(task);
      frag.appendChild(task.el.item);
    } else {
      frag.appendChild(createTaskRow(task));
    }
  }
  els.queueList.replaceChildren(frag);
}

/* ---------- File Table & Deletion ---------- */

function getVisibleFiles() {
  const q = state.search.trim().toLowerCase();
  if (!q) return state.files;
  return state.files.filter(
    (f) => f.name.toLowerCase().includes(q) || f.ext.toLowerCase().includes(q)
  );
}

function updateBatchBar() {
  const selectedCount = state.selectedKeys.size;
  els.batchBar.hidden = selectedCount === 0;
  els.batchCount.textContent =
    selectedCount === 1 ? '1 file selected' : `${selectedCount} files selected`;

  const visible = getVisibleFiles();
  if (visible.length === 0) {
    els.selectAll.checked = false;
    els.selectAll.indeterminate = false;
    return;
  }
  const visibleSelected = visible.filter((f) => state.selectedKeys.has(f.key)).length;
  els.selectAll.checked = visibleSelected === visible.length;
  els.selectAll.indeterminate = visibleSelected > 0 && visibleSelected < visible.length;
}

function renderAdminRow(file) {
  const tr = document.createElement('tr');
  const isSelected = state.selectedKeys.has(file.key);
  tr.className = `file-row has-check${isSelected ? ' is-selected' : ''}`;

  const tdCheck = document.createElement('td');
  tdCheck.className = 'col-check';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'file-checkbox';
  cb.checked = isSelected;
  cb.setAttribute('aria-label', `Select ${file.name}`);
  cb.addEventListener('change', () => {
    if (cb.checked) state.selectedKeys.add(file.key);
    else state.selectedKeys.delete(file.key);
    tr.classList.toggle('is-selected', cb.checked);
    updateBatchBar();
  });
  tdCheck.appendChild(cb);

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
  copyBtn.setAttribute('aria-label', `Copy direct link for ${file.name}`);
  copyBtn.appendChild(ICONS.link());
  const copyText = document.createElement('span');
  copyText.textContent = 'Copy link';
  copyBtn.appendChild(copyText);
  wireCopyButton(copyBtn, file.downloadPath, file.name);

  const dlLink = document.createElement('a');
  dlLink.href = file.downloadPath;
  dlLink.setAttribute('download', file.name);
  dlLink.className = 'btn btn-secondary btn-sm btn-icon-only';
  dlLink.title = `Download ${file.name}`;
  dlLink.setAttribute('aria-label', `Download ${file.name}`);
  dlLink.appendChild(ICONS.download());

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn-danger-ghost btn-sm btn-icon-only';
  delBtn.title = `Delete ${file.name}`;
  delBtn.setAttribute('aria-label', `Delete ${file.name}`);
  delBtn.appendChild(ICONS.trash());
  delBtn.addEventListener('click', () => {
    openDeleteDialog([file.key], `${file.name} (${formatBytes(file.size)})`);
  });

  group.appendChild(copyBtn);
  group.appendChild(dlLink);
  group.appendChild(delBtn);
  tdActions.appendChild(group);

  tr.appendChild(tdCheck);
  tr.appendChild(tdName);
  tr.appendChild(tdSize);
  tr.appendChild(tdDate);
  tr.appendChild(tdActions);
  return tr;
}

function renderFiles() {
  renderQuota();

  els.adminSkeleton.hidden = !state.loadingFiles;
  els.adminErrorBanner.hidden = !state.filesError;
  if (state.filesError) {
    els.adminErrorText.textContent = state.filesError;
  }

  if (state.loadingFiles) {
    els.adminTableWrap.hidden = true;
    els.adminEmpty.hidden = true;
    els.batchBar.hidden = true;
    return;
  }

  // Drop stale selections
  const validKeys = new Set(state.files.map((f) => f.key));
  for (const k of [...state.selectedKeys]) {
    if (!validKeys.has(k)) state.selectedKeys.delete(k);
  }
  updateBatchBar();

  const visible = getVisibleFiles();
  if (visible.length === 0) {
    els.adminTableWrap.hidden = true;
    els.adminEmpty.hidden = false;
    if (state.search.trim() && state.files.length > 0) {
      els.adminEmptyTitle.textContent = 'No matching files';
      els.adminEmptyDesc.textContent = 'Clear the filter box to see all uploaded files.';
    } else {
      els.adminEmptyTitle.textContent = 'No files uploaded yet';
      els.adminEmptyDesc.textContent =
        'Drop one or more files into the upload box above to get started.';
    }
    return;
  }

  els.adminEmpty.hidden = true;
  els.adminTableWrap.hidden = false;

  const frag = document.createDocumentFragment();
  for (const file of visible) {
    frag.appendChild(renderAdminRow(file));
  }
  els.adminTbody.replaceChildren(frag);
}

async function loadFiles({ silent = false } = {}) {
  if (!silent) {
    state.loadingFiles = true;
    state.filesError = null;
    renderFiles();
  }

  try {
    const res = await fetch('/api/files', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Failed to fetch files (HTTP ${res.status}).`);
    }
    state.files = Array.isArray(data.files) ? data.files : [];
    state.totalBytes = Number(data.totalBytes || 0);
    if (Number.isFinite(Number(data.quotaBytes)) && data.quotaBytes > 0) {
      state.config.storageQuotaBytes = Number(data.quotaBytes);
    }
    state.filesError = null;
  } catch (err) {
    state.filesError = err?.message || 'Could not load uploaded files.';
  } finally {
    state.loadingFiles = false;
    renderFiles();
  }
}

function openDeleteDialog(keys, label) {
  state.pendingDelete = { keys, label };
  const isBatch = keys.length > 1;
  els.deleteDialogTitle.textContent = isBatch
    ? `Delete ${keys.length} files?`
    : 'Delete file?';
  els.deleteDialogDesc.textContent = isBatch
    ? 'These files will be permanently removed from storage. Their direct download links will stop working immediately.'
    : 'This permanently removes the file from storage. Anyone with its direct link will no longer be able to download it.';
  els.deleteDialogTarget.textContent = label;
  els.deleteConfirmBtn.disabled = false;
  els.deleteConfirmBtn.textContent = isBatch
    ? `Delete ${keys.length} files`
    : 'Delete permanently';

  if (typeof els.deleteDialog.showModal === 'function') {
    els.deleteDialog.showModal();
  } else {
    // Graceful fallback for very old browsers without <dialog>
    if (window.confirm(`${els.deleteDialogTitle.textContent}\n\n${label}`)) {
      confirmDelete();
    }
  }
}

async function confirmDelete() {
  if (!state.pendingDelete) return;
  const { keys } = state.pendingDelete;

  els.deleteConfirmBtn.disabled = true;
  els.deleteCancelBtn.disabled = true;
  const spin = document.createElement('span');
  spin.className = 'spinner';
  els.deleteConfirmBtn.replaceChildren(spin, document.createTextNode(' Deleting…'));

  try {
    let res;
    if (keys.length === 1) {
      res = await fetch(`/api/files/${encodeURIComponent(keys[0])}`, {
        method: 'DELETE',
      });
    } else {
      res = await fetch('/api/files', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys }),
      });
    }

    if (res.status === 401) {
      if (els.deleteDialog.open) els.deleteDialog.close();
      handleSessionExpired();
      return;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Delete failed (HTTP ${res.status}).`);
    }

    for (const k of keys) state.selectedKeys.delete(k);
    if (els.deleteDialog.open) els.deleteDialog.close();
    showToast(
      keys.length === 1 ? 'File deleted.' : `Deleted ${keys.length} files.`,
      'success'
    );
    await loadFiles({ silent: true });
  } catch (err) {
    showToast(err?.message || 'Could not delete file.', 'error', 4000);
  } finally {
    state.pendingDelete = null;
    els.deleteConfirmBtn.disabled = false;
    els.deleteCancelBtn.disabled = false;
  }
}

/* ---------- Events ---------- */

function bindEvents() {
  els.loginForm.addEventListener('submit', handleLoginSubmit);
  els.logoutBtn.addEventListener('click', handleLogout);

  els.togglePassword.addEventListener('click', () => {
    const showing = els.passwordInput.type === 'text';
    els.passwordInput.type = showing ? 'password' : 'text';
    els.togglePassword.setAttribute('aria-pressed', String(!showing));
    els.togglePassword.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });

  // Dropzone click & keyboard trigger
  els.dropzone.addEventListener('click', (e) => {
    if (e.target !== els.fileInput) {
      els.fileInput.click();
    }
  });
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileInput.click();
    }
  });

  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      enqueueFiles(e.target.files);
      e.target.value = '';
    }
  });

  // Prevent browser from opening dropped files if dropped near the zone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    if (!els.dropzone.contains(e.target)) {
      e.preventDefault();
    }
  });

  els.dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    state.dragDepth++;
    els.dropzone.classList.add('is-dragging');
  });

  els.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  els.dropzone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) {
      els.dropzone.classList.remove('is-dragging');
    }
  });

  els.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    state.dragDepth = 0;
    els.dropzone.classList.remove('is-dragging');
    if (e.dataTransfer?.files?.length) {
      enqueueFiles(e.dataTransfer.files);
    }
  });

  els.clearQueueBtn.addEventListener('click', () => {
    state.queue = state.queue.filter((t) =>
      ['queued', 'preparing', 'uploading'].includes(t.status)
    );
    renderQueue();
  });

  els.adminSearch.addEventListener('input', (e) => {
    state.search = e.target.value;
    els.adminSearchClear.hidden = state.search.length === 0;
    renderFiles();
  });

  els.adminSearchClear.addEventListener('click', () => {
    state.search = '';
    els.adminSearch.value = '';
    els.adminSearchClear.hidden = true;
    renderFiles();
    els.adminSearch.focus();
  });

  els.adminRefreshBtn.addEventListener('click', () => loadFiles());
  els.adminRetryBtn.addEventListener('click', () => loadFiles());

  els.selectAll.addEventListener('change', () => {
    const visible = getVisibleFiles();
    if (els.selectAll.checked) {
      for (const f of visible) state.selectedKeys.add(f.key);
    } else {
      for (const f of visible) state.selectedKeys.delete(f.key);
    }
    renderFiles();
  });

  els.batchClearBtn.addEventListener('click', () => {
    state.selectedKeys.clear();
    renderFiles();
  });

  els.batchDeleteBtn.addEventListener('click', () => {
    const keys = [...state.selectedKeys];
    if (keys.length === 0) return;
    const totalSel = state.files
      .filter((f) => state.selectedKeys.has(f.key))
      .reduce((sum, f) => sum + f.size, 0);
    openDeleteDialog(
      keys,
      `${keys.length} selected files (${formatBytes(totalSel)} total)`
    );
  });

  els.deleteCancelBtn.addEventListener('click', () => {
    state.pendingDelete = null;
    if (els.deleteDialog.open) els.deleteDialog.close();
  });

  els.deleteConfirmBtn.addEventListener('click', confirmDelete);

  // Close modal when clicking backdrop
  els.deleteDialog.addEventListener('click', (e) => {
    if (e.target === els.deleteDialog && !els.deleteConfirmBtn.disabled) {
      state.pendingDelete = null;
      els.deleteDialog.close();
    }
  });
}

async function init() {
  bindEvents();
  const cfg = await fetchPublicConfig();
  if (cfg) {
    state.config = { ...DEFAULT_CONFIG, ...cfg };
  }
  applyConfigUI();
  await checkSession();
}

init();
