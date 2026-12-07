import 'bootstrap/dist/css/bootstrap.min.css';
import 'bootstrap-icons/font/bootstrap-icons.css';
import * as bootstrap from 'bootstrap';
import './index.css';

import { apiRequest, setInMemoryToken, socketClient } from './api.ts';
import { destroyDashboardCharts, renderDashboardCharts } from './charts.ts';
import type { LangCode } from './i18n.ts';
import { LANGUAGES, t, translatePriority, translateRole, translateStatus } from './i18n.ts';
import { escapeHtml, formatDateTime, getInitials, priorityClass, showToast, statusClass } from './utils.ts';

interface User {
  id: number;
  username: string;
  email: string;
  full_name: string;
  role: 'admin' | 'project_manager' | 'team_member';
  preferred_language: LangCode;
  avatar_color: string;
  bio: string;
  job_title: string;
  phone: string;
}

interface Project {
  id: number;
  title: string;
  description: string;
  start_date: string | null;
  due_date: string | null;
  status: string;
  manager_id: number;
  manager_name: string;
  manager_username: string;
  manager_color: string;
  member_count?: number;
  task_count?: number;
  done_count?: number;
  progress?: number;
  can_manage?: boolean;
}

interface Task {
  id: number;
  project_id: number;
  project_title?: string;
  title: string;
  description: string;
  assigned_to: number | null;
  assignee_name: string | null;
  assignee_username: string | null;
  assignee_color: string | null;
  priority: string;
  status: string;
  start_date: string | null;
  due_date: string | null;
  comment_count: number;
  created_at: string;
}

interface ProjectMember {
  id: number;
  username: string;
  email: string;
  full_name: string;
  role: string;
  project_role: string;
  avatar_color: string;
  job_title: string;
  assigned_tasks: number;
  completed_tasks: number;
  pending_tasks: number;
}

interface CommentItem {
  id: number;
  task_id: number;
  author_id: number;
  author_name: string;
  author_username: string;
  author_color: string;
  content: string;
  created_at: string;
  updated_at: string;
}

interface ActivityItem {
  id: number;
  project_id: number;
  project_title?: string;
  actor_name: string | null;
  actor_username: string | null;
  action: string;
  details: string;
  created_at: string;
}

interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  project_id: number | null;
  task_id: number | null;
  is_read: number;
  created_at: string;
}

type ActiveView = 'dashboard' | 'projects' | 'project_detail' | 'tasks' | 'team' | 'notifications' | 'profile';
type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

const state: {
  user: User | null;
  lang: LangCode;
  view: ActiveView;
  authMode: AuthMode;
  wsConnected: boolean;
  notifications: NotificationItem[];
  unreadCount: number;
  selectedProjectId: number | null;
  projectTab: 'kanban' | 'list' | 'members' | 'activity';
  projectDetail: {
    project: Project | null;
    members: ProjectMember[];
    tasks: Task[];
    activities: ActivityItem[];
  };
  projectFilters: { q: string; status: string; sort: string; page: number };
  taskFilters: {
    q: string;
    project_id: string;
    status: string;
    priority: string;
    deadline: string;
    assigned_to: string;
    sort: string;
    page: number;
  };
  teamSearch: string;
  globalSearch: string;
  activeTaskId: number | null;
  editingCommentId: number | null;
} = {
  user: null,
  lang: (localStorage.getItem('taskflow_lang') as LangCode) || 'en',
  view: 'dashboard',
  authMode: 'login',
  wsConnected: false,
  notifications: [],
  unreadCount: 0,
  selectedProjectId: null,
  projectTab: 'kanban',
  projectDetail: { project: null, members: [], tasks: [], activities: [] },
  projectFilters: { q: '', status: '', sort: 'updated_at', page: 1 },
  taskFilters: {
    q: '',
    project_id: '',
    status: '',
    priority: '',
    deadline: '',
    assigned_to: '',
    sort: 'due_date',
    page: 1,
  },
  teamSearch: '',
  globalSearch: '',
  activeTaskId: null,
  editingCommentId: null,
};

const appRoot = document.getElementById('app')!;

function confirmDialog(title: string, body: string): Promise<boolean> {
  return new Promise((resolve) => {
    const modalEl = document.getElementById('tf-confirm-modal');
    if (!modalEl) {
      resolve(false);
      return;
    }
    modalEl.querySelector('.modal-title')!.textContent = title;
    modalEl.querySelector('.modal-body')!.textContent = body;
    const okBtn = modalEl.querySelector('#tf-confirm-ok') as HTMLButtonElement;
    const cancelBtn = modalEl.querySelector('#tf-confirm-cancel') as HTMLButtonElement;
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);

    let settled = false;
    const cleanup = () => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      modalEl.removeEventListener('hidden.bs.modal', onHide);
    };
    const onOk = () => {
      settled = true;
      cleanup();
      modal.hide();
      resolve(true);
    };
    const onCancel = () => {
      settled = true;
      cleanup();
      modal.hide();
      resolve(false);
    };
    const onHide = () => {
      if (!settled) {
        cleanup();
        resolve(false);
      }
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modalEl.addEventListener('hidden.bs.modal', onHide);
    modal.show();
  });
}

function renderGlobalChromeContainers() {
  if (!document.getElementById('tf-toast-container')) {
    const toastWrap = document.createElement('div');
    toastWrap.id = 'tf-toast-container';
    toastWrap.className = 'toast-container position-fixed bottom-0 end-0 p-3';
    toastWrap.style.zIndex = '1100';
    document.body.appendChild(toastWrap);
  }
  if (!document.getElementById('tf-confirm-modal')) {
    const modalWrap = document.createElement('div');
    modalWrap.innerHTML = `
      <div class="modal fade" id="tf-confirm-modal" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-dialog-centered">
          <div class="modal-content">
            <div class="modal-header">
              <h5 class="modal-title">Confirm Action</h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
            </div>
            <div class="modal-body text-secondary"></div>
            <div class="modal-footer">
              <button type="button" id="tf-confirm-cancel" class="btn btn-outline-secondary btn-sm">${escapeHtml(t(state.lang, 'cancel'))}</button>
              <button type="button" id="tf-confirm-ok" class="btn btn-danger btn-sm">${escapeHtml(t(state.lang, 'delete'))}</button>
            </div>
          </div>
        </div>
      </div>
      <div class="modal fade" id="tf-dynamic-modal" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-lg modal-dialog-scrollable">
          <div class="modal-content" id="tf-dynamic-modal-content"></div>
        </div>
      </div>
    `;
    document.body.appendChild(modalWrap);
  }
}

async function setLanguage(nextLang: LangCode) {
  state.lang = nextLang;
  localStorage.setItem('taskflow_lang', nextLang);
  if (state.user) {
    try {
      const res = await apiRequest<{ user: User }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ preferred_language: nextLang }),
      });
      state.user = res.user;
    } catch {
      // keep local preference even if offline
    }
  }
  renderApp();
}

function languageSelectHtml(id: string): string {
  return `
    <select id="${id}" class="form-select form-select-sm" aria-label="${escapeHtml(t(state.lang, 'language'))}" style="width:auto;">
      ${LANGUAGES.map(
        (l) =>
          `<option value="${l.code}" ${state.lang === l.code ? 'selected' : ''}>${escapeHtml(l.native)} (${escapeHtml(l.label)})</option>`
      ).join('')}
    </select>
  `;
}

// ==================== AUTH SCREEN ====================
function renderAuthScreen() {
  destroyDashboardCharts();
  const lang = state.lang;
  const oauthErrorCode = new URLSearchParams(window.location.search).get('auth_error');
  appRoot.innerHTML = `
    <div class="min-vh-100 d-flex flex-column justify-content-between tf-auth-screen">
      <header class="tf-topbar">
        <div class="d-flex align-items-center gap-2">
          <i class="bi bi-kanban-fill text-primary fs-5"></i>
          <span class="tf-display fw-bold fs-5">${escapeHtml(t(lang, 'brand'))}</span>
        </div>
        <div class="d-flex align-items-center gap-2">
          ${languageSelectHtml('auth-lang-select')}
        </div>
      </header>

      <main class="container py-5 tf-auth-main">
        <div class="row g-5 align-items-center justify-content-center">
          <div class="col-lg-5">
            <section class="tf-auth-story">
              <div class="tf-auth-eyebrow"><span class="tf-auth-live-dot"></span> TEAM WORKSPACE</div>
              <h1 class="tf-display fw-bold display-6 mb-3">${escapeHtml(t(lang, 'tagline'))}</h1>
              <p class="text-secondary mb-4">
                Plan projects, assign tasks to teammates, and keep every milestone moving in one shared workspace.
              </p>
              <div class="tf-card tf-auth-preview" aria-label="Example project workspace preview">
                <div class="d-flex align-items-start justify-content-between gap-3">
                  <div>
                    <div class="tf-auth-preview-kicker">WORKSPACE PREVIEW</div>
                    <h2 class="h6 fw-bold mb-1">Mobile app launch</h2>
                    <div class="small text-secondary">Product team · Release planning</div>
                  </div>
                  <span class="tf-auth-status"><span></span> In progress</span>
                </div>
                <div class="tf-auth-progress">
                  <div class="d-flex justify-content-between small mb-2">
                    <span class="text-secondary">Project progress</span>
                    <span class="fw-semibold">68%</span>
                  </div>
                  <div class="progress" role="progressbar" aria-label="Example project progress" aria-valuenow="68" aria-valuemin="0" aria-valuemax="100">
                    <div class="progress-bar tf-auth-progress-bar" style="width: 68%"></div>
                  </div>
                </div>
                <div class="tf-auth-preview-tasks">
                  <div><span><i class="bi bi-check-circle-fill text-success"></i> UX flow review</span><span class="tf-auth-task-done">Done</span></div>
                  <div><span><i class="bi bi-arrow-repeat text-primary"></i> API integration</span><span class="tf-auth-task-active">In progress</span></div>
                  <div><span><i class="bi bi-circle text-secondary"></i> Release checklist</span><span class="text-secondary">Up next</span></div>
                </div>
                <div class="tf-auth-preview-team">
                  <div class="tf-auth-avatars" aria-hidden="true"><span>AK</span><span>MR</span><span>JD</span></div>
                  <span>3 teammates collaborating</span>
                  <i class="bi bi-arrow-up-right ms-auto" aria-hidden="true"></i>
                </div>
              </div>
            </section>
          </div>

          <div class="col-lg-6 col-xl-5">
            <div class="tf-card p-4 tf-auth-card">
              <ul class="nav nav-tabs mb-4" role="tablist">
                <li class="nav-item">
                  <button class="nav-link ${state.authMode === 'login' ? 'active' : ''}" data-auth-tab="login">${escapeHtml(t(lang, 'sign_in'))}</button>
                </li>
                <li class="nav-item">
                  <button class="nav-link ${state.authMode === 'register' ? 'active' : ''}" data-auth-tab="register">${escapeHtml(t(lang, 'create_account'))}</button>
                </li>
                <li class="nav-item">
                  <button class="nav-link ${state.authMode === 'forgot' || state.authMode === 'reset' ? 'active' : ''}" data-auth-tab="forgot">Reset</button>
                </li>
              </ul>

              <div id="auth-error-box" class="alert alert-danger d-none py-2 small" role="alert"></div>
              <div id="auth-success-box" class="alert alert-success d-none py-2 small" role="alert"></div>

              ${renderAuthFormContent()}
            </div>
          </div>
        </div>
      </main>

      <footer class="tf-footer">
        <span>${escapeHtml(t(lang, 'copyright'))}</span>
        <span>TaskFlow Workspace</span>
      </footer>
    </div>
  `;

  if (oauthErrorCode) {
    const messages: Record<string, string> = {
      provider_not_configured: 'Google or LinkedIn sign-in is not configured on this server yet.',
      state_invalid: 'Sign-in could not be verified. Please try again.',
      provider_cancelled: 'Sign-in was cancelled by the provider.',
      account_exists: 'An account with this email already exists. Sign in using your existing method.',
      oauth_failed: 'Social sign-in failed. Please try again.',
    };
    const errorBox = document.getElementById('auth-error-box');
    if (errorBox) {
      errorBox.textContent = messages[oauthErrorCode] || 'Unable to sign in. Please try again.';
      errorBox.classList.remove('d-none');
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('auth_error');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }

  document.getElementById('auth-lang-select')?.addEventListener('change', (e) => {
    setLanguage((e.target as HTMLSelectElement).value as LangCode);
  });

  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.authMode = (btn as HTMLElement).dataset.authTab as AuthMode;
      renderAuthScreen();
    });
  });

  bindAuthFormHandlers();
}

