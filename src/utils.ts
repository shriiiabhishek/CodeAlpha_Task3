export function escapeHtml(raw: unknown): string {
  const s = raw === null || raw === undefined ? '' : String(raw);
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function getInitials(name: string): string {
  const parts = String(name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function priorityClass(priority: string): string {
  if (priority === 'Urgent') return 'tf-state-text-danger';
  if (priority === 'High') return 'tf-state-text-warning';
  if (priority === 'Medium') return 'text-primary fw-semibold';
  return 'tf-state-text-muted';
}

export function statusClass(status: string): string {
  if (status === 'Done' || status === 'Completed') return 'tf-state-text-success';
  if (status === 'In Review' || status === 'On Hold') return 'tf-state-text-warning';
  if (status === 'In Progress' || status === 'Active') return 'text-primary fw-semibold';
  return 'tf-state-text-muted';
}

export function showToast(message: string, variant: 'success' | 'danger' | 'info' = 'info') {
  const container = document.getElementById('tf-toast-container');
  if (!container) return;

  const bgClass =
    variant === 'success'
      ? 'text-bg-success'
      : variant === 'danger'
        ? 'text-bg-danger'
        : 'text-bg-dark';

  const el = document.createElement('div');
  el.className = `toast align-items-center ${bgClass} border-0 show`;
  el.setAttribute('role', 'alert');
  el.innerHTML = `
    <div class="d-flex">
      <div class="toast-body">${escapeHtml(message)}</div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" aria-label="Close"></button>
    </div>
  `;
  el.querySelector('button')?.addEventListener('click', () => el.remove());
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}
