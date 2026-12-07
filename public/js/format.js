/**
 * Shared client-side formatting, badge helpers, clipboard copy, and toasts.
 * All dynamic text is inserted via textContent to avoid XSS.
 */

export const CATEGORY_LABELS = {
  all: 'All',
  documents: 'Documents',
  images: 'Images',
  data: 'Data',
  archives: 'Archives',
  media: 'Media',
  other: 'Other',
};

export const CATEGORY_ORDER = [
  'all',
  'documents',
  'images',
  'data',
  'archives',
  'media',
  'other',
];

export function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  const num = value / Math.pow(1024, exp);
  const formatted = exp === 0 ? String(Math.round(num)) : num >= 100 ? num.toFixed(0) : num >= 10 ? num.toFixed(1) : num.toFixed(2);
  return `${formatted.replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')} ${units[exp]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDateShort(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';

  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    return `Today, ${date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    })}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();

  if (isYesterday) {
    return 'Yesterday';
  }

  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}

export function formatDateFull(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function getBadgeClass(file) {
  const ext = String(file.ext || '').toLowerCase();
  if (ext === 'pdf') return 'badge-pdf';
  const cat = String(file.category || 'other').toLowerCase();
  if (['documents', 'images', 'data', 'archives', 'media'].includes(cat)) {
    return `badge-${cat}`;
  }
  return 'badge-other';
}

export function getBadgeLabel(file) {
  const ext = String(file.ext || '').toUpperCase();
  if (!ext) return 'FILE';
  return ext.slice(0, 4);
}

/**
 * Splits "Quarterly-Report.pdf" into { stem: "Quarterly-Report", dotExt: ".pdf" }
 */
export function splitFilename(name) {
  const str = String(name || '');
  const idx = str.lastIndexOf('.');
  if (idx <= 0 || idx === str.length - 1) {
    return { stem: str, dotExt: '' };
  }
  return { stem: str.slice(0, idx), dotExt: str.slice(idx) };
}

export function createFileIdentityElement(file, { showVisibility = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'file-identity';

  const badge = document.createElement('span');
  badge.className = `file-badge ${getBadgeClass(file)}`;
  badge.textContent = getBadgeLabel(file);
  badge.setAttribute('aria-hidden', 'true');

  const nameWrap = document.createElement('div');
  nameWrap.className = 'file-name-wrap';

  const nameLine = document.createElement('div');
  nameLine.className = 'file-name-line';

  const nameEl = document.createElement('span');
  nameEl.className = 'file-name';
  nameEl.title = file.name;

  const { stem, dotExt } = splitFilename(file.name);
  nameEl.appendChild(document.createTextNode(stem));
  if (dotExt) {
    const extSpan = document.createElement('span');
    extSpan.className = 'file-ext-muted';
    extSpan.textContent = dotExt;
    nameEl.appendChild(extSpan);
  }
  nameLine.appendChild(nameEl);

  if (showVisibility && file.visibility === 'private') {
    const chip = document.createElement('span');
    chip.className = 'vis-chip vis-chip-private';
    chip.title = 'Password-protected (/private)';
    chip.appendChild(
      createSvgIcon(
        [
          { tag: 'rect', attrs: { x: '3', y: '11', width: '18', height: '11', rx: '2', ry: '2' } },
          { tag: 'path', attrs: { d: 'M7 11V7a5 5 0 0 1 10 0v4' } },
        ],
        10
      )
    );
    chip.appendChild(document.createTextNode('Private'));
    nameLine.appendChild(chip);
  }

  const mobileMeta = document.createElement('div');
  mobileMeta.className = 'file-meta-mobile';
  mobileMeta.textContent = `${formatBytes(file.size)} · ${formatDateShort(file.uploadedAt)}`;

  nameWrap.appendChild(nameLine);
  nameWrap.appendChild(mobileMeta);
  wrap.appendChild(badge);
  wrap.appendChild(nameWrap);
  return wrap;
}

export function buildAbsoluteDownloadUrl(downloadPath) {
  return new URL(downloadPath, window.location.origin).href;
}

export async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function createSvgIcon(paths, size = 15) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  for (const def of paths) {
    const el = document.createElementNS(svgNS, def.tag);
    for (const [k, v] of Object.entries(def.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

export const ICONS = {
  download: () =>
    createSvgIcon([
      { tag: 'path', attrs: { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' } },
      { tag: 'polyline', attrs: { points: '7 10 12 15 17 10' } },
      { tag: 'line', attrs: { x1: '12', y1: '15', x2: '12', y2: '3' } },
    ]),
  link: () =>
    createSvgIcon([
      { tag: 'path', attrs: { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' } },
      { tag: 'path', attrs: { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' } },
    ]),
  check: () =>
    createSvgIcon([{ tag: 'polyline', attrs: { points: '20 6 9 17 4 12' } }]),
  trash: () =>
    createSvgIcon([
      { tag: 'polyline', attrs: { points: '3 6 5 6 21 6' } },
      { tag: 'path', attrs: { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' } },
    ]),
  alert: () =>
    createSvgIcon([
      { tag: 'circle', attrs: { cx: '12', cy: '12', r: '10' } },
      { tag: 'line', attrs: { x1: '12', y1: '8', x2: '12', y2: '12' } },
      { tag: 'line', attrs: { x1: '12', y1: '16', x2: '12.01', y2: '16' } },
    ]),
};

export function showToast(message, variant = 'default', durationMs = 2800) {
  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = `toast${variant !== 'default' ? ` is-${variant}` : ''}`;

  if (variant === 'success') {
    toast.appendChild(ICONS.check());
  } else if (variant === 'error') {
    toast.appendChild(ICONS.alert());
  }

  const label = document.createElement('span');
  label.textContent = message;
  toast.appendChild(label);
  region.appendChild(toast);

  // Limit stacked toasts so mobile stays clean
  while (region.children.length > 3) {
    region.removeChild(region.firstElementChild);
  }

  window.setTimeout(() => {
    toast.style.transition = 'opacity 160ms ease, transform 160ms ease';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(4px)';
    window.setTimeout(() => toast.remove(), 180);
  }, durationMs);
}

export function wireCopyButton(button, downloadPath, fileName) {
  let resetTimer = null;
  button.addEventListener('click', async () => {
    const fullUrl = buildAbsoluteDownloadUrl(downloadPath);
    const copied = await copyTextToClipboard(fullUrl);
    if (!copied) {
      showToast('Could not copy automatically. Right-click Download to copy link.', 'error', 4000);
      return;
    }

    const originalText = button.dataset.label || 'Copy link';
    button.classList.add('btn-copied');
    button.replaceChildren(ICONS.check());
    if (!button.classList.contains('btn-icon-only')) {
      const span = document.createElement('span');
      span.textContent = 'Copied';
      button.appendChild(span);
    }

    showToast(`Copied direct link for ${fileName}`, 'success');

    if (resetTimer) window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => {
      button.classList.remove('btn-copied');
      button.replaceChildren(ICONS.link());
      if (!button.classList.contains('btn-icon-only')) {
        const span = document.createElement('span');
        span.textContent = originalText;
        button.appendChild(span);
      }
    }, 1800);
  });
}

export async function fetchPublicConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