function renderOAuthOptions(lang: LangCode): string {
  return `
    <div class="mt-3">
      <div class="d-flex align-items-center gap-2 my-3">
        <hr class="flex-grow-1 my-0" />
        <span class="text-secondary small text-nowrap">${escapeHtml(t(lang, 'or_continue_with_email'))}</span>
        <hr class="flex-grow-1 my-0" />
      </div>
      <div class="d-grid gap-2">
        <a href="/api/auth/google" class="btn btn-outline-secondary">
          <i class="bi bi-google me-2" aria-hidden="true"></i>${escapeHtml(t(lang, 'continue_with_google'))}
        </a>
        <a href="/api/auth/linkedin" class="btn btn-outline-secondary">
          <i class="bi bi-linkedin me-2" aria-hidden="true"></i>${escapeHtml(t(lang, 'continue_with_linkedin'))}
        </a>
      </div>
    </div>
  `;
}

function renderAuthFormContent(): string {
  const lang = state.lang;
  if (state.authMode === 'register') {
    return `
      <h2 class="h5 fw-bold mb-3">${escapeHtml(t(lang, 'register_title'))}</h2>
      <form id="register-form" class="d-flex flex-column gap-3">
        <div>
          <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'full_name'))}</label>
          <input name="full_name" class="form-control" required minlength="2" placeholder="Abhishek Shrivastava" />
        </div>
        <div class="row g-2">
          <div class="col-sm-6">
            <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'username'))}</label>
            <input name="username" class="form-control" required minlength="3" placeholder="abhishek" />
          </div>
          <div class="col-sm-6">
            <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'role'))}</label>
            <select name="role" class="form-select">
              <option value="project_manager">${escapeHtml(t(lang, 'role_pm'))}</option>
              <option value="team_member">${escapeHtml(t(lang, 'role_member'))}</option>
            </select>
          </div>
        </div>
        <div>
          <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'email'))}</label>
          <input name="email" type="email" class="form-control" required placeholder="abhishek@example.com" />
        </div>
        <div class="row g-2">
          <div class="col-sm-6">
            <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'password'))}</label>
            <input name="password" type="password" class="form-control" required minlength="8" />
          </div>
          <div class="col-sm-6">
            <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'confirm_password'))}</label>
            <input name="confirm_password" type="password" class="form-control" required minlength="8" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary w-100 mt-1">${escapeHtml(t(lang, 'create_account'))}</button>
      </form>
      ${renderOAuthOptions(lang)}
    `;
  }

  if (state.authMode === 'forgot') {
    return `
      <h2 class="h5 fw-bold mb-3">${escapeHtml(t(lang, 'forgot_title'))}</h2>
      <form id="forgot-form" class="d-flex flex-column gap-3">
        <div>
          <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'email'))}</label>
          <input name="email" type="email" class="form-control" required placeholder="you@example.com" />
        </div>
        <button type="submit" class="btn btn-primary w-100">Send Reset Token</button>
        <button type="button" id="goto-reset-token" class="btn btn-link btn-sm text-decoration-none">Already have a reset token? Enter it here</button>
      </form>
    `;
  }

  if (state.authMode === 'reset') {
    return `
      <h2 class="h5 fw-bold mb-3">Confirm Password Reset</h2>
      <form id="reset-form" class="d-flex flex-column gap-3">
        <div>
          <label class="form-label small fw-semibold">Reset Token</label>
          <input name="token" class="form-control" required />
        </div>
        <div>
          <label class="form-label small fw-semibold">New Password</label>
          <input name="new_password" type="password" class="form-control" required minlength="8" />
        </div>
        <div>
          <label class="form-label small fw-semibold">Confirm New Password</label>
          <input name="confirm_password" type="password" class="form-control" required minlength="8" />
        </div>
        <button type="submit" class="btn btn-primary w-100">Update Password</button>
      </form>
    `;
  }

  return `
    <h2 class="h5 fw-bold mb-3">${escapeHtml(t(lang, 'login_title'))}</h2>
    <form id="login-form" class="d-flex flex-column gap-3">
      <div>
        <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'identifier'))}</label>
        <input name="identifier" class="form-control tf-auth-input" required autocomplete="username" placeholder="abhishek or abhishek@example.com" />
      </div>
      <div>
        <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'password'))}</label>
        <div class="input-group tf-auth-password">
          <input id="login-password" name="password" type="password" class="form-control tf-auth-input" required autocomplete="current-password" />
          <button type="button" class="btn btn-outline-secondary tf-auth-password-toggle" data-password-toggle aria-label="${escapeHtml(t(lang, 'show_password'))}" aria-controls="login-password" aria-pressed="false">
            <i class="bi bi-eye" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <button type="submit" class="btn btn-primary w-100 mt-1 tf-auth-submit">${escapeHtml(t(lang, 'sign_in'))}</button>
    </form>
    ${renderOAuthOptions(lang)}
  `;
}

function bindAuthFormHandlers() {
  const errBox = document.getElementById('auth-error-box')!;
  const okBox = document.getElementById('auth-success-box')!;
  const showErr = (msg: string) => {
    okBox.classList.add('d-none');
    errBox.textContent = msg;
    errBox.classList.remove('d-none');
  };
  const showOk = (msg: string) => {
    errBox.classList.add('d-none');
    okBox.textContent = msg;
    okBox.classList.remove('d-none');
  };

  document.getElementById('login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const fd = new FormData(form);
    const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    submitButton?.setAttribute('aria-busy', 'true');
    if (submitButton) submitButton.disabled = true;
    try {
      const res = await apiRequest<{ user: User; token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: fd.get('identifier'),
          password: fd.get('password'),
        }),
      });
      setInMemoryToken(res.token);
      state.user = res.user;
      state.lang = res.user.preferred_language || state.lang;
      localStorage.setItem('taskflow_lang', state.lang);
      await enterAuthenticatedApp();
    } catch (err) {
      showErr((err as Error).message);
    } finally {
      submitButton?.removeAttribute('aria-busy');
      if (submitButton) submitButton.disabled = false;
    }
  });

  document.getElementById('register-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    try {
      const res = await apiRequest<{ user: User; token: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: fd.get('full_name'),
          username: fd.get('username'),
          email: fd.get('email'),
          role: fd.get('role'),
          password: fd.get('password'),
          confirm_password: fd.get('confirm_password'),
          preferred_language: state.lang,
        }),
      });
      setInMemoryToken(res.token);
      state.user = res.user;
      await enterAuthenticatedApp();
    } catch (err) {
      showErr((err as Error).message);
    }
  });

  document.getElementById('forgot-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: fd.get('email') }),
      });
      showOk(res.message);
    } catch (err) {
      showErr((err as Error).message);
    }
  });

  document.getElementById('goto-reset-token')?.addEventListener('click', () => {
    state.authMode = 'reset';
    renderAuthScreen();
  });

  document.getElementById('reset-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          token: fd.get('token'),
          new_password: fd.get('new_password'),
          confirm_password: fd.get('confirm_password'),
        }),
      });

      showOk(res.message);
    } catch (err) {
      showErr((err as Error).message);
    }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-password-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const inputId = button.getAttribute('aria-controls');
      const input = inputId ? document.getElementById(inputId) : null;
      if (!(input instanceof HTMLInputElement)) return;

      const showPassword = input.type === 'password';
      input.type = showPassword ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(showPassword));
      button.setAttribute(
        'aria-label',
        t(state.lang, showPassword ? 'hide_password' : 'show_password')
      );
      button.querySelector('i')?.classList.toggle('bi-eye-slash', showPassword);
      button.querySelector('i')?.classList.toggle('bi-eye', !showPassword);
    });
  });
}

// ==================== APP SHELL & REALTIME ====================
async function enterAuthenticatedApp() {
  await refreshNotifications();
  socketClient.connect(handleWsEvent, (connected) => {
    state.wsConnected = connected;
    const dot = document.getElementById('ws-status-dot');
    const txt = document.getElementById('ws-status-label');
    if (dot) {
      dot.className = `tf-live-dot ${connected ? 'connected' : 'disconnected'}`;
    }
    if (txt) {
      txt.textContent = connected ? t(state.lang, 'live_connected') : t(state.lang, 'live_reconnecting');
    }
  });
  state.view = 'dashboard';
  renderApp();
}

function handleWsEvent(msg: {
  type: string;
  projectId?: number;
  payload?: Record<string, unknown>;
}) {
  if (msg.type === 'notification:created') {
    const notif = msg.payload?.notification as NotificationItem | undefined;
    if (notif) {
      if (!state.notifications.some((n) => n.id === notif.id)) {
        state.notifications.unshift(notif);
        state.unreadCount += 1;
        updateNotificationBadge();
        showToast(`${notif.title}: ${notif.message}`, 'info');
      }
    }
    if (state.view === 'notifications') {
      loadNotificationsView();
    }
    return;
  }

  if (state.view === 'project_detail' && state.selectedProjectId === msg.projectId) {
    if (msg.type === 'task:created') {
      const task = msg.payload?.task as Task | undefined;
      if (task && !state.projectDetail.tasks.some((x) => x.id === task.id)) {
        state.projectDetail.tasks.unshift(task);
        renderProjectTabContent();
      }
    } else if (msg.type === 'task:updated') {
      const task = msg.payload?.task as Task | undefined;
      if (task) {
        const idx = state.projectDetail.tasks.findIndex((x) => x.id === task.id);
        if (idx >= 0) state.projectDetail.tasks[idx] = task;
        else state.projectDetail.tasks.unshift(task);
        renderProjectTabContent();
      }
    } else if (msg.type === 'task:deleted') {
      const tid = Number(msg.payload?.taskId);
      state.projectDetail.tasks = state.projectDetail.tasks.filter((x) => x.id !== tid);
      renderProjectTabContent();
    } else if (msg.type === 'comment:created' || msg.type === 'comment:deleted') {
      const task = msg.payload?.task as Task | undefined;
      if (task) {
        const idx = state.projectDetail.tasks.findIndex((x) => x.id === task.id);
        if (idx >= 0) state.projectDetail.tasks[idx] = task;
        renderProjectTabContent();
      }
      if (state.activeTaskId && Number(msg.payload?.taskId) === state.activeTaskId) {
        loadTaskModalComments(state.activeTaskId);
      }
    } else if (msg.type === 'comment:updated') {
      if (state.activeTaskId && Number(msg.payload?.taskId) === state.activeTaskId) {
        loadTaskModalComments(state.activeTaskId);
      }
    } else if (msg.type === 'member:added' || msg.type === 'member:removed') {
      const members = msg.payload?.members as ProjectMember[] | undefined;
      if (members) {
        state.projectDetail.members = members;
        renderProjectTabContent();
      }
    } else if (msg.type === 'activity:created') {
      const act = msg.payload?.activity as ActivityItem | undefined;
      if (act && !state.projectDetail.activities.some((a) => a.id === act.id)) {
        state.projectDetail.activities.unshift(act);
        if (state.projectTab === 'activity') renderProjectTabContent();
      }
    } else if (msg.type === 'project:updated') {
      const proj = msg.payload?.project as Project | undefined;
      if (proj && state.projectDetail.project) {
        state.projectDetail.project = { ...state.projectDetail.project, ...proj };
        renderProjectHeader();
      }
    }
  } else if (state.view === 'dashboard') {
    loadDashboardView();
  }
}

async function refreshNotifications() {
  if (!state.user) return;
  try {
    const res = await apiRequest<{ notifications: NotificationItem[]; unread_count: number }>(
      '/api/notifications'
    );
    state.notifications = res.notifications;
    state.unreadCount = res.unread_count;
    updateNotificationBadge();
  } catch {
    // ignore transient error
  }
}

function updateNotificationBadge() {
  const badge = document.getElementById('notif-unread-badge');
  const sideBadge = document.getElementById('sidebar-notif-badge');
  const dropdownList = document.getElementById('notif-dropdown-list');
  if (badge) {
    badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
    badge.classList.toggle('d-none', state.unreadCount === 0);
  }
  if (sideBadge) {
    sideBadge.textContent = String(state.unreadCount);
    sideBadge.classList.toggle('d-none', state.unreadCount === 0);
  }
  if (dropdownList) {
    if (state.notifications.length === 0) {
      dropdownList.innerHTML = `<div class="p-3 text-center text-secondary small">${escapeHtml(t(state.lang, 'no_notifications'))}</div>`;
    } else {
      dropdownList.innerHTML = state.notifications
        .slice(0, 8)
        .map(
          (n) => `
          <button type="button" class="dropdown-item py-2 px-3 border-bottom text-wrap ${n.is_read ? 'opacity-75' : 'bg-light fw-medium'}" data-notif-jump="${n.id}" data-proj="${n.project_id || ''}" data-task="${n.task_id || ''}">
            <div class="d-flex justify-content-between align-items-center small">
              <span class="text-dark fw-semibold">${escapeHtml(n.title)}</span>
              <span class="text-secondary tf-mono" style="font-size:11px;">${escapeHtml(formatDateTime(n.created_at))}</span>
            </div>
            <div class="small text-secondary mt-1">${escapeHtml(n.message)}</div>
          </button>
        `
        )
        .join('');
      dropdownList.querySelectorAll('[data-notif-jump]').forEach((el) => {
        el.addEventListener('click', async () => {
          const id = Number((el as HTMLElement).dataset.notifJump);
          const pid = Number((el as HTMLElement).dataset.proj);
          const tid = Number((el as HTMLElement).dataset.task);
          await markNotificationRead(id);
          if (pid) {
            await openProjectDetail(pid);
            if (tid) openTaskModal(tid);
          }
        });
      });
    }
  }
}

async function markNotificationRead(id: number) {
  await apiRequest(`/api/notifications/${id}/read`, { method: 'POST' });
  const item = state.notifications.find((n) => n.id === id);
  if (item && !item.is_read) {
    item.is_read = 1;
    state.unreadCount = Math.max(0, state.unreadCount - 1);
  }
  updateNotificationBadge();
}

function renderSidebarNav(containerId: string, onNavigate?: () => void) {
  const lang = state.lang;
  const user = state.user!;
  const items: Array<{ key: ActiveView; icon: string; label: string; badge?: number }> = [
    { key: 'dashboard', icon: 'bi-grid-1x2', label: t(lang, 'nav_dashboard') },
    { key: 'projects', icon: 'bi-folder2-open', label: t(lang, 'nav_projects') },
    { key: 'tasks', icon: 'bi-check2-square', label: t(lang, 'nav_tasks') },
    { key: 'team', icon: 'bi-people', label: t(lang, 'nav_team') },
    {
      key: 'notifications',
      icon: 'bi-bell',
      label: t(lang, 'nav_notifications'),
      badge: state.unreadCount,
    },
    { key: 'profile', icon: 'bi-person-gear', label: t(lang, 'nav_profile') },
  ];

  const html = `
    <div class="tf-brand-row d-flex align-items-center justify-content-between">
      <div class="d-flex align-items-center gap-2">
        <i class="bi bi-kanban-fill text-primary fs-5"></i>
        <span class="tf-display fw-bold fs-5">${escapeHtml(t(lang, 'brand'))}</span>
      </div>
    </div>
    <nav class="tf-nav-list">
      ${items
        .map((it) => {
          const active =
            state.view === it.key || (it.key === 'projects' && state.view === 'project_detail');
          return `
            <button type="button" class="tf-nav-item ${active ? 'active' : ''}" data-nav="${it.key}">
              <i class="bi ${it.icon}"></i>
              <span class="flex-grow-1">${escapeHtml(it.label)}</span>
              ${
                it.key === 'notifications'
                  ? `<span id="sidebar-notif-badge" class="badge bg-primary ${state.unreadCount === 0 ? 'd-none' : ''}">${state.unreadCount}</span>`
                  : ''
              }
            </button>
          `;
        })
        .join('')}
    </nav>
    <div class="p-3 border-top">
      <div class="d-flex align-items-center gap-2 mb-2">
        <span class="tf-avatar" style="background:${escapeHtml(user.avatar_color)}">${escapeHtml(getInitials(user.full_name))}</span>
        <div class="min-w-0">
          <div class="fw-semibold small text-truncate">${escapeHtml(user.full_name)}</div>
          <div class="text-secondary" style="font-size:12px;">${escapeHtml(translateRole(lang, user.role))}</div>
        </div>
      </div>
      <div class="d-flex align-items-center gap-2 small text-secondary mb-2">
        <span id="ws-status-dot" class="tf-live-dot ${state.wsConnected ? 'connected' : 'disconnected'}"></span>
        <span id="ws-status-label" style="font-size:12px;">${escapeHtml(state.wsConnected ? t(lang, 'live_connected') : t(lang, 'live_reconnecting'))}</span>
      </div>
      <button type="button" class="btn btn-outline-secondary btn-sm w-100" data-action="logout">
        <i class="bi bi-box-arrow-right me-1"></i>${escapeHtml(t(lang, 'nav_logout'))}
      </button>
    </div>
  `;

  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = html;
  el.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (btn as HTMLElement).dataset.nav as ActiveView;
      if (target !== 'project_detail') {
        socketClient.joinProject(null);
      }
      state.view = target;
      onNavigate?.();
      renderApp();
    });
  });
  el.querySelector('[data-action="logout"]')?.addEventListener('click', handleLogout);
}

async function handleLogout() {
  try {
    await apiRequest('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  setInMemoryToken(null);
  socketClient.disconnect();
  destroyDashboardCharts();
  state.user = null;
  state.notifications = [];
  state.unreadCount = 0;
  renderAuthScreen();
}

function getBreadcrumbText(): string {
  const lang = state.lang;
  if (state.view === 'dashboard') return t(lang, 'nav_dashboard');
  if (state.view === 'projects') return t(lang, 'nav_projects');
  if (state.view === 'project_detail') {
    return `${t(lang, 'nav_projects')} / ${state.projectDetail.project?.title || '...'}`;
  }
  if (state.view === 'tasks') return t(lang, 'nav_tasks');
  if (state.view === 'team') return t(lang, 'nav_team');
  if (state.view === 'notifications') return t(lang, 'nav_notifications');
  return t(lang, 'nav_profile');
}

function renderApp() {
  if (!state.user) {
    renderAuthScreen();
    return;
  }

  const lang = state.lang;
  const canCreateProj = state.user.role === 'admin' || state.user.role === 'project_manager';

  appRoot.innerHTML = `
    <div class="tf-shell">
      <aside id="desktop-sidebar" class="tf-sidebar d-none d-lg-flex"></aside>

      <div class="offcanvas offcanvas-start" tabindex="-1" id="mobileSidebar" aria-label="Navigation">
        <div class="offcanvas-body p-0 d-flex flex-column" id="mobile-sidebar-body"></div>
      </div>

      <div class="tf-main-wrap">
        <header class="tf-topbar">
          <div class="d-flex align-items-center gap-3 min-w-0">
            <button class="btn btn-outline-secondary btn-sm d-lg-none" type="button" data-bs-toggle="offcanvas" data-bs-target="#mobileSidebar" aria-label="Menu">
              <i class="bi bi-list"></i>
            </button>
            <div class="fw-semibold text-truncate">${escapeHtml(getBreadcrumbText())}</div>
          </div>

          <div class="d-flex align-items-center gap-2 flex-shrink-0">
            <form id="global-search-form" class="d-none d-md-flex" style="width:240px;">
              <div class="input-group input-group-sm">
                <span class="input-group-text bg-white"><i class="bi bi-search text-secondary"></i></span>
                <input id="global-search-input" type="search" class="form-control" value="${escapeHtml(state.globalSearch)}" placeholder="${escapeHtml(t(lang, 'search_placeholder'))}" />
              </div>
            </form>

            ${languageSelectHtml('top-lang-select')}

            <div class="dropdown">
              <button class="btn btn-outline-secondary btn-sm position-relative" type="button" data-bs-toggle="dropdown" aria-expanded="false" aria-label="${escapeHtml(t(lang, 'nav_notifications'))}">
                <i class="bi bi-bell"></i>
                <span id="notif-unread-badge" class="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger ${state.unreadCount === 0 ? 'd-none' : ''}">${state.unreadCount}</span>
              </button>
              <div class="dropdown-menu dropdown-menu-end p-0 tf-notif-dropdown">
                <div class="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
                  <span class="fw-semibold small">${escapeHtml(t(lang, 'nav_notifications'))}</span>
                  <button type="button" id="top-mark-all-read" class="btn btn-link btn-sm p-0 text-decoration-none">${escapeHtml(t(lang, 'mark_all_read'))}</button>
                </div>
                <div id="notif-dropdown-list"></div>
                <div class="p-2 text-center border-top">
                  <button type="button" id="top-view-all-notifs" class="btn btn-link btn-sm text-decoration-none p-0">View all</button>
                </div>
              </div>
            </div>

            ${
              canCreateProj
                ? `<button type="button" id="top-new-project-btn" class="btn btn-primary btn-sm text-nowrap">
                     <i class="bi bi-plus-lg me-1"></i>${escapeHtml(t(lang, 'new_project'))}
                   </button>`
                : ''
            }
          </div>
        </header>

        <main id="tf-main-view" class="tf-content"></main>

        <footer class="tf-footer">
          <span>${escapeHtml(t(lang, 'copyright'))}</span>
          <span>@${escapeHtml(state.user.username)} · ${escapeHtml(translateRole(lang, state.user.role))}</span>
        </footer>
      </div>
    </div>
  `;

  renderSidebarNav('desktop-sidebar');
  renderSidebarNav('mobile-sidebar-body', () => {
    const ocEl = document.getElementById('mobileSidebar');
    if (ocEl) bootstrap.Offcanvas.getInstance(ocEl)?.hide();
  });
  updateNotificationBadge();

  document.getElementById('top-lang-select')?.addEventListener('change', (e) => {
    setLanguage((e.target as HTMLSelectElement).value as LangCode);
  });

  document.getElementById('global-search-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = (document.getElementById('global-search-input') as HTMLInputElement).value.trim();
    state.globalSearch = val;
    state.taskFilters.q = val;
    state.taskFilters.page = 1;
    state.view = 'tasks';
    socketClient.joinProject(null);
    renderApp();
  });

  document.getElementById('top-mark-all-read')?.addEventListener('click', async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST' });
    state.notifications.forEach((n) => (n.is_read = 1));
    state.unreadCount = 0;
    updateNotificationBadge();
    if (state.view === 'notifications') loadNotificationsView();
  });

  document.getElementById('top-view-all-notifs')?.addEventListener('click', () => {
    state.view = 'notifications';
    socketClient.joinProject(null);
    renderApp();
  });

  document.getElementById('top-new-project-btn')?.addEventListener('click', () => {
    openCreateProjectModal();
  });

  loadCurrentView();
}

function loadCurrentView() {
  destroyDashboardCharts();
  if (state.view === 'dashboard') loadDashboardView();
  else if (state.view === 'projects') loadProjectsView();
  else if (state.view === 'project_detail' && state.selectedProjectId) {
    loadProjectDetailView(state.selectedProjectId);
  } else if (state.view === 'tasks') loadTasksView();
  else if (state.view === 'team') loadTeamView();
  else if (state.view === 'notifications') loadNotificationsView();
  else if (state.view === 'profile') loadProfileView();
}

// ==================== DASHBOARD VIEW ====================
async function loadDashboardView() {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  const lang = state.lang;
  container.innerHTML = `<div class="py-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading dashboard...</div>`;

  try {
    const data = await apiRequest<{
      kpis: {
        total_projects: number;
        active_projects: number;
        completed_projects: number;
        total_tasks: number;
        pending_tasks: number;
        in_progress_tasks: number;
        in_review_tasks: number;
        completed_tasks: number;
        overdue_tasks: number;
      };
      demo_available: boolean;
      upcoming_deadlines: Task[];
      recent_activities: ActivityItem[];
      charts: Parameters<typeof renderDashboardCharts>[0];
    }>('/api/dashboard');

    const k = data.kpis;
    container.innerHTML = `
      <div class="d-flex flex-wrap justify-content-between align-items-end gap-3 mb-4">
        <div>
          <h1 class="h3 fw-bold mb-1">${escapeHtml(t(lang, 'welcome_back'))}, ${escapeHtml(state.user!.full_name)}</h1>
          <p class="text-secondary mb-0">${escapeHtml(t(lang, 'dashboard_subtitle'))}</p>
        </div>
      </div>

      ${
        data.demo_available
          ? `<div class="tf-card p-3 mb-4 d-flex flex-wrap align-items-center justify-content-between gap-3">
              <div>
                <div class="fw-semibold">${escapeHtml(t(lang, 'demo_workspace_title'))}</div>
                <div class="text-secondary small">${escapeHtml(t(lang, 'demo_workspace_desc'))}</div>
              </div>
              <button type="button" id="dashboard-seed-demo-btn" class="btn btn-primary text-nowrap">
                <i class="bi bi-stars me-1"></i>${escapeHtml(t(lang, 'load_demo_workspace'))}
              </button>
            </div>`
          : ''
      }

      <div class="tf-kpi-grid mb-4">
        <div class="tf-kpi-card">
          <div class="tf-kpi-label">${escapeHtml(t(lang, 'total_projects'))}</div>
          <div class="tf-kpi-val tabular-nums">${k.total_projects}</div>
          <div class="tf-meta-line mt-1"><span>${k.active_projects} ${escapeHtml(t(lang, 'pstatus_active'))}</span><span>·</span><span>${k.completed_projects} ${escapeHtml(t(lang, 'pstatus_completed'))}</span></div>
        </div>
        <div class="tf-kpi-card">
          <div class="tf-kpi-label">${escapeHtml(t(lang, 'total_tasks'))}</div>
          <div class="tf-kpi-val tabular-nums">${k.total_tasks}</div>
          <div class="tf-meta-line mt-1"><span>${k.pending_tasks} ${escapeHtml(t(lang, 'status_todo'))}</span><span>·</span><span>${k.in_progress_tasks} ${escapeHtml(t(lang, 'status_in_progress'))}</span></div>
        </div>
        <div class="tf-kpi-card">
          <div class="tf-kpi-label">${escapeHtml(t(lang, 'completed_tasks'))}</div>
          <div class="tf-kpi-val tabular-nums text-success">${k.completed_tasks}</div>
          <div class="tf-meta-line mt-1"><span>${k.in_review_tasks} ${escapeHtml(t(lang, 'status_in_review'))}</span></div>
        </div>
        <div class="tf-kpi-card">
          <div class="tf-kpi-label">${escapeHtml(t(lang, 'overdue_tasks'))}</div>
          <div class="tf-kpi-val tabular-nums ${k.overdue_tasks > 0 ? 'text-danger' : ''}">${k.overdue_tasks}</div>
          <div class="tf-meta-line mt-1"><span>${data.upcoming_deadlines.length} ${escapeHtml(t(lang, 'upcoming_deadlines'))}</span></div>
        </div>
      </div>

      <div class="row g-3 mb-4">
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'chart_project_progress'))}</h2>
            <div class="tf-chart-box"><canvas id="chart-project-progress"></canvas></div>
          </div>
        </div>
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'chart_status_dist'))}</h2>
            <div class="tf-chart-box"><canvas id="chart-status-dist"></canvas></div>
          </div>
        </div>
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'chart_priority_dist'))}</h2>
            <div class="tf-chart-box"><canvas id="chart-priority-dist"></canvas></div>
          </div>
        </div>
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'chart_team_stats'))}</h2>
            <div class="tf-chart-box"><canvas id="chart-team-stats"></canvas></div>
          </div>
        </div>
      </div>

      <div class="row g-3">
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'upcoming_deadlines'))}</h2>
            ${
              data.upcoming_deadlines.length === 0
                ? `<div class="text-secondary small py-3">${escapeHtml(t(lang, 'no_tasks'))}</div>`
                : `<div class="list-group list-group-flush">
                    ${data.upcoming_deadlines
                      .map(
                        (tk) => `
                        <button type="button" class="list-group-item list-group-item-action px-0 d-flex justify-content-between align-items-center" data-jump-project="${tk.project_id}" data-jump-task="${tk.id}">
                          <div>
                            <div class="fw-semibold small">${escapeHtml(tk.title)}</div>
                            <div class="tf-meta-line">
                              <span>${escapeHtml(tk.project_title || '')}</span>
                              <span>·</span>
                              <span class="${priorityClass(tk.priority)}">${escapeHtml(translatePriority(lang, tk.priority))}</span>
                            </div>
                          </div>
                          <span class="tf-mono small text-secondary">${escapeHtml(tk.due_date || '—')}</span>
                        </button>
                      `
                      )
                      .join('')}
                  </div>`
            }
          </div>
        </div>
        <div class="col-lg-6">
          <div class="tf-card p-3 h-100">
            <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'recent_activity'))}</h2>
            ${
              data.recent_activities.length === 0
                ? `<div class="text-secondary small py-3">No activity recorded yet.</div>`
                : `<div class="d-flex flex-column">
                    ${data.recent_activities
                      .map(
                        (a) => `
                        <div class="py-2 border-bottom">
                          <div class="small"><span class="fw-semibold">${escapeHtml(a.actor_name || 'System')}</span> ${escapeHtml(a.details)}</div>
                          <div class="tf-meta-line"><span>${escapeHtml(a.project_title || '')}</span><span>·</span><span class="tf-mono">${escapeHtml(formatDateTime(a.created_at))}</span></div>
                        </div>
                      `
                      )
                      .join('')}
                  </div>`
            }
          </div>
        </div>
      </div>
    `;

    renderDashboardCharts(data.charts, {
      statusLabels: [
        t(lang, 'status_todo'),
        t(lang, 'status_in_progress'),
        t(lang, 'status_in_review'),
        t(lang, 'status_done'),
      ],
      priorityLabels: [
        t(lang, 'priority_low'),
        t(lang, 'priority_medium'),
        t(lang, 'priority_high'),
        t(lang, 'priority_urgent'),
      ],
      completed: t(lang, 'completed_tasks'),
      pending: t(lang, 'pending_tasks'),
      progressPct: t(lang, 'chart_project_progress'),
    });

    document.getElementById('dashboard-seed-demo-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      button.disabled = true;
      try {
        await apiRequest('/api/demo/seed', { method: 'POST' });
        showToast(t(lang, 'demo_data_added'), 'success');
        await loadDashboardView();
      } catch (err) {
        showToast((err as Error).message, 'danger');
        button.disabled = false;
      }
    });

    container.querySelectorAll('[data-jump-project]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pid = Number((btn as HTMLElement).dataset.jumpProject);
        const tid = Number((btn as HTMLElement).dataset.jumpTask);
        await openProjectDetail(pid);
        if (tid) openTaskModal(tid);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml((err as Error).message)}</div>`;
  }
}

// ==================== PROJECTS LIST VIEW ====================
async function loadProjectsView() {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  const lang = state.lang;
  const canCreate = state.user!.role === 'admin' || state.user!.role === 'project_manager';

  const params = new URLSearchParams({
    q: state.projectFilters.q,
    status: state.projectFilters.status,
    sort: state.projectFilters.sort,
    page: String(state.projectFilters.page),
    page_size: '9',
  });

  container.innerHTML = `<div class="py-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading projects...</div>`;

  try {
    const res = await apiRequest<{
      projects: Project[];
      pagination: { total: number; page: number; total_pages: number };
    }>(`/api/projects?${params.toString()}`);

    container.innerHTML = `
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-4">
        <div>
          <h1 class="h3 fw-bold mb-1">${escapeHtml(t(lang, 'nav_projects'))}</h1>
          <div class="text-secondary small tabular-nums">${res.pagination.total} projects</div>
        </div>
        ${
          canCreate
            ? `<button type="button" id="proj-create-btn" class="btn btn-primary btn-sm"><i class="bi bi-plus-lg me-1"></i>${escapeHtml(t(lang, 'new_project'))}</button>`
            : ''
        }
      </div>

      <div class="tf-card p-3 mb-4">
        <div class="row g-2 align-items-center">
          <div class="col-md-5">
            <input id="proj-search-input" class="form-control form-control-sm" value="${escapeHtml(state.projectFilters.q)}" placeholder="Search project title or manager..." />
          </div>
          <div class="col-sm-6 col-md-3">
            <select id="proj-status-filter" class="form-select form-select-sm">
              <option value="">All Statuses</option>
              ${['Planning', 'Active', 'On Hold', 'Completed']
                .map(
                  (s) =>
                    `<option value="${s}" ${state.projectFilters.status === s ? 'selected' : ''}>${escapeHtml(translateStatus(lang, s))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-sm-6 col-md-4">
            <select id="proj-sort-select" class="form-select form-select-sm">
              <option value="updated_at" ${state.projectFilters.sort === 'updated_at' ? 'selected' : ''}>Sort: Recently Updated</option>
              <option value="due_date" ${state.projectFilters.sort === 'due_date' ? 'selected' : ''}>Sort: Due Date</option>
              <option value="title" ${state.projectFilters.sort === 'title' ? 'selected' : ''}>Sort: Title (A-Z)</option>
              <option value="progress" ${state.projectFilters.sort === 'progress' ? 'selected' : ''}>Sort: Progress</option>
            </select>
          </div>
        </div>
      </div>

      ${
        res.projects.length === 0
          ? `<div class="tf-card p-5 text-center">
               <h3 class="h5 fw-bold mb-2">${escapeHtml(t(lang, 'no_projects'))}</h3>
               <p class="text-secondary small mb-3">${escapeHtml(t(lang, 'no_projects_desc'))}</p>
               ${canCreate ? `<button type="button" id="proj-empty-create" class="btn btn-primary btn-sm">${escapeHtml(t(lang, 'new_project'))}</button>` : ''}
             </div>`
          : `<div class="row g-3">
               ${res.projects
                 .map(
                   (p) => `
                   <div class="col-md-6 col-xl-4">
                     <div class="tf-card p-3 h-100 d-flex flex-column justify-content-between">
                       <div>
                         <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
                           <h3 class="h6 fw-bold mb-0">${escapeHtml(p.title)}</h3>
                           <span class="small ${statusClass(p.status)} text-nowrap">${escapeHtml(translateStatus(lang, p.status))}</span>
                         </div>
                         <p class="text-secondary small mb-3">${escapeHtml(p.description || 'No description provided.')}</p>
                       </div>
                       <div>
                         <div class="d-flex justify-content-between small mb-1">
                           <span class="text-secondary">Progress</span>
                           <span class="tf-mono fw-semibold">${p.progress ?? 0}% (${p.done_count ?? 0}/${p.task_count ?? 0})</span>
                         </div>
                         <div class="progress mb-3" style="height:6px;">
                           <div class="progress-bar bg-primary" style="width:${p.progress ?? 0}%"></div>
                         </div>
                         <div class="tf-meta-line justify-content-between border-top pt-2">
                           <span>${escapeHtml(p.manager_name)} · ${p.member_count ?? 1} ${escapeHtml(t(lang, 'members'))} · ${escapeHtml(p.due_date || 'No due date')}</span>
                           <button type="button" class="btn btn-outline-primary btn-sm py-0 px-2" data-open-project="${p.id}">Open</button>
                         </div>
                       </div>
                     </div>
                   </div>
                 `
                 )
                 .join('')}
             </div>
             ${renderPaginationHtml(res.pagination.page, res.pagination.total_pages, 'proj-page')}`
      }
    `;

    document.getElementById('proj-create-btn')?.addEventListener('click', () => openCreateProjectModal());
    document.getElementById('proj-empty-create')?.addEventListener('click', () => openCreateProjectModal());
    document.getElementById('proj-search-input')?.addEventListener('input', (e) => {
      state.projectFilters.q = (e.target as HTMLInputElement).value;
      state.projectFilters.page = 1;
      loadProjectsView();
    });
    document.getElementById('proj-status-filter')?.addEventListener('change', (e) => {
      state.projectFilters.status = (e.target as HTMLSelectElement).value;
      state.projectFilters.page = 1;
      loadProjectsView();
    });
    document.getElementById('proj-sort-select')?.addEventListener('change', (e) => {
      state.projectFilters.sort = (e.target as HTMLSelectElement).value;
      state.projectFilters.page = 1;
      loadProjectsView();
    });
    container.querySelectorAll('[data-open-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openProjectDetail(Number((btn as HTMLElement).dataset.openProject));
      });
    });
    container.querySelectorAll('[data-proj-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.projectFilters.page = Number((btn as HTMLElement).dataset.projPage);
        loadProjectsView();
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml((err as Error).message)}</div>`;
  }
}

function renderPaginationHtml(page: number, totalPages: number, attrName: string): string {
  if (totalPages <= 1) return '';
  let items = '';
  for (let i = 1; i <= totalPages; i++) {
    items += `<li class="page-item ${i === page ? 'active' : ''}"><button type="button" class="page-link" data-${attrName}="${i}">${i}</button></li>`;
  }
  return `<nav class="mt-4 d-flex justify-content-center"><ul class="pagination pagination-sm mb-0">${items}</ul></nav>`;
}

async function openCreateProjectModal(existing?: Project) {
  const modalEl = document.getElementById('tf-dynamic-modal')!;
  const contentEl = document.getElementById('tf-dynamic-modal-content')!;
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);

  let users: User[] = [];
  if (!existing) {
    try {
      const res = await apiRequest<{ users: User[] }>('/api/auth/users');
      users = res.users.filter((u) => u.id !== state.user!.id);
    } catch {
      users = [];
    }
  }

  contentEl.innerHTML = `
    <div class="modal-header">
      <h5 class="modal-title fw-bold">${existing ? 'Edit Project' : escapeHtml(t(state.lang, 'new_project'))}</h5>
      <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
    </div>
    <form id="project-modal-form">
      <div class="modal-body d-flex flex-column gap-3">
        <div id="proj-modal-err" class="alert alert-danger d-none py-2 small"></div>
        <div>
          <label class="form-label small fw-semibold">Project Title</label>
          <input name="title" class="form-control" required minlength="2" value="${escapeHtml(existing?.title || '')}" placeholder="College Management System" />
        </div>
        <div>
          <label class="form-label small fw-semibold">Description</label>
          <textarea name="description" class="form-control" rows="3" placeholder="Describe project scope and deliverables...">${escapeHtml(existing?.description || '')}</textarea>
        </div>
        <div class="row g-2">
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Status</label>
            <select name="status" class="form-select">
              ${['Planning', 'Active', 'On Hold', 'Completed']
                .map(
                  (s) =>
                    `<option value="${s}" ${(existing?.status || 'Active') === s ? 'selected' : ''}>${escapeHtml(translateStatus(state.lang, s))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Start Date</label>
            <input name="start_date" type="date" class="form-control" value="${escapeHtml(existing?.start_date || '')}" />
          </div>
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Due Date</label>
            <input name="due_date" type="date" class="form-control" value="${escapeHtml(existing?.due_date || '')}" />
          </div>
        </div>
        ${
          !existing && users.length > 0
            ? `<div>
                 <label class="form-label small fw-semibold">Initial Team Members</label>
                 <div class="border rounded p-2" style="max-height:150px; overflow-y:auto;">
                   ${users
                     .map(
                       (u) => `
                       <div class="form-check">
                         <input class="form-check-input" type="checkbox" name="member_ids" value="${u.id}" id="pm-chk-${u.id}" />
                         <label class="form-check-label small" for="pm-chk-${u.id}">${escapeHtml(u.full_name)} (@${escapeHtml(u.username)})</label>
                       </div>
                     `
                     )
                     .join('')}
                 </div>
               </div>`
            : ''
        }
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary btn-sm" data-bs-dismiss="modal">${escapeHtml(t(state.lang, 'cancel'))}</button>
        <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t(state.lang, 'save'))}</button>
      </div>
    </form>
  `;

  modal.show();
  document.getElementById('project-modal-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const fd = new FormData(form);
    const memberIds = fd.getAll('member_ids').map((x) => Number(x));
    const payload = {
      title: fd.get('title'),
      description: fd.get('description'),
      status: fd.get('status'),
      start_date: fd.get('start_date') || null,
      due_date: fd.get('due_date') || null,
      member_ids: memberIds,
    };

    try {
      if (existing) {
        await apiRequest(`/api/projects/${existing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        modal.hide();
        showToast('Project updated.', 'success');
        await openProjectDetail(existing.id);
      } else {
        const res = await apiRequest<{ project: Project }>('/api/projects', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        modal.hide();
        showToast('Project created.', 'success');
        await openProjectDetail(res.project.id);
      }
    } catch (err) {
      const errBox = document.getElementById('proj-modal-err')!;
      errBox.textContent = (err as Error).message;
      errBox.classList.remove('d-none');
    }
  });
}

// ==================== PROJECT DETAIL & KANBAN VIEW ====================
async function openProjectDetail(projectId: number) {
  state.selectedProjectId = projectId;
  state.view = 'project_detail';
  socketClient.joinProject(projectId);
  renderApp();
}

async function loadProjectDetailView(projectId: number) {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  container.innerHTML = `<div class="py-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading workspace...</div>`;

  try {
    const res = await apiRequest<{
      project: Project;
      members: ProjectMember[];
      tasks: Task[];
      activities: ActivityItem[];
    }>(`/api/projects/${projectId}`);

    state.projectDetail = res;
    container.innerHTML = `
      <div id="project-header-slot"></div>
      <ul class="nav nav-tabs mb-3" id="project-tabs">
        <li class="nav-item"><button class="nav-link ${state.projectTab === 'kanban' ? 'active' : ''}" data-ptab="kanban"><i class="bi bi-kanban me-1"></i>${escapeHtml(t(state.lang, 'kanban_board'))}</button></li>
        <li class="nav-item"><button class="nav-link ${state.projectTab === 'list' ? 'active' : ''}" data-ptab="list"><i class="bi bi-list-task me-1"></i>${escapeHtml(t(state.lang, 'task_list'))}</button></li>
        <li class="nav-item"><button class="nav-link ${state.projectTab === 'members' ? 'active' : ''}" data-ptab="members"><i class="bi bi-people me-1"></i>${escapeHtml(t(state.lang, 'members'))}</button></li>
        <li class="nav-item"><button class="nav-link ${state.projectTab === 'activity' ? 'active' : ''}" data-ptab="activity"><i class="bi bi-clock-history me-1"></i>${escapeHtml(t(state.lang, 'activity'))}</button></li>
      </ul>
      <div id="project-tab-content"></div>
    `;

    renderProjectHeader();
    renderProjectTabContent();

    document.querySelectorAll('[data-ptab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.projectTab = (btn as HTMLElement).dataset.ptab as typeof state.projectTab;
        document.querySelectorAll('[data-ptab]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        renderProjectTabContent();
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml((err as Error).message)}</div>`;
  }
}

function renderProjectHeader() {
  const slot = document.getElementById('project-header-slot');
  const p = state.projectDetail.project;
  if (!slot || !p) return;
  const lang = state.lang;
  const total = state.projectDetail.tasks.length;
  const done = state.projectDetail.tasks.filter((tk) => tk.status === 'Done').length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  slot.innerHTML = `
    <div class="tf-card p-3 mb-3">
      <div class="d-flex flex-wrap justify-content-between align-items-start gap-3">
        <div>
          <div class="d-flex align-items-center gap-2 mb-1">
            <button type="button" id="back-to-projects" class="btn btn-outline-secondary btn-sm py-0 px-2"><i class="bi bi-arrow-left"></i></button>
            <h1 class="h4 fw-bold mb-0">${escapeHtml(p.title)}</h1>
            <span class="small ${statusClass(p.status)}">${escapeHtml(translateStatus(lang, p.status))}</span>
          </div>
          <p class="text-secondary small mb-2">${escapeHtml(p.description || 'No description provided.')}</p>
          <div class="tf-meta-line">
            <span>Manager: ${escapeHtml(p.manager_name)}</span>
            <span>·</span>
            <span>Start: ${escapeHtml(p.start_date || '—')}</span>
            <span>·</span>
            <span>Due: ${escapeHtml(p.due_date || '—')}</span>
            <span>·</span>
            <span class="tf-mono">${done}/${total} tasks done (${pct}%)</span>
          </div>
        </div>
        <div class="d-flex flex-wrap gap-2">
          ${
            p.can_manage
              ? `<button type="button" id="proj-new-task-btn" class="btn btn-primary btn-sm"><i class="bi bi-plus-lg me-1"></i>${escapeHtml(t(lang, 'new_task'))}</button>
                 <button type="button" id="proj-edit-btn" class="btn btn-outline-secondary btn-sm"><i class="bi bi-pencil me-1"></i>${escapeHtml(t(lang, 'edit'))}</button>
                 <button type="button" id="proj-delete-btn" class="btn btn-outline-danger btn-sm"><i class="bi bi-trash"></i></button>`
              : ''
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById('back-to-projects')?.addEventListener('click', () => {
    socketClient.joinProject(null);
    state.view = 'projects';
    renderApp();
  });
  document.getElementById('proj-new-task-btn')?.addEventListener('click', () => openCreateTaskModal(p.id));
  document.getElementById('proj-edit-btn')?.addEventListener('click', () => openCreateProjectModal(p));
  document.getElementById('proj-delete-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog('Delete Project', `Are you sure you want to delete "${p.title}" and all its tasks?`);
    if (!ok) return;
    await apiRequest(`/api/projects/${p.id}`, { method: 'DELETE' });
    showToast('Project deleted.', 'success');
    socketClient.joinProject(null);
    state.view = 'projects';
    renderApp();
  });
}

function renderProjectTabContent() {
  const slot = document.getElementById('project-tab-content');
  const p = state.projectDetail.project;
  if (!slot || !p) return;
  const lang = state.lang;

  if (state.projectTab === 'kanban') {
    const cols: Array<{ status: string; label: string }> = [
      { status: 'To Do', label: t(lang, 'status_todo') },
      { status: 'In Progress', label: t(lang, 'status_in_progress') },
      { status: 'In Review', label: t(lang, 'status_in_review') },
      { status: 'Done', label: t(lang, 'status_done') },
    ];

    slot.innerHTML = `
      <div class="tf-kanban-grid">
        ${cols
          .map((col) => {
            const colTasks = state.projectDetail.tasks.filter((tk) => tk.status === col.status);
            return `
              <div class="tf-kanban-col" data-kanban-col="${col.status}">
                <div class="d-flex justify-content-between align-items-center px-1">
                  <span class="fw-bold small">${escapeHtml(col.label)}</span>
                  <span class="tf-mono small text-secondary">${colTasks.length}</span>
                </div>
                ${colTasks
                  .map((tk) => {
                    const canMove = p.can_manage || tk.assigned_to === state.user!.id;
                    return `
                      <div class="tf-task-card" draggable="${canMove ? 'true' : 'false'}" data-task-id="${tk.id}" data-status="${tk.status}">
                        <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
                          <button type="button" class="btn btn-link p-0 text-start text-dark fw-semibold text-decoration-none small" data-open-task="${tk.id}">${escapeHtml(tk.title)}</button>
                        </div>
                        <div class="tf-meta-line mb-2">
                          <span class="${priorityClass(tk.priority)}">${escapeHtml(translatePriority(lang, tk.priority))}</span>
                          <span>·</span>
                          <span class="tf-mono">${escapeHtml(tk.due_date || 'No due date')}</span>
                          <span>·</span>
                          <span><i class="bi bi-chat-left-text me-1"></i>${tk.comment_count || 0}</span>
                        </div>
                        <div class="d-flex justify-content-between align-items-center gap-2 pt-2 border-top">
                          <div class="d-flex align-items-center gap-2 min-w-0">
                            ${
                              tk.assignee_name
                                ? `<span class="tf-avatar" style="background:${escapeHtml(tk.assignee_color || '#4F46E5')}">${escapeHtml(getInitials(tk.assignee_name))}</span>
                                   <span class="small text-truncate">${escapeHtml(tk.assignee_name)}</span>`
                                : `<span class="small text-secondary">Unassigned</span>`
                            }
                          </div>
                          ${
                            canMove
                              ? `<select class="form-select form-select-sm py-0 px-2" style="width:auto; font-size:12px;" data-quick-status="${tk.id}" aria-label="Status">
                                   ${cols
                                     .map(
                                       (c) =>
                                         `<option value="${c.status}" ${tk.status === c.status ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
                                     )
                                     .join('')}
                                 </select>`
                              : `<span class="small ${statusClass(tk.status)}">${escapeHtml(translateStatus(lang, tk.status))}</span>`
                          }
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `;
          })
          .join('')}
      </div>
    `;

    bindKanbanInteractions(p.id);
    return;
  }

  if (state.projectTab === 'list') {
    slot.innerHTML = `
      <div class="tf-card overflow-hidden">
        <div class="table-responsive">
          <table class="table table-hover align-middle mb-0">
            <thead class="table-light">
              <tr class="small text-secondary">
                <th>Task</th>
                <th>Assignee</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Due Date</th>
                <th>Comments</th>
                <th class="text-end">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${
                state.projectDetail.tasks.length === 0
                  ? `<tr><td colspan="7" class="text-center py-4 text-secondary">${escapeHtml(t(lang, 'no_tasks'))}</td></tr>`
                  : state.projectDetail.tasks
                      .map(
                        (tk) => `
                        <tr>
                          <td><button type="button" class="btn btn-link p-0 text-dark fw-semibold text-decoration-none text-start" data-open-task="${tk.id}">${escapeHtml(tk.title)}</button></td>
                          <td class="small">${escapeHtml(tk.assignee_name || 'Unassigned')}</td>
                          <td class="small ${priorityClass(tk.priority)}">${escapeHtml(translatePriority(lang, tk.priority))}</td>
                          <td class="small ${statusClass(tk.status)}">${escapeHtml(translateStatus(lang, tk.status))}</td>
                          <td class="small tf-mono">${escapeHtml(tk.due_date || '—')}</td>
                          <td class="small tf-mono">${tk.comment_count || 0}</td>
                          <td class="text-end">
                            <button type="button" class="btn btn-outline-primary btn-sm py-0 px-2" data-open-task="${tk.id}">View</button>
                            ${
                              p.can_manage
                                ? `<button type="button" class="btn btn-outline-danger btn-sm py-0 px-2 ms-1" data-del-task="${tk.id}"><i class="bi bi-trash"></i></button>`
                                : ''
                            }
                          </td>
                        </tr>
                      `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    `;
    slot.querySelectorAll('[data-open-task]').forEach((el) => {
      el.addEventListener('click', () => openTaskModal(Number((el as HTMLElement).dataset.openTask)));
    });
    slot.querySelectorAll('[data-del-task]').forEach((el) => {
      el.addEventListener('click', () => deleteTaskConfirm(Number((el as HTMLElement).dataset.delTask)));
    });
    return;
  }

  if (state.projectTab === 'members') {
    slot.innerHTML = `
      <div class="row g-3">
        ${
          p.can_manage
            ? `<div class="col-lg-4">
                 <div class="tf-card p-3">
                   <h3 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'add_member'))}</h3>
                   <form id="add-member-form" class="d-flex flex-column gap-2">
                     <input id="member-identifier-input" class="form-control form-control-sm" placeholder="Username or email (e.g. rahul)" required />
                     <div id="member-search-suggestions" class="list-group small"></div>
                     <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t(lang, 'add_member'))}</button>
                   </form>
                 </div>
               </div>`
            : ''
        }
        <div class="${p.can_manage ? 'col-lg-8' : 'col-12'}">
          <div class="tf-card overflow-hidden">
            <div class="table-responsive">
              <table class="table align-middle mb-0">
                <thead class="table-light small text-secondary">
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th class="text-end">Assigned</th>
                    <th class="text-end">Completed</th>
                    <th class="text-end">Pending</th>
                    ${p.can_manage ? '<th class="text-end">Action</th>' : ''}
                  </tr>
                </thead>
                <tbody>
                  ${state.projectDetail.members
                    .map(
                      (m) => `
                      <tr>
                        <td>
                          <div class="d-flex align-items-center gap-2">
                            <span class="tf-avatar" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(getInitials(m.full_name))}</span>
                            <div>
                              <div class="fw-semibold small">${escapeHtml(m.full_name)}</div>
                              <div class="text-secondary" style="font-size:12px;">@${escapeHtml(m.username)} · ${escapeHtml(m.email)}</div>
                            </div>
                          </div>
                        </td>
                        <td class="small">${escapeHtml(m.project_role === 'manager' ? t(lang, 'role_pm') : t(lang, 'role_member'))}</td>
                        <td class="text-end tf-mono small">${m.assigned_tasks}</td>
                        <td class="text-end tf-mono small text-success">${m.completed_tasks}</td>
                        <td class="text-end tf-mono small">${m.pending_tasks}</td>
                        ${
                          p.can_manage
                            ? `<td class="text-end">
                                 ${
                                   m.id !== p.manager_id
                                     ? `<button type="button" class="btn btn-outline-danger btn-sm py-0 px-2" data-remove-member="${m.id}">Remove</button>`
                                     : '<span class="text-secondary small">Owner</span>'
                                 }
                               </td>`
                            : ''
                        }
                      </tr>
                    `
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    const idInput = document.getElementById('member-identifier-input') as HTMLInputElement | null;
    const suggBox = document.getElementById('member-search-suggestions');
    idInput?.addEventListener('input', async () => {
      const q = idInput.value.trim();
      if (!q || !suggBox) {
        if (suggBox) suggBox.innerHTML = '';
        return;
      }
      try {
        const res = await apiRequest<{ users: User[] }>(`/api/auth/users?q=${encodeURIComponent(q)}`);
        const existingIds = new Set(state.projectDetail.members.map((m) => m.id));
        const candidates = res.users.filter((u) => !existingIds.has(u.id)).slice(0, 5);
        suggBox.innerHTML = candidates
          .map(
            (u) =>
              `<button type="button" class="list-group-item list-group-item-action py-1 px-2" data-pick-user="${escapeHtml(u.username)}">${escapeHtml(u.full_name)} (@${escapeHtml(u.username)})</button>`
          )
          .join('');
        suggBox.querySelectorAll('[data-pick-user]').forEach((b) => {
          b.addEventListener('click', () => {
            idInput.value = (b as HTMLElement).dataset.pickUser || '';
            suggBox.innerHTML = '';
          });
        });
      } catch {
        // ignore
      }
    });

    document.getElementById('add-member-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!idInput) return;
      try {
        const res = await apiRequest<{ members: ProjectMember[] }>(`/api/projects/${p.id}/members`, {
          method: 'POST',
          body: JSON.stringify({ identifier: idInput.value.trim() }),
        });
        state.projectDetail.members = res.members;
        showToast('Member added to project.', 'success');
        renderProjectTabContent();
      } catch (err) {
        showToast((err as Error).message, 'danger');
      }
    });

    slot.querySelectorAll('[data-remove-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const uid = Number((btn as HTMLElement).dataset.removeMember);
        const ok = await confirmDialog('Remove Member', 'Remove this member from the project?');
        if (!ok) return;
        try {
          const res = await apiRequest<{ members: ProjectMember[] }>(
            `/api/projects/${p.id}/members/${uid}`,
            { method: 'DELETE' }
          );
          state.projectDetail.members = res.members;
          showToast('Member removed.', 'success');
          renderProjectTabContent();
        } catch (err) {
          showToast((err as Error).message, 'danger');
        }
      });
    });
    return;
  }

  // Activity tab
  slot.innerHTML = `
    <div class="tf-card p-3">
      ${
        state.projectDetail.activities.length === 0
          ? '<div class="text-secondary small py-3">No activity recorded yet.</div>'
          : state.projectDetail.activities
              .map(
                (a) => `
                <div class="py-2 border-bottom">
                  <div class="small"><span class="fw-semibold">${escapeHtml(a.actor_name || 'System')}</span> ${escapeHtml(a.details)}</div>
                  <div class="tf-mono text-secondary" style="font-size:12px;">${escapeHtml(formatDateTime(a.created_at))}</div>
                </div>
              `
              )
              .join('')
      }
    </div>
  `;
}

function bindKanbanInteractions(projectId: number) {
  let draggedTaskId: number | null = null;

  document.querySelectorAll('.tf-task-card').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      const el = card as HTMLElement;
      draggedTaskId = Number(el.dataset.taskId);
      el.classList.add('dragging');
      (e as DragEvent).dataTransfer?.setData('text/plain', String(draggedTaskId));
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      document.querySelectorAll('.tf-kanban-col').forEach((c) => c.classList.remove('drag-over'));
    });
  });

  document.querySelectorAll('.tf-kanban-col').forEach((col) => {
    col.addEventListener('dragover', (e) => {
      e.preventDefault();
      col.classList.add('drag-over');
    });
    col.addEventListener('dragleave', () => {
      col.classList.remove('drag-over');
    });
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const targetStatus = (col as HTMLElement).dataset.kanbanCol;
      const rawId = (e as DragEvent).dataTransfer?.getData('text/plain') || String(draggedTaskId || '');
      const taskId = Number(rawId);
      if (!taskId || !targetStatus) return;
      await moveTaskStatusOptimistic(projectId, taskId, targetStatus);
    });
  });

  document.querySelectorAll('[data-quick-status]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const target = e.target as HTMLSelectElement;
      const taskId = Number(target.dataset.quickStatus);
      await moveTaskStatusOptimistic(projectId, taskId, target.value);
    });
  });

  document.querySelectorAll('[data-open-task]').forEach((btn) => {
    btn.addEventListener('click', () => openTaskModal(Number((btn as HTMLElement).dataset.openTask)));
  });
}

async function moveTaskStatusOptimistic(_projectId: number, taskId: number, nextStatus: string) {
  const task = state.projectDetail.tasks.find((tk) => tk.id === taskId);
  if (!task || task.status === nextStatus) return;

  const previousStatus = task.status;
  task.status = nextStatus;
  renderProjectTabContent();
  renderProjectHeader();

  try {
    const res = await apiRequest<{ task: Task }>(`/api/tasks/${taskId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    const idx = state.projectDetail.tasks.findIndex((tk) => tk.id === taskId);
    if (idx >= 0) state.projectDetail.tasks[idx] = res.task;
    renderProjectTabContent();
    renderProjectHeader();
    showToast(`Task moved to ${nextStatus}.`, 'success');
  } catch (err) {
    // Rollback on backend rejection
    task.status = previousStatus;
    renderProjectTabContent();
    renderProjectHeader();
    showToast((err as Error).message, 'danger');
  }
}

async function openCreateTaskModal(projectId: number, existing?: Task) {
  const modalEl = document.getElementById('tf-dynamic-modal')!;
  const contentEl = document.getElementById('tf-dynamic-modal-content')!;
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);

  let members = state.projectDetail.members;
  if (state.projectDetail.project?.id !== projectId) {
    try {
      const res = await apiRequest<{ members: ProjectMember[] }>(`/api/projects/${projectId}`);
      members = res.members;
    } catch {
      members = [];
    }
  }

  contentEl.innerHTML = `
    <div class="modal-header">
      <h5 class="modal-title fw-bold">${existing ? 'Edit Task' : escapeHtml(t(state.lang, 'new_task'))}</h5>
      <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
    </div>
    <form id="task-modal-form">
      <div class="modal-body d-flex flex-column gap-3">
        <div id="task-modal-err" class="alert alert-danger d-none py-2 small"></div>
        <div>
          <label class="form-label small fw-semibold">Task Title</label>
          <input name="title" class="form-control" required minlength="2" value="${escapeHtml(existing?.title || '')}" placeholder="Frontend Development" />
        </div>
        <div>
          <label class="form-label small fw-semibold">Description</label>
          <textarea name="description" class="form-control" rows="3">${escapeHtml(existing?.description || '')}</textarea>
        </div>
        <div class="row g-2">
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Assign To</label>
            <select name="assigned_to" class="form-select">
              <option value="">Unassigned</option>
              ${members
                .map(
                  (m) =>
                    `<option value="${m.id}" ${existing?.assigned_to === m.id ? 'selected' : ''}>${escapeHtml(m.full_name)} (@${escapeHtml(m.username)})</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Priority</label>
            <select name="priority" class="form-select">
              ${['Low', 'Medium', 'High', 'Urgent']
                .map(
                  (pr) =>
                    `<option value="${pr}" ${(existing?.priority || 'Medium') === pr ? 'selected' : ''}>${escapeHtml(translatePriority(state.lang, pr))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-md-4">
            <label class="form-label small fw-semibold">Status</label>
            <select name="status" class="form-select">
              ${['To Do', 'In Progress', 'In Review', 'Done']
                .map(
                  (st) =>
                    `<option value="${st}" ${(existing?.status || 'To Do') === st ? 'selected' : ''}>${escapeHtml(translateStatus(state.lang, st))}</option>`
                )
                .join('')}
            </select>
          </div>
        </div>
        <div class="row g-2">
          <div class="col-md-6">
            <label class="form-label small fw-semibold">Start Date</label>
            <input name="start_date" type="date" class="form-control" value="${escapeHtml(existing?.start_date || '')}" />
          </div>
          <div class="col-md-6">
            <label class="form-label small fw-semibold">Due Date</label>
            <input name="due_date" type="date" class="form-control" value="${escapeHtml(existing?.due_date || '')}" />
          </div>
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary btn-sm" data-bs-dismiss="modal">${escapeHtml(t(state.lang, 'cancel'))}</button>
        <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t(state.lang, 'save'))}</button>
      </div>
    </form>
  `;

  modal.show();
  document.getElementById('task-modal-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    const payload = {
      project_id: projectId,
      title: fd.get('title'),
      description: fd.get('description'),
      assigned_to: fd.get('assigned_to') ? Number(fd.get('assigned_to')) : null,
      priority: fd.get('priority'),
      status: fd.get('status'),
      start_date: fd.get('start_date') || null,
      due_date: fd.get('due_date') || null,
    };

    try {
      if (existing) {
        const res = await apiRequest<{ task: Task }>(`/api/tasks/${existing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        const idx = state.projectDetail.tasks.findIndex((tk) => tk.id === existing.id);
        if (idx >= 0) state.projectDetail.tasks[idx] = res.task;
        modal.hide();
        showToast('Task updated.', 'success');
      } else {
        const res = await apiRequest<{ task: Task }>('/api/tasks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!state.projectDetail.tasks.some((tk) => tk.id === res.task.id)) {
          state.projectDetail.tasks.unshift(res.task);
        }
        modal.hide();
        showToast('Task created.', 'success');
      }
      if (state.view === 'project_detail') {
        renderProjectTabContent();
        renderProjectHeader();
      } else if (state.view === 'tasks') {
        loadTasksView();
      }
    } catch (err) {
      const errBox = document.getElementById('task-modal-err')!;
      errBox.textContent = (err as Error).message;
      errBox.classList.remove('d-none');
    }
  });
}

async function deleteTaskConfirm(taskId: number) {
  const ok = await confirmDialog('Delete Task', 'Are you sure you want to delete this task?');
  if (!ok) return;
  try {
    await apiRequest(`/api/tasks/${taskId}`, { method: 'DELETE' });
    state.projectDetail.tasks = state.projectDetail.tasks.filter((tk) => tk.id !== taskId);
    showToast('Task deleted.', 'success');
    if (state.view === 'project_detail') {
      renderProjectTabContent();
      renderProjectHeader();
    } else if (state.view === 'tasks') {
      loadTasksView();
    }
  } catch (err) {
    showToast((err as Error).message, 'danger');
  }
}

// ==================== TASK DETAIL & COMMENTS MODAL ====================
async function openTaskModal(taskId: number) {
  state.activeTaskId = taskId;
  state.editingCommentId = null;
  const modalEl = document.getElementById('tf-dynamic-modal')!;
  const contentEl = document.getElementById('tf-dynamic-modal-content')!;
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);

  contentEl.innerHTML = `<div class="p-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading task...</div>`;
  modal.show();

  modalEl.addEventListener(
    'hidden.bs.modal',
    () => {
      state.activeTaskId = null;
      state.editingCommentId = null;
    },
    { once: true }
  );

  try {
    const res = await apiRequest<{
      task: Task;
      comments: CommentItem[];
      activities: ActivityItem[];
      can_manage: boolean;
      can_update_status: boolean;
    }>(`/api/tasks/${taskId}`);

    const tk = res.task;
    const lang = state.lang;

    contentEl.innerHTML = `
      <div class="modal-header">
        <div>
          <div class="small text-secondary">${escapeHtml(tk.project_title || '')}</div>
          <h5 class="modal-title fw-bold">${escapeHtml(tk.title)}</h5>
        </div>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
      </div>
      <div class="modal-body">
        <div class="row g-3 mb-4">
          <div class="col-md-8">
            <p class="small mb-3">${escapeHtml(tk.description || 'No description provided.')}</p>
            <div class="tf-meta-line">
              <span class="${priorityClass(tk.priority)}">${escapeHtml(translatePriority(lang, tk.priority))}</span>
              <span>·</span>
              <span>Assignee: ${escapeHtml(tk.assignee_name || 'Unassigned')}</span>
              <span>·</span>
              <span class="tf-mono">Due: ${escapeHtml(tk.due_date || '—')}</span>
            </div>
          </div>
          <div class="col-md-4 d-flex flex-column gap-2">
            ${
              res.can_update_status
                ? `<label class="form-label small fw-semibold mb-0">Status</label>
                   <select id="modal-task-status-select" class="form-select form-select-sm">
                     ${['To Do', 'In Progress', 'In Review', 'Done']
                       .map(
                         (s) =>
                           `<option value="${s}" ${tk.status === s ? 'selected' : ''}>${escapeHtml(translateStatus(lang, s))}</option>`
                       )
                       .join('')}
                   </select>`
                : `<div class="small">Status: <span class="${statusClass(tk.status)}">${escapeHtml(translateStatus(lang, tk.status))}</span></div>`
            }
            ${
              res.can_manage
                ? `<div class="d-flex gap-2 mt-1">
                     <button type="button" id="modal-edit-task-btn" class="btn btn-outline-secondary btn-sm flex-grow-1">${escapeHtml(t(lang, 'edit'))}</button>
                     <button type="button" id="modal-del-task-btn" class="btn btn-outline-danger btn-sm"><i class="bi bi-trash"></i></button>
                   </div>`
                : ''
            }
          </div>
        </div>

        <hr />
        <h6 class="fw-bold mb-3">${escapeHtml(t(lang, 'comments'))}</h6>
        <div id="modal-comments-list" class="d-flex flex-column gap-2 mb-3"></div>
        <form id="modal-add-comment-form" class="d-flex gap-2 mb-4">
          <input id="modal-comment-input" class="form-control form-control-sm" placeholder="Write a comment..." required maxlength="2000" />
          <button type="submit" class="btn btn-primary btn-sm text-nowrap">${escapeHtml(t(lang, 'add_comment'))}</button>
        </form>

        <h6 class="fw-bold mb-2">${escapeHtml(t(lang, 'activity'))}</h6>
        <div class="small text-secondary d-flex flex-column gap-1">
          ${
            res.activities.length === 0
              ? '<div>No task history yet.</div>'
              : res.activities
                  .map(
                    (a) =>
                      `<div><span class="fw-semibold text-dark">${escapeHtml(a.actor_name || 'System')}</span> ${escapeHtml(a.details)} <span class="tf-mono">(${escapeHtml(formatDateTime(a.created_at))})</span></div>`
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    renderCommentsIntoModal(res.comments, res.can_manage);

    document.getElementById('modal-task-status-select')?.addEventListener('change', async (e) => {
      const nextStatus = (e.target as HTMLSelectElement).value;
      try {
        await apiRequest(`/api/tasks/${taskId}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        });
        showToast('Task status updated.', 'success');
        if (state.view === 'project_detail' && state.selectedProjectId) {
          loadProjectDetailView(state.selectedProjectId);
        } else if (state.view === 'tasks') {
          loadTasksView();
        }
      } catch (err) {
        showToast((err as Error).message, 'danger');
      }
    });

    document.getElementById('modal-edit-task-btn')?.addEventListener('click', () => {
      openCreateTaskModal(tk.project_id, tk);
    });

    document.getElementById('modal-del-task-btn')?.addEventListener('click', async () => {
      modal.hide();
      await deleteTaskConfirm(tk.id);
    });

    document.getElementById('modal-add-comment-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('modal-comment-input') as HTMLInputElement;
      const content = input.value.trim();
      if (!content) return;
      try {
        await apiRequest(`/api/tasks/${taskId}/comments`, {
          method: 'POST',
          body: JSON.stringify({ content }),
        });
        input.value = '';
        await loadTaskModalComments(taskId);
      } catch (err) {
        showToast((err as Error).message, 'danger');
      }
    });
  } catch (err) {
    contentEl.innerHTML = `<div class="p-4"><div class="alert alert-danger mb-0">${escapeHtml((err as Error).message)}</div></div>`;
  }
}

async function loadTaskModalComments(taskId: number) {
  try {
    const res = await apiRequest<{ comments: CommentItem[] }>(`/api/tasks/${taskId}/comments`);
    const canManage = Boolean(state.projectDetail.project?.can_manage);
    renderCommentsIntoModal(res.comments, canManage);
  } catch {
    // ignore
  }
}

function renderCommentsIntoModal(comments: CommentItem[], canManage: boolean) {
  const listEl = document.getElementById('modal-comments-list');
  if (!listEl) return;
  if (comments.length === 0) {
    listEl.innerHTML = `<div class="text-secondary small">No comments yet. Start the discussion.</div>`;
    return;
  }

  listEl.innerHTML = comments
    .map((c) => {
      const isAuthor = c.author_id === state.user!.id;
      const isEditing = state.editingCommentId === c.id;
      return `
        <div class="border rounded p-2">
          <div class="d-flex justify-content-between align-items-center mb-1">
            <div class="d-flex align-items-center gap-2">
              <span class="tf-avatar" style="background:${escapeHtml(c.author_color)}">${escapeHtml(getInitials(c.author_name))}</span>
              <span class="fw-semibold small">${escapeHtml(c.author_name)}</span>
              <span class="text-secondary tf-mono" style="font-size:11px;">${escapeHtml(formatDateTime(c.created_at))}</span>
            </div>
            <div class="d-flex gap-1">
              ${isAuthor ? `<button type="button" class="btn btn-link btn-sm p-0 text-secondary" data-edit-comment="${c.id}">Edit</button>` : ''}
              ${isAuthor || canManage ? `<button type="button" class="btn btn-link btn-sm p-0 text-danger ms-2" data-del-comment="${c.id}">Delete</button>` : ''}
            </div>
          </div>
          ${
            isEditing
              ? `<form class="d-flex gap-2 mt-2" data-save-comment-form="${c.id}">
                   <input class="form-control form-control-sm" value="${escapeHtml(c.content)}" required />
                   <button type="submit" class="btn btn-primary btn-sm">Save</button>
                   <button type="button" class="btn btn-outline-secondary btn-sm" data-cancel-edit-comment>Cancel</button>
                 </form>`
              : `<div class="small">${escapeHtml(c.content)}</div>`
          }
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-edit-comment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingCommentId = Number((btn as HTMLElement).dataset.editComment);
      renderCommentsIntoModal(comments, canManage);
    });
  });

  listEl.querySelectorAll('[data-cancel-edit-comment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingCommentId = null;
      renderCommentsIntoModal(comments, canManage);
    });
  });

  listEl.querySelectorAll('[data-save-comment-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cid = Number((form as HTMLElement).dataset.saveCommentForm);
      const val = (form.querySelector('input') as HTMLInputElement).value.trim();
      if (!val) return;
      try {
        await apiRequest(`/api/comments/${cid}`, {
          method: 'PATCH',
          body: JSON.stringify({ content: val }),
        });
        state.editingCommentId = null;
        if (state.activeTaskId) await loadTaskModalComments(state.activeTaskId);
      } catch (err) {
        showToast((err as Error).message, 'danger');
      }
    });
  });

  listEl.querySelectorAll('[data-del-comment]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const cid = Number((btn as HTMLElement).dataset.delComment);
      try {
        await apiRequest(`/api/comments/${cid}`, { method: 'DELETE' });
        if (state.activeTaskId) await loadTaskModalComments(state.activeTaskId);
      } catch (err) {
        showToast((err as Error).message, 'danger');
      }
    });
  });
}

// ==================== ALL TASKS VIEW ====================
async function loadTasksView() {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  const lang = state.lang;
  container.innerHTML = `<div class="py-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading tasks...</div>`;

  try {
    const params = new URLSearchParams({
      q: state.taskFilters.q,
      project_id: state.taskFilters.project_id,
      status: state.taskFilters.status,
      priority: state.taskFilters.priority,
      deadline: state.taskFilters.deadline,
      assigned_to: state.taskFilters.assigned_to,
      sort: state.taskFilters.sort,
      page: String(state.taskFilters.page),
      page_size: '15',
    });

    const [taskRes, projRes] = await Promise.all([
      apiRequest<{
        tasks: Task[];
        pagination: { total: number; page: number; total_pages: number };
      }>(`/api/tasks?${params.toString()}`),
      apiRequest<{ projects: Project[] }>('/api/projects?page_size=50'),
    ]);

    container.innerHTML = `
      <div class="d-flex justify-content-between align-items-center mb-4">
        <div>
          <h1 class="h3 fw-bold mb-1">${escapeHtml(t(lang, 'nav_tasks'))}</h1>
          <div class="text-secondary small tabular-nums">${taskRes.pagination.total} tasks</div>
        </div>
      </div>

      <div class="tf-card p-3 mb-4">
        <div class="row g-2">
          <div class="col-md-3">
            <input id="tf-q" class="form-control form-control-sm" value="${escapeHtml(state.taskFilters.q)}" placeholder="Search tasks..." />
          </div>
          <div class="col-sm-6 col-md-2">
            <select id="tf-proj" class="form-select form-select-sm">
              <option value="">All Projects</option>
              ${projRes.projects
                .map(
                  (p) =>
                    `<option value="${p.id}" ${state.taskFilters.project_id === String(p.id) ? 'selected' : ''}>${escapeHtml(p.title)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-sm-6 col-md-2">
            <select id="tf-status" class="form-select form-select-sm">
              <option value="">All Statuses</option>
              ${['To Do', 'In Progress', 'In Review', 'Done']
                .map(
                  (s) =>
                    `<option value="${s}" ${state.taskFilters.status === s ? 'selected' : ''}>${escapeHtml(translateStatus(lang, s))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-sm-6 col-md-2">
            <select id="tf-priority" class="form-select form-select-sm">
              <option value="">All Priorities</option>
              ${['Low', 'Medium', 'High', 'Urgent']
                .map(
                  (pr) =>
                    `<option value="${pr}" ${state.taskFilters.priority === pr ? 'selected' : ''}>${escapeHtml(translatePriority(lang, pr))}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="col-sm-6 col-md-3">
            <div class="d-flex gap-2">
              <select id="tf-deadline" class="form-select form-select-sm">
                <option value="">Any Deadline</option>
                <option value="overdue" ${state.taskFilters.deadline === 'overdue' ? 'selected' : ''}>Overdue</option>
                <option value="today" ${state.taskFilters.deadline === 'today' ? 'selected' : ''}>Due Today</option>
                <option value="upcoming" ${state.taskFilters.deadline === 'upcoming' ? 'selected' : ''}>Next 3 Days</option>
              </select>
              <button type="button" id="tf-my-only" class="btn btn-sm ${state.taskFilters.assigned_to ? 'btn-primary' : 'btn-outline-secondary'} text-nowrap">Mine</button>
            </div>
          </div>
        </div>
      </div>

      <div class="tf-card overflow-hidden">
        <div class="table-responsive">
          <table class="table table-hover align-middle mb-0">
            <thead class="table-light small text-secondary">
              <tr>
                <th>Task</th>
                <th>Project</th>
                <th>Assignee</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Due Date</th>
                <th class="text-end">Comments</th>
              </tr>
            </thead>
            <tbody>
              ${
                taskRes.tasks.length === 0
                  ? `<tr><td colspan="7" class="text-center py-4 text-secondary">${escapeHtml(t(lang, 'no_tasks'))}</td></tr>`
                  : taskRes.tasks
                      .map(
                        (tk) => `
                        <tr>
                          <td><button type="button" class="btn btn-link p-0 text-dark fw-semibold text-decoration-none text-start" data-task-open="${tk.id}">${escapeHtml(tk.title)}</button></td>
                          <td class="small"><button type="button" class="btn btn-link p-0 text-secondary text-decoration-none" data-proj-open="${tk.project_id}">${escapeHtml(tk.project_title || '')}</button></td>
                          <td class="small">${escapeHtml(tk.assignee_name || 'Unassigned')}</td>
                          <td class="small ${priorityClass(tk.priority)}">${escapeHtml(translatePriority(lang, tk.priority))}</td>
                          <td class="small ${statusClass(tk.status)}">${escapeHtml(translateStatus(lang, tk.status))}</td>
                          <td class="small tf-mono">${escapeHtml(tk.due_date || '—')}</td>
                          <td class="text-end tf-mono small">${tk.comment_count || 0}</td>
                        </tr>
                      `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
      ${renderPaginationHtml(taskRes.pagination.page, taskRes.pagination.total_pages, 'task-page')}
    `;

    document.getElementById('tf-q')?.addEventListener('input', (e) => {
      state.taskFilters.q = (e.target as HTMLInputElement).value;
      state.taskFilters.page = 1;
      loadTasksView();
    });
    document.getElementById('tf-proj')?.addEventListener('change', (e) => {
      state.taskFilters.project_id = (e.target as HTMLSelectElement).value;
      state.taskFilters.page = 1;
      loadTasksView();
    });
    document.getElementById('tf-status')?.addEventListener('change', (e) => {
      state.taskFilters.status = (e.target as HTMLSelectElement).value;
      state.taskFilters.page = 1;
      loadTasksView();
    });
    document.getElementById('tf-priority')?.addEventListener('change', (e) => {
      state.taskFilters.priority = (e.target as HTMLSelectElement).value;
      state.taskFilters.page = 1;
      loadTasksView();
    });
    document.getElementById('tf-deadline')?.addEventListener('change', (e) => {
      state.taskFilters.deadline = (e.target as HTMLSelectElement).value;
      state.taskFilters.page = 1;
      loadTasksView();
    });
    document.getElementById('tf-my-only')?.addEventListener('click', () => {
      state.taskFilters.assigned_to = state.taskFilters.assigned_to ? '' : String(state.user!.id);
      state.taskFilters.page = 1;
      loadTasksView();
    });
    container.querySelectorAll('[data-task-open]').forEach((b) => {
      b.addEventListener('click', () => openTaskModal(Number((b as HTMLElement).dataset.taskOpen)));
    });
    container.querySelectorAll('[data-proj-open]').forEach((b) => {
      b.addEventListener('click', () => openProjectDetail(Number((b as HTMLElement).dataset.projOpen)));
    });
    container.querySelectorAll('[data-task-page]').forEach((b) => {
      b.addEventListener('click', () => {
        state.taskFilters.page = Number((b as HTMLElement).dataset.taskPage);
        loadTasksView();
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml((err as Error).message)}</div>`;
  }
}

// ==================== TEAM VIEW ====================
async function loadTeamView() {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  const lang = state.lang;
  container.innerHTML = `<div class="py-5 text-center text-secondary"><div class="spinner-border spinner-border-sm me-2"></div>Loading team...</div>`;

  try {
    const res = await apiRequest<{
      members: Array<
        ProjectMember & {
          projects: Array<{ id: number; title: string; project_role: string }>;
        }
      >;
      activities: ActivityItem[];
    }>(`/api/team?q=${encodeURIComponent(state.teamSearch)}`);

    container.innerHTML = `
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-3 mb-4">
        <h1 class="h3 fw-bold mb-0">${escapeHtml(t(lang, 'nav_team'))}</h1>
        <input id="team-search-input" class="form-control form-control-sm" style="max-width:260px;" value="${escapeHtml(state.teamSearch)}" placeholder="Search team members..." />
      </div>

      <div class="row g-3 mb-4">
        ${
          res.members.length === 0
            ? `<div class="col-12"><div class="tf-card p-4 text-center text-secondary">No team members found across your projects yet.</div></div>`
            : res.members
                .map(
                  (m) => `
                  <div class="col-md-6 col-xl-4">
                    <div class="tf-card p-3 h-100">
                      <div class="d-flex align-items-center gap-3 mb-3">
                        <span class="tf-avatar tf-avatar-lg" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(getInitials(m.full_name))}</span>
                        <div class="min-w-0">
                          <div class="fw-bold text-truncate">${escapeHtml(m.full_name)}</div>
                          <div class="small text-secondary text-truncate">@${escapeHtml(m.username)} · ${escapeHtml(translateRole(lang, m.role))}</div>
                        </div>
                      </div>
                      <div class="row text-center border-top border-bottom py-2 mb-2 small">
                        <div class="col-4"><div class="fw-bold tf-mono">${m.assigned_tasks}</div><div class="text-secondary">Assigned</div></div>
                        <div class="col-4"><div class="fw-bold tf-mono text-success">${m.completed_tasks}</div><div class="text-secondary">Done</div></div>
                        <div class="col-4"><div class="fw-bold tf-mono">${m.pending_tasks}</div><div class="text-secondary">Pending</div></div>
                      </div>
                      <div class="small text-secondary">${m.projects.map((pr) => escapeHtml(pr.title)).join(' · ')}</div>
                    </div>
                  </div>
                `
                )
                .join('')
        }
      </div>

      <div class="tf-card p-3">
        <h2 class="h6 fw-bold mb-3">${escapeHtml(t(lang, 'recent_activity'))}</h2>
        ${
          res.activities.length === 0
            ? '<div class="text-secondary small">No team activity yet.</div>'
            : res.activities
                .map(
                  (a) => `
                  <div class="py-2 border-bottom small">
                    <span class="fw-semibold">${escapeHtml(a.actor_name || 'System')}</span> ${escapeHtml(a.details)}
                    <span class="text-secondary tf-mono ms-2">${escapeHtml(a.project_title || '')} · ${escapeHtml(formatDateTime(a.created_at))}</span>
                  </div>
                `
                )
                .join('')
        }
      </div>
    `;

    document.getElementById('team-search-input')?.addEventListener('input', (e) => {
      state.teamSearch = (e.target as HTMLInputElement).value;
      loadTeamView();
    });
  } catch (err) {
    container.innerHTML = `<div class="alert alert-danger">${escapeHtml((err as Error).message)}</div>`;
  }
}

// ==================== NOTIFICATIONS VIEW ====================
async function loadNotificationsView() {
  const container = document.getElementById('tf-main-view');
  if (!container) return;
  await refreshNotifications();
  const lang = state.lang;

  container.innerHTML = `
    <div class="d-flex justify-content-between align-items-center mb-4">
      <h1 class="h3 fw-bold mb-0">${escapeHtml(t(lang, 'nav_notifications'))}</h1>
      <button type="button" id="notif-page-mark-all" class="btn btn-outline-primary btn-sm">${escapeHtml(t(lang, 'mark_all_read'))}</button>
    </div>

    <div class="tf-card overflow-hidden">
      ${
        state.notifications.length === 0
          ? `<div class="p-4 text-center text-secondary">${escapeHtml(t(lang, 'no_notifications'))}</div>`
          : `<div class="list-group list-group-flush">
               ${state.notifications
                 .map(
                   (n) => `
                   <div class="list-group-item d-flex justify-content-between align-items-start gap-3 ${n.is_read ? '' : 'bg-light'}">
                     <div>
                       <div class="fw-semibold small">${escapeHtml(n.title)} ${!n.is_read ? '<span class="text-primary ms-1">· Unread</span>' : ''}</div>
                       <div class="small text-secondary">${escapeHtml(n.message)}</div>
                       <div class="tf-mono text-secondary mt-1" style="font-size:11px;">${escapeHtml(formatDateTime(n.created_at))}</div>
                     </div>
                     <div class="d-flex gap-2 flex-shrink-0">
                       ${n.project_id ? `<button type="button" class="btn btn-outline-primary btn-sm py-0 px-2" data-n-open="${n.id}" data-proj="${n.project_id}" data-task="${n.task_id || ''}">Open</button>` : ''}
                       ${!n.is_read ? `<button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2" data-n-read="${n.id}">Mark read</button>` : ''}
                     </div>
                   </div>
                 `
                 )
                 .join('')}
             </div>`
      }
    </div>
  `;

  document.getElementById('notif-page-mark-all')?.addEventListener('click', async () => {
    await apiRequest('/api/notifications/read-all', { method: 'POST' });
    state.notifications.forEach((n) => (n.is_read = 1));
    state.unreadCount = 0;
    updateNotificationBadge();
    loadNotificationsView();
  });

  container.querySelectorAll('[data-n-read]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await markNotificationRead(Number((btn as HTMLElement).dataset.nRead));
      loadNotificationsView();
    });
  });

  container.querySelectorAll('[data-n-open]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number((btn as HTMLElement).dataset.nOpen);
      const pid = Number((btn as HTMLElement).dataset.proj);
      const tid = Number((btn as HTMLElement).dataset.task);
      await markNotificationRead(id);
      if (pid) {
        await openProjectDetail(pid);
        if (tid) openTaskModal(tid);
      }
    });
  });
}

// ==================== PROFILE VIEW ====================
function loadProfileView() {
  const container = document.getElementById('tf-main-view');
  if (!container || !state.user) return;
  const u = state.user;
  const lang = state.lang;

  container.innerHTML = `
    <h1 class="h3 fw-bold mb-4">${escapeHtml(t(lang, 'nav_profile'))}</h1>
    <div class="row g-4">
      <div class="col-lg-7">
        <div class="tf-card p-4">
          <h2 class="h6 fw-bold mb-3">Profile Details</h2>
          <form id="profile-edit-form" class="d-flex flex-column gap-3">
            <div class="row g-2">
              <div class="col-sm-6">
                <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'full_name'))}</label>
                <input name="full_name" class="form-control" required value="${escapeHtml(u.full_name)}" />
              </div>
              <div class="col-sm-6">
                <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'email'))}</label>
                <input name="email" type="email" class="form-control" required value="${escapeHtml(u.email)}" />
              </div>
            </div>
            <div class="row g-2">
              <div class="col-sm-6">
                <label class="form-label small fw-semibold">Job Title</label>
                <input name="job_title" class="form-control" value="${escapeHtml(u.job_title)}" placeholder="Software Engineer" />
              </div>
              <div class="col-sm-6">
                <label class="form-label small fw-semibold">Phone</label>
                <input name="phone" class="form-control" value="${escapeHtml(u.phone)}" />
              </div>
            </div>
            <div>
              <label class="form-label small fw-semibold">${escapeHtml(t(lang, 'language'))}</label>
              <select name="preferred_language" class="form-select">
                ${LANGUAGES.map(
                  (l) =>
                    `<option value="${l.code}" ${u.preferred_language === l.code ? 'selected' : ''}>${escapeHtml(l.native)} (${escapeHtml(l.label)})</option>`
                ).join('')}
              </select>
            </div>
            <div>
              <label class="form-label small fw-semibold">Bio</label>
              <textarea name="bio" class="form-control" rows="3">${escapeHtml(u.bio)}</textarea>
            </div>
            <div>
              <button type="submit" class="btn btn-primary btn-sm">${escapeHtml(t(lang, 'save'))}</button>
            </div>
          </form>
        </div>
      </div>

      <div class="col-lg-5">
        <div class="tf-card p-4">
          <h2 class="h6 fw-bold mb-3">Change Password</h2>
          <form id="change-password-form" class="d-flex flex-column gap-3">
            <div>
              <label class="form-label small fw-semibold">Current Password</label>
              <input name="current_password" type="password" class="form-control" required />
            </div>
            <div>
              <label class="form-label small fw-semibold">New Password</label>
              <input name="new_password" type="password" class="form-control" required minlength="8" />
            </div>
            <div>
              <label class="form-label small fw-semibold">Confirm New Password</label>
              <input name="confirm_password" type="password" class="form-control" required minlength="8" />
            </div>
            <div>
              <button type="submit" class="btn btn-outline-primary btn-sm">Update Password</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  `;

  document.getElementById('profile-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target as HTMLFormElement);
    try {
      const res = await apiRequest<{ user: User }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: fd.get('full_name'),
          email: fd.get('email'),
          job_title: fd.get('job_title'),
          phone: fd.get('phone'),
          bio: fd.get('bio'),
          preferred_language: fd.get('preferred_language'),
        }),
      });
      state.user = res.user;
      state.lang = res.user.preferred_language;
      localStorage.setItem('taskflow_lang', state.lang);
      showToast('Profile saved.', 'success');
      renderApp();
    } catch (err) {
      showToast((err as Error).message, 'danger');
    }
  });

  document.getElementById('change-password-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    const fd = new FormData(form);
    try {
      const res = await apiRequest<{ token: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: fd.get('current_password'),
          new_password: fd.get('new_password'),
          confirm_password: fd.get('confirm_password'),
        }),
      });
      setInMemoryToken(res.token);
      form.reset();
      showToast('Password updated successfully.', 'success');
    } catch (err) {
      showToast((err as Error).message, 'danger');
    }
  });
}

// ==================== BOOTSTRAP APP ====================
async function bootstrapApp() {
  renderGlobalChromeContainers();
  try {
    const res = await apiRequest<{ user: User }>('/api/auth/me');
    state.user = res.user;
    state.lang = res.user.preferred_language || state.lang;
    await enterAuthenticatedApp();
  } catch {
    renderAuthScreen();
  }
}

bootstrapApp();
