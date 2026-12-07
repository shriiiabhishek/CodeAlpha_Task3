import type { Router } from 'express';
import express from 'express';
import type { AuthenticatedRequest } from './auth.ts';
import { requireAuth } from './auth.ts';
import { getDb } from './db.ts';
import { canCreateProject, canManageProject, isProjectMember } from './permissions.ts';
import { realtimeHub } from './realtime.ts';
import type {
  CommentRow,
  ProjectRow,
  ProjectStatus,
  TaskPriority,
  TaskRow,
  TaskStatus,
} from './types.ts';

const VALID_PROJECT_STATUSES = new Set<ProjectStatus>([
  'Planning',
  'Active',
  'On Hold',
  'Completed',
]);
const VALID_TASK_PRIORITIES = new Set<TaskPriority>(['Low', 'Medium', 'High', 'Urgent']);
const VALID_TASK_STATUSES = new Set<TaskStatus>([
  'To Do',
  'In Progress',
  'In Review',
  'Done',
]);

class DemoWorkspaceNotAvailableError extends Error {}

function logActivity(
  projectId: number,
  actorId: number,
  action: string,
  details: string,
  taskId: number | null = null
) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT INTO activity_logs (project_id, task_id, actor_id, action, details)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(projectId, taskId, actorId, action, details);
  return db
    .prepare(
      `SELECT a.*, u.full_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color
       FROM activity_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.id = ?`
    )
    .get(Number(res.lastInsertRowid));
}

function createNotification(params: {
  recipientId: number;
  actorId: number | null;
  projectId: number | null;
  taskId: number | null;
  type: string;
  title: string;
  message: string;
  eventKey?: string | null;
}) {
  const db = getDb();
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO notifications
       (recipient_id, actor_id, project_id, task_id, type, title, message, event_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.recipientId,
      params.actorId,
      params.projectId,
      params.taskId,
      params.type,
      params.title,
      params.message,
      params.eventKey ?? null
    );
  if (res.changes > 0) {
    const notif = db
      .prepare('SELECT * FROM notifications WHERE id = ?')
      .get(Number(res.lastInsertRowid));
    realtimeHub.sendToUser(params.recipientId, 'notification:created', { notification: notif });
    return notif;
  }
  return null;
}

function validateDateRange(startDate?: string | null, dueDate?: string | null): string | null {
  if (startDate && dueDate && dueDate < startDate) {
    return 'Due date cannot be earlier than start date.';
  }
  return null;
}

function getEnrichedTask(taskId: number) {
  const db = getDb();
  return db
    .prepare(
      `SELECT t.*,
              p.title AS project_title,
              assignee.full_name AS assignee_name,
              assignee.username AS assignee_username,
              assignee.avatar_color AS assignee_color,
              creator.full_name AS creator_name,
              (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
       FROM tasks t
       JOIN projects p ON p.id = t.project_id
       LEFT JOIN users assignee ON assignee.id = t.assigned_to
       LEFT JOIN users creator ON creator.id = t.created_by
       WHERE t.id = ?`
    )
    .get(taskId);
}

function getProjectMembers(projectId: number) {
  const db = getDb();
  return db
    .prepare(
      `SELECT pm.id AS membership_id, pm.role AS project_role, pm.joined_at,
              u.id, u.username, u.email, u.full_name, u.role, u.avatar_color, u.job_title, u.bio,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = pm.project_id AND t.assigned_to = u.id) AS assigned_tasks,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = pm.project_id AND t.assigned_to = u.id AND t.status = 'Done') AS completed_tasks,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = pm.project_id AND t.assigned_to = u.id AND t.status != 'Done') AS pending_tasks
       FROM project_memberships pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = ?
       ORDER BY CASE WHEN pm.role = 'manager' THEN 0 ELSE 1 END, u.full_name ASC`
    )
    .all(projectId);
}

export function createApiRouter(): Router {
  const router = express.Router();
  router.use(requireAuth);

  // ==================== PROJECTS ====================
  router.get('/projects', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const statusFilter = String(req.query.status ?? '').trim();
    const sortBy = String(req.query.sort ?? 'updated_at');
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.page_size ?? 12) || 12));

    let rows: Array<
      ProjectRow & {
        manager_name: string;
        manager_username: string;
        manager_color: string;
        member_count: number;
        task_count: number;
        done_count: number;
      }
    >;

    if (user.role === 'admin') {
      rows = db
        .prepare(
          `SELECT p.*,
                  m.full_name AS manager_name,
                  m.username AS manager_username,
                  m.avatar_color AS manager_color,
                  (SELECT COUNT(*) FROM project_memberships pm WHERE pm.project_id = p.id) AS member_count,
                  (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
                  (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'Done') AS done_count
           FROM projects p
           JOIN users m ON m.id = p.manager_id`
        )
        .all() as unknown as typeof rows;
    } else {
      rows = db
        .prepare(
          `SELECT DISTINCT p.*,
                  m.full_name AS manager_name,
                  m.username AS manager_username,
                  m.avatar_color AS manager_color,
                  (SELECT COUNT(*) FROM project_memberships pm2 WHERE pm2.project_id = p.id) AS member_count,
                  (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
                  (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'Done') AS done_count
           FROM projects p
           JOIN users m ON m.id = p.manager_id
           LEFT JOIN project_memberships pm ON pm.project_id = p.id
           WHERE p.manager_id = ? OR pm.user_id = ?`
        )
        .all(user.id, user.id) as unknown as typeof rows;
    }

    let filtered = rows.map((p) => ({
      ...p,
      progress: p.task_count > 0 ? Math.round((p.done_count / p.task_count) * 100) : 0,
      can_manage: canManageProject(user.id, p.id, user.role),
    }));

    if (q) {
      filtered = filtered.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.manager_name.toLowerCase().includes(q)
      );
    }
    if (statusFilter && VALID_PROJECT_STATUSES.has(statusFilter as ProjectStatus)) {
      filtered = filtered.filter((p) => p.status === statusFilter);
    }

    filtered.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'due_date') {
        return (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31');
      }
      if (sortBy === 'progress') return b.progress - a.progress;
      if (sortBy === 'created_at') return b.created_at.localeCompare(a.created_at);
      return b.updated_at.localeCompare(a.updated_at);
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    const items = filtered.slice(offset, offset + pageSize);

    res.json({
      projects: items,
      pagination: { total, page, page_size: pageSize, total_pages: totalPages },
    });
  });

  router.post('/projects', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!canCreateProject(user.role)) {
      res
        .status(403)
        .json({ error: 'Only Project Managers or Administrators can create projects.' });
      return;
    }

    const db = getDb();
    const {
      title = '',
      description = '',
      start_date = null,
      due_date = null,
      status = 'Active',
      manager_id,
      member_ids = [],
    } = req.body ?? {};

    const cleanTitle = String(title).trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 140) {
      res.status(400).json({ error: 'Project title must be between 2 and 140 characters.' });
      return;
    }

    const cleanStart = start_date ? String(start_date).trim() : null;
    const cleanDue = due_date ? String(due_date).trim() : null;
    const dateErr = validateDateRange(cleanStart, cleanDue);
    if (dateErr) {
      res.status(400).json({ error: dateErr });
      return;
    }

    const cleanStatus: ProjectStatus = VALID_PROJECT_STATUSES.has(status)
      ? status
      : 'Active';
    const resolvedManagerId =
      user.role === 'admin' && manager_id ? Number(manager_id) : user.id;

    const managerRow = db
      .prepare('SELECT id FROM users WHERE id = ?')
      .get(resolvedManagerId);
    if (!managerRow) {
      res.status(400).json({ error: 'Selected project manager does not exist.' });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO projects (title, description, start_date, due_date, status, manager_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        cleanTitle,
        String(description).trim().slice(0, 2000),
        cleanStart,
        cleanDue,
        cleanStatus,
        resolvedManagerId,
        user.id
      );

    const projectId = Number(result.lastInsertRowid);

    db.prepare(
      `INSERT OR IGNORE INTO project_memberships (project_id, user_id, role, added_by)
       VALUES (?, ?, 'manager', ?)`
    ).run(projectId, resolvedManagerId, user.id);

    if (Array.isArray(member_ids)) {
      for (const rawId of member_ids) {
        const uid = Number(rawId);
        if (!uid || uid === resolvedManagerId) continue;
        const memberExists = db.prepare('SELECT id FROM users WHERE id = ?').get(uid);
        if (!memberExists) continue;
        const memRes = db
          .prepare(
            `INSERT OR IGNORE INTO project_memberships (project_id, user_id, role, added_by)
             VALUES (?, ?, 'member', ?)`
          )
          .run(projectId, uid, user.id);
        if (memRes.changes > 0) {
          createNotification({
            recipientId: uid,
            actorId: user.id,
            projectId,
            taskId: null,
            type: 'member_added',
            title: 'Added to Project',
            message: `${user.full_name} added you to "${cleanTitle}".`,
          });
        }
      }
    }

    logActivity(projectId, user.id, 'project_created', `Created project "${cleanTitle}"`);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    res.status(201).json({ project });
  });

  router.get('/projects/:id', (req: AuthenticatedRequest, res) => {
    const projectId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const project = db
      .prepare(
        `SELECT p.*, m.full_name AS manager_name, m.username AS manager_username, m.avatar_color AS manager_color
         FROM projects p
         JOIN users m ON m.id = p.manager_id
         WHERE p.id = ?`
      )
      .get(projectId) as (ProjectRow & { manager_name: string }) | undefined;

    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    if (!isProjectMember(user.id, projectId, user.role)) {
      res.status(403).json({ error: 'You do not have access to this private project.' });
      return;
    }

    const members = getProjectMembers(projectId);
    const tasks = db
      .prepare(
        `SELECT t.*,
                p.title AS project_title,
                assignee.full_name AS assignee_name,
                assignee.username AS assignee_username,
                assignee.avatar_color AS assignee_color,
                creator.full_name AS creator_name,
                (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN users assignee ON assignee.id = t.assigned_to
         LEFT JOIN users creator ON creator.id = t.created_by
         WHERE t.project_id = ?
         ORDER BY t.position ASC, t.created_at DESC`
      )
      .all(projectId);

    const activities = db
      .prepare(
        `SELECT a.*, u.full_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color
         FROM activity_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.project_id = ?
         ORDER BY a.created_at DESC
         LIMIT 40`
      )
      .all(projectId);

    res.json({
      project: {
        ...project,
        can_manage: canManageProject(user.id, projectId, user.role),
      },
      members,
      tasks,
      activities,
    });
  });

  router.patch('/projects/:id', (req: AuthenticatedRequest, res) => {
    const projectId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as ProjectRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canManageProject(user.id, projectId, user.role)) {
      res.status(403).json({ error: 'Only project managers or admins can edit this project.' });
      return;
    }

    const { title, description, start_date, due_date, status } = req.body ?? {};
    const nextTitle = title !== undefined ? String(title).trim() : existing.title;
    const nextDesc =
      description !== undefined
        ? String(description).trim().slice(0, 2000)
        : existing.description;
    const nextStart =
      start_date !== undefined
        ? start_date
          ? String(start_date).trim()
          : null
        : existing.start_date;
    const nextDue =
      due_date !== undefined
        ? due_date
          ? String(due_date).trim()
          : null
        : existing.due_date;
    const nextStatus: ProjectStatus =
      status && VALID_PROJECT_STATUSES.has(status) ? status : existing.status;

    if (nextTitle.length < 2 || nextTitle.length > 140) {
      res.status(400).json({ error: 'Project title must be between 2 and 140 characters.' });
      return;
    }
    const dateErr = validateDateRange(nextStart, nextDue);
    if (dateErr) {
      res.status(400).json({ error: dateErr });
      return;
    }

    db.prepare(
      `UPDATE projects
       SET title = ?, description = ?, start_date = ?, due_date = ?, status = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    ).run(nextTitle, nextDesc, nextStart, nextDue, nextStatus, projectId);

    const activity = logActivity(
      projectId,
      user.id,
      'project_updated',
      `Updated project "${nextTitle}" (${nextStatus})`
    );
    const updated = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    realtimeHub.broadcastToProject(projectId, 'project:updated', { project: updated });
    realtimeHub.broadcastToProject(projectId, 'activity:created', { activity });
    res.json({ project: updated });
  });

  router.delete('/projects/:id', (req: AuthenticatedRequest, res) => {
    const projectId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db.prepare('SELECT id, title FROM projects WHERE id = ?').get(projectId);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canManageProject(user.id, projectId, user.role)) {
      res.status(403).json({ error: 'You are not authorized to delete this project.' });
      return;
    }

    db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    realtimeHub.broadcastToProject(projectId, 'project:deleted', { projectId });
    res.json({ ok: true });
  });

  router.post('/projects/:id/members', (req: AuthenticatedRequest, res) => {
    const projectId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as ProjectRow | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canManageProject(user.id, projectId, user.role)) {
      res.status(403).json({ error: 'Only project managers or admins can add members.' });
      return;
    }

    const { user_id, identifier, role = 'member' } = req.body ?? {};
    let targetUser: { id: number; full_name: string; username: string } | undefined;

    if (user_id) {
      targetUser = db
        .prepare('SELECT id, full_name, username FROM users WHERE id = ?')
        .get(Number(user_id)) as typeof targetUser;
    } else if (identifier) {
      const key = String(identifier).trim();
      targetUser = db
        .prepare('SELECT id, full_name, username FROM users WHERE username = ? OR email = ?')
        .get(key, key.toLowerCase()) as typeof targetUser;
    }

    if (!targetUser) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const dup = db
      .prepare('SELECT id FROM project_memberships WHERE project_id = ? AND user_id = ?')
      .get(projectId, targetUser.id);
    if (dup) {
      res.status(409).json({ error: 'User is already a member of this project.' });
      return;
    }

    const memberRole = role === 'manager' ? 'manager' : 'member';
    db.prepare(
      `INSERT INTO project_memberships (project_id, user_id, role, added_by)
       VALUES (?, ?, ?, ?)`
    ).run(projectId, targetUser.id, memberRole, user.id);

    const activity = logActivity(
      projectId,
      user.id,
      'member_added',
      `Added ${targetUser.full_name} (@${targetUser.username}) to the project`
    );

    if (targetUser.id !== user.id) {
      createNotification({
        recipientId: targetUser.id,
        actorId: user.id,
        projectId,
        taskId: null,
        type: 'member_added',
        title: 'Added to Project',
        message: `${user.full_name} added you to "${project.title}".`,
      });
    }

    const members = getProjectMembers(projectId);
    realtimeHub.broadcastToProject(projectId, 'member:added', { members });
    realtimeHub.broadcastToProject(projectId, 'activity:created', { activity });
    res.status(201).json({ members });
  });

  router.delete('/projects/:id/members/:memberUserId', (req: AuthenticatedRequest, res) => {
    const projectId = Number(req.params.id);
    const memberUserId = Number(req.params.memberUserId);
    const user = req.user!;
    const db = getDb();

    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as ProjectRow | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canManageProject(user.id, projectId, user.role)) {
      res.status(403).json({ error: 'Only project managers or admins can remove members.' });
      return;
    }
    if (memberUserId === project.manager_id) {
      res.status(400).json({ error: 'Cannot remove the primary project manager.' });
      return;
    }

    const target = db
      .prepare('SELECT id, full_name, username FROM users WHERE id = ?')
      .get(memberUserId) as { id: number; full_name: string; username: string } | undefined;

    const del = db
      .prepare('DELETE FROM project_memberships WHERE project_id = ? AND user_id = ?')
      .run(projectId, memberUserId);
    if (del.changes === 0) {
      res.status(404).json({ error: 'Membership not found.' });
      return;
    }

    // Unassign tasks held by removed member within this project
    db.prepare(
      `UPDATE tasks SET assigned_to = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE project_id = ? AND assigned_to = ?`
    ).run(projectId, memberUserId);

    const activity = logActivity(
      projectId,
      user.id,
      'member_removed',
      `Removed ${target ? target.full_name : 'member'} from the project`
    );

    const members = getProjectMembers(projectId);
    realtimeHub.broadcastToProject(projectId, 'member:removed', { members, memberUserId });
    realtimeHub.broadcastToProject(projectId, 'activity:created', { activity });
    res.json({ members });
  });

  // ==================== TASKS ====================
  router.get('/tasks', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;
    const status = String(req.query.status ?? '').trim();
    const priority = String(req.query.priority ?? '').trim();
    const assignedTo = req.query.assigned_to ? Number(req.query.assigned_to) : null;
    const deadline = String(req.query.deadline ?? '').trim();
    const sortBy = String(req.query.sort ?? 'due_date');
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.page_size ?? 20) || 20));

    let rows: Array<
      TaskRow & {
        project_title: string;
        assignee_name: string | null;
        assignee_username: string | null;
        assignee_color: string | null;
        comment_count: number;
      }
    >;

    if (user.role === 'admin') {
      rows = db
        .prepare(
          `SELECT t.*, p.title AS project_title,
                  u.full_name AS assignee_name, u.username AS assignee_username, u.avatar_color AS assignee_color,
                  (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
           LEFT JOIN users u ON u.id = t.assigned_to`
        )
        .all() as unknown as typeof rows;
    } else {
      rows = db
        .prepare(
          `SELECT DISTINCT t.*, p.title AS project_title,
                  u.full_name AS assignee_name, u.username AS assignee_username, u.avatar_color AS assignee_color,
                  (SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count
           FROM tasks t
           JOIN projects p ON p.id = t.project_id
           LEFT JOIN project_memberships pm ON pm.project_id = p.id
           LEFT JOIN users u ON u.id = t.assigned_to
           WHERE p.manager_id = ? OR pm.user_id = ?`
        )
        .all(user.id, user.id) as unknown as typeof rows;
    }

    const today = new Date().toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 3 * 86400 * 1000).toISOString().slice(0, 10);

    let filtered = rows;
    if (q) {
      filtered = filtered.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.project_title.toLowerCase().includes(q)
      );
    }
    if (projectId) filtered = filtered.filter((t) => t.project_id === projectId);
    if (status && VALID_TASK_STATUSES.has(status as TaskStatus)) {
      filtered = filtered.filter((t) => t.status === status);
    }
    if (priority && VALID_TASK_PRIORITIES.has(priority as TaskPriority)) {
      filtered = filtered.filter((t) => t.priority === priority);
    }
    if (assignedTo) filtered = filtered.filter((t) => t.assigned_to === assignedTo);
    if (deadline === 'overdue') {
      filtered = filtered.filter((t) => t.due_date && t.due_date < today && t.status !== 'Done');
    } else if (deadline === 'today') {
      filtered = filtered.filter((t) => t.due_date === today);
    } else if (deadline === 'upcoming') {
      filtered = filtered.filter(
        (t) => t.due_date && t.due_date >= today && t.due_date <= soon && t.status !== 'Done'
      );
    }

    const priorityWeight: Record<string, number> = {
      Urgent: 0,
      High: 1,
      Medium: 2,
      Low: 3,
    };
    filtered.sort((a, b) => {
      if (sortBy === 'priority') {
        return (priorityWeight[a.priority] ?? 9) - (priorityWeight[b.priority] ?? 9);
      }
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'created_at') return b.created_at.localeCompare(a.created_at);
      return (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31');
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;
    res.json({
      tasks: filtered.slice(offset, offset + pageSize),
      pagination: { total, page, page_size: pageSize, total_pages: totalPages },
    });
  });

  router.post('/tasks', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const {
      project_id,
      title = '',
      description = '',
      assigned_to = null,
      priority = 'Medium',
      status = 'To Do',
      start_date = null,
      due_date = null,
    } = req.body ?? {};

    const pid = Number(project_id);
    if (!pid) {
      res.status(400).json({ error: 'Project ID is required.' });
      return;
    }

    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(pid) as ProjectRow | undefined;
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }

    if (!canManageProject(user.id, pid, user.role)) {
      res.status(403).json({ error: 'Only project managers or admins can create tasks.' });
      return;
    }

    const cleanTitle = String(title).trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 160) {
      res.status(400).json({ error: 'Task title must be between 2 and 160 characters.' });
      return;
    }

    const cleanStart = start_date ? String(start_date).trim() : null;
    const cleanDue = due_date ? String(due_date).trim() : null;
    const dateErr = validateDateRange(cleanStart, cleanDue);
    if (dateErr) {
      res.status(400).json({ error: dateErr });
      return;
    }

    let assigneeId: number | null = assigned_to ? Number(assigned_to) : null;
    if (assigneeId) {
      if (!isProjectMember(assigneeId, pid, 'team_member')) {
        res.status(400).json({
          error: 'Assigned user must be a member of this project.',
        });
        return;
      }
    }

    const cleanPriority: TaskPriority = VALID_TASK_PRIORITIES.has(priority)
      ? priority
      : 'Medium';
    const cleanStatus: TaskStatus = VALID_TASK_STATUSES.has(status) ? status : 'To Do';

    const maxPos = db
      .prepare('SELECT COALESCE(MAX(position), 0) AS max_pos FROM tasks WHERE project_id = ?')
      .get(pid) as { max_pos: number };

    const result = db
      .prepare(
        `INSERT INTO tasks (project_id, title, description, assigned_to, created_by, priority, status, start_date, due_date, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        pid,
        cleanTitle,
        String(description).trim().slice(0, 4000),
        assigneeId,
        user.id,
        cleanPriority,
        cleanStatus,
        cleanStart,
        cleanDue,
        maxPos.max_pos + 1
      );

    const taskId = Number(result.lastInsertRowid);
    const task = getEnrichedTask(taskId);

    const activity = logActivity(
      pid,
      user.id,
      'task_created',
      `Created task "${cleanTitle}" (${cleanPriority} priority)`,
      taskId
    );

    if (assigneeId && assigneeId !== user.id) {
      createNotification({
        recipientId: assigneeId,
        actorId: user.id,
        projectId: pid,
        taskId,
        type: 'task_assigned',
        title: 'New Task Assigned',
        message: `${user.full_name} assigned "${cleanTitle}" to you in ${project.title}.`,
      });
    }

    realtimeHub.scanApproachingDeadlines();
    realtimeHub.broadcastToProject(pid, 'task:created', { task });
    realtimeHub.broadcastToProject(pid, 'activity:created', { activity });
    res.status(201).json({ task });
  });

  router.get('/tasks/:id', (req: AuthenticatedRequest, res) => {
    const taskId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const task = getEnrichedTask(taskId) as (TaskRow & { project_title: string }) | undefined;
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (!isProjectMember(user.id, task.project_id, user.role)) {
      res.status(403).json({ error: 'Forbidden: you do not belong to this project.' });
      return;
    }

    const comments = db
      .prepare(
        `SELECT c.*, u.full_name AS author_name, u.username AS author_username, u.avatar_color AS author_color, u.role AS author_role
         FROM comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.task_id = ?
         ORDER BY c.created_at ASC`
      )
      .all(taskId);

    const activities = db
      .prepare(
        `SELECT a.*, u.full_name AS actor_name, u.username AS actor_username
         FROM activity_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.task_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(taskId);

    res.json({
      task,
      comments,
      activities,
      can_manage: canManageProject(user.id, task.project_id, user.role),
      can_update_status:
        canManageProject(user.id, task.project_id, user.role) || task.assigned_to === user.id,
    });
  });

  router.patch('/tasks/:id', (req: AuthenticatedRequest, res) => {
    const taskId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(taskId) as TaskRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    if (!isProjectMember(user.id, existing.project_id, user.role)) {
      res.status(403).json({ error: 'Forbidden: you are not a member of this project.' });
      return;
    }

    const isManager = canManageProject(user.id, existing.project_id, user.role);
    const isAssignee = existing.assigned_to === user.id;

    if (!isManager && !isAssignee) {
      res.status(403).json({
        error: 'You are not authorized to modify another user’s task.',
      });
      return;
    }

    const body = req.body ?? {};
    if (!isManager) {
      const forbiddenKeys = ['title', 'description', 'assigned_to', 'priority', 'start_date', 'due_date'].filter(
        (k) => body[k] !== undefined
      );
      if (forbiddenKeys.length > 0) {
        res.status(403).json({
          error: 'Team members can only update status on tasks assigned to them.',
        });
        return;
      }
    }

    const nextTitle = body.title !== undefined ? String(body.title).trim() : existing.title;
    const nextDesc =
      body.description !== undefined
        ? String(body.description).trim().slice(0, 4000)
        : existing.description;
    const nextPriority: TaskPriority =
      body.priority && VALID_TASK_PRIORITIES.has(body.priority)
        ? body.priority
        : existing.priority;
    const nextStatus: TaskStatus =
      body.status && VALID_TASK_STATUSES.has(body.status) ? body.status : existing.status;
    const nextStart =
      body.start_date !== undefined
        ? body.start_date
          ? String(body.start_date).trim()
          : null
        : existing.start_date;
    const nextDue =
      body.due_date !== undefined
        ? body.due_date
          ? String(body.due_date).trim()
          : null
        : existing.due_date;
    const nextPosition =
      body.position !== undefined ? Number(body.position) || 0 : existing.position;

    if (nextTitle.length < 2 || nextTitle.length > 160) {
      res.status(400).json({ error: 'Task title must be between 2 and 160 characters.' });
      return;
    }
    const dateErr = validateDateRange(nextStart, nextDue);
    if (dateErr) {
      res.status(400).json({ error: dateErr });
      return;
    }

    let nextAssignedTo = existing.assigned_to;
    if (body.assigned_to !== undefined) {
      nextAssignedTo = body.assigned_to ? Number(body.assigned_to) : null;
      if (nextAssignedTo && !isProjectMember(nextAssignedTo, existing.project_id, 'team_member')) {
        res.status(400).json({ error: 'Assigned user must be a member of this project.' });
        return;
      }
    }

    db.prepare(
      `UPDATE tasks
       SET title = ?, description = ?, assigned_to = ?, priority = ?, status = ?,
           start_date = ?, due_date = ?, position = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`
    ).run(
      nextTitle,
      nextDesc,
      nextAssignedTo,
      nextPriority,
      nextStatus,
      nextStart,
      nextDue,
      nextPosition,
      taskId
    );

    const project = db
      .prepare('SELECT id, title, manager_id FROM projects WHERE id = ?')
      .get(existing.project_id) as { id: number; title: string; manager_id: number };

    const detailsParts: string[] = [];
    if (nextStatus !== existing.status) {
      detailsParts.push(`moved "${nextTitle}" from ${existing.status} to ${nextStatus}`);
    }
    if (nextAssignedTo !== existing.assigned_to) {
      detailsParts.push(`updated assignee on "${nextTitle}"`);
    }
    if (detailsParts.length === 0) {
      detailsParts.push(`updated task "${nextTitle}"`);
    }

    const activity = logActivity(
      existing.project_id,
      user.id,
      nextStatus !== existing.status ? 'task_status_changed' : 'task_updated',
      detailsParts.join(', '),
      taskId
    );

    if (nextAssignedTo && nextAssignedTo !== existing.assigned_to && nextAssignedTo !== user.id) {
      createNotification({
        recipientId: nextAssignedTo,
        actorId: user.id,
        projectId: existing.project_id,
        taskId,
        type: 'task_assigned',
        title: 'Task Assigned',
        message: `${user.full_name} assigned "${nextTitle}" to you in ${project.title}.`,
      });
    }

    if (nextStatus !== existing.status) {
      const recipients = new Set<number>([project.manager_id]);
      if (nextAssignedTo) recipients.add(nextAssignedTo);
      recipients.delete(user.id);
      for (const recipientId of recipients) {
        createNotification({
          recipientId,
          actorId: user.id,
          projectId: existing.project_id,
          taskId,
          type: 'status_changed',
          title: 'Task Status Updated',
          message: `${user.full_name} changed "${nextTitle}" to ${nextStatus}.`,
        });
      }
    }

    const updatedTask = getEnrichedTask(taskId);
    realtimeHub.scanApproachingDeadlines();
    realtimeHub.broadcastToProject(existing.project_id, 'task:updated', { task: updatedTask });
    realtimeHub.broadcastToProject(existing.project_id, 'activity:created', { activity });
    res.json({ task: updatedTask });
  });

  router.delete('/tasks/:id', (req: AuthenticatedRequest, res) => {
    const taskId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(taskId) as TaskRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (!canManageProject(user.id, existing.project_id, user.role)) {
      res.status(403).json({ error: 'Only project managers or admins can delete tasks.' });
      return;
    }

    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    const activity = logActivity(
      existing.project_id,
      user.id,
      'task_deleted',
      `Deleted task "${existing.title}"`
    );
    realtimeHub.broadcastToProject(existing.project_id, 'task:deleted', {
      taskId,
      projectId: existing.project_id,
    });
    realtimeHub.broadcastToProject(existing.project_id, 'activity:created', { activity });
    res.json({ ok: true });
  });

  // ==================== COMMENTS ====================
  router.get('/tasks/:id/comments', (req: AuthenticatedRequest, res) => {
    const taskId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const task = db
      .prepare('SELECT id, project_id FROM tasks WHERE id = ?')
      .get(taskId) as { id: number; project_id: number } | undefined;
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (!isProjectMember(user.id, task.project_id, user.role)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }

    const comments = db
      .prepare(
        `SELECT c.*, u.full_name AS author_name, u.username AS author_username, u.avatar_color AS author_color, u.role AS author_role
         FROM comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.task_id = ?
         ORDER BY c.created_at ASC`
      )
      .all(taskId);
    res.json({ comments });
  });

  router.post('/tasks/:id/comments', (req: AuthenticatedRequest, res) => {
    const taskId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const task = db
      .prepare(
        `SELECT t.*, p.manager_id, p.title AS project_title
         FROM tasks t JOIN projects p ON p.id = t.project_id
         WHERE t.id = ?`
      )
      .get(taskId) as
      | (TaskRow & { manager_id: number; project_title: string })
      | undefined;

    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (!isProjectMember(user.id, task.project_id, user.role)) {
      res.status(403).json({ error: 'You must be a project member to comment.' });
      return;
    }

    const content = String(req.body?.content ?? '').trim();
    if (!content || content.length > 2000) {
      res.status(400).json({ error: 'Comment content must be between 1 and 2000 characters.' });
      return;
    }

    const result = db
      .prepare('INSERT INTO comments (task_id, author_id, content) VALUES (?, ?, ?)')
      .run(taskId, user.id, content);

    const commentId = Number(result.lastInsertRowid);
    const comment = db
      .prepare(
        `SELECT c.*, u.full_name AS author_name, u.username AS author_username, u.avatar_color AS author_color, u.role AS author_role
         FROM comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.id = ?`
      )
      .get(commentId);

    const activity = logActivity(
      task.project_id,
      user.id,
      'comment_added',
      `Commented on "${task.title}"`,
      taskId
    );

    const recipients = new Set<number>([task.manager_id]);
    if (task.assigned_to) recipients.add(task.assigned_to);
    recipients.delete(user.id);
    for (const recipientId of recipients) {
      createNotification({
        recipientId,
        actorId: user.id,
        projectId: task.project_id,
        taskId,
        type: 'task_comment',
        title: 'New Comment on Task',
        message: `${user.full_name} commented on "${task.title}": ${content.slice(0, 90)}`,
      });
    }

    realtimeHub.broadcastToProject(task.project_id, 'comment:created', {
      taskId,
      comment,
      task: getEnrichedTask(taskId),
    });
    realtimeHub.broadcastToProject(task.project_id, 'activity:created', { activity });
    res.status(201).json({ comment });
  });

  router.patch('/comments/:id', (req: AuthenticatedRequest, res) => {
    const commentId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db
      .prepare(
        `SELECT c.*, t.project_id
         FROM comments c JOIN tasks t ON t.id = c.task_id
         WHERE c.id = ?`
      )
      .get(commentId) as (CommentRow & { project_id: number }) | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Comment not found.' });
      return;
    }
    if (!isProjectMember(user.id, existing.project_id, user.role)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    if (existing.author_id !== user.id) {
      res.status(403).json({ error: 'You can only edit your own comments.' });
      return;
    }

    const content = String(req.body?.content ?? '').trim();
    if (!content || content.length > 2000) {
      res.status(400).json({ error: 'Comment content must be between 1 and 2000 characters.' });
      return;
    }

    db.prepare(
      `UPDATE comments SET content = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
    ).run(content, commentId);

    const comment = db
      .prepare(
        `SELECT c.*, u.full_name AS author_name, u.username AS author_username, u.avatar_color AS author_color, u.role AS author_role
         FROM comments c JOIN users u ON u.id = c.author_id WHERE c.id = ?`
      )
      .get(commentId);

    realtimeHub.broadcastToProject(existing.project_id, 'comment:updated', {
      taskId: existing.task_id,
      comment,
    });
    res.json({ comment });
  });

  router.delete('/comments/:id', (req: AuthenticatedRequest, res) => {
    const commentId = Number(req.params.id);
    const user = req.user!;
    const db = getDb();

    const existing = db
      .prepare(
        `SELECT c.*, t.project_id
         FROM comments c JOIN tasks t ON t.id = c.task_id
         WHERE c.id = ?`
      )
      .get(commentId) as (CommentRow & { project_id: number }) | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Comment not found.' });
      return;
    }
    if (!isProjectMember(user.id, existing.project_id, user.role)) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    if (
      existing.author_id !== user.id &&
      !canManageProject(user.id, existing.project_id, user.role)
    ) {
      res.status(403).json({ error: 'You can only delete your own comments.' });
      return;
    }

    db.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
    realtimeHub.broadcastToProject(existing.project_id, 'comment:deleted', {
      taskId: existing.task_id,
      commentId,
      task: getEnrichedTask(existing.task_id),
    });
    res.json({ ok: true });
  });

  // ==================== NOTIFICATIONS ====================
  router.get('/notifications', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    realtimeHub.scanApproachingDeadlines();

    const notifications = db
      .prepare(
        `SELECT n.*, u.full_name AS actor_name, p.title AS project_title
         FROM notifications n
         LEFT JOIN users u ON u.id = n.actor_id
         LEFT JOIN projects p ON p.id = n.project_id
         WHERE n.recipient_id = ?
         ORDER BY n.created_at DESC
         LIMIT 60`
      )
      .all(user.id);

    const unreadRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM notifications WHERE recipient_id = ? AND is_read = 0')
      .get(user.id) as { cnt: number };

    res.json({ notifications, unread_count: unreadRow.cnt });
  });

  router.post('/notifications/:id/read', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const notifId = Number(req.params.id);

    const resUpdate = db
      .prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND recipient_id = ?')
      .run(notifId, user.id);

    if (resUpdate.changes === 0) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    db.prepare('UPDATE notifications SET is_read = 1 WHERE recipient_id = ?').run(user.id);
    res.json({ ok: true });
  });

  // ==================== TEAM & DASHBOARD ====================
  router.get('/team', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;

    let accessibleProjects: Array<{ id: number; title: string }>;
    if (user.role === 'admin') {
      accessibleProjects = db.prepare('SELECT id, title FROM projects').all() as typeof accessibleProjects;
    } else {
      accessibleProjects = db
        .prepare(
          `SELECT DISTINCT p.id, p.title
           FROM projects p
           LEFT JOIN project_memberships pm ON pm.project_id = p.id
           WHERE p.manager_id = ? OR pm.user_id = ?`
        )
        .all(user.id, user.id) as typeof accessibleProjects;
    }

    const projectIds = projectId
      ? accessibleProjects.filter((p) => p.id === projectId).map((p) => p.id)
      : accessibleProjects.map((p) => p.id);

    if (projectIds.length === 0) {
      res.json({ members: [], activities: [] });
      return;
    }

    const placeholders = projectIds.map(() => '?').join(',');
    const memberRows = db
      .prepare(
        `SELECT DISTINCT u.id, u.username, u.email, u.full_name, u.role, u.avatar_color, u.job_title, u.bio
         FROM users u
         JOIN project_memberships pm ON pm.user_id = u.id
         WHERE pm.project_id IN (${placeholders})
         ORDER BY u.full_name ASC`
      )
      .all(...projectIds) as Array<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      role: string;
      avatar_color: string;
      job_title: string;
      bio: string;
    }>;

    const enriched = memberRows
      .filter(
        (m) =>
          !q ||
          m.full_name.toLowerCase().includes(q) ||
          m.username.toLowerCase().includes(q) ||
          m.email.toLowerCase().includes(q) ||
          m.job_title.toLowerCase().includes(q)
      )
      .map((m) => {
        const stats = db
          .prepare(
            `SELECT
               COUNT(*) AS assigned_tasks,
               SUM(CASE WHEN status = 'Done' THEN 1 ELSE 0 END) AS completed_tasks,
               SUM(CASE WHEN status != 'Done' THEN 1 ELSE 0 END) AS pending_tasks
             FROM tasks
             WHERE project_id IN (${placeholders}) AND assigned_to = ?`
          )
          .get(...projectIds, m.id) as {
          assigned_tasks: number;
          completed_tasks: number | null;
          pending_tasks: number | null;
        };

        const memberProjects = db
          .prepare(
            `SELECT p.id, p.title, pm.role AS project_role
             FROM project_memberships pm
             JOIN projects p ON p.id = pm.project_id
             WHERE pm.user_id = ? AND pm.project_id IN (${placeholders})`
          )
          .all(m.id, ...projectIds);

        return {
          ...m,
          assigned_tasks: stats.assigned_tasks || 0,
          completed_tasks: stats.completed_tasks || 0,
          pending_tasks: stats.pending_tasks || 0,
          projects: memberProjects,
        };
      });

    const activities = db
      .prepare(
        `SELECT a.*, u.full_name AS actor_name, u.username AS actor_username, p.title AS project_title
         FROM activity_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         JOIN projects p ON p.id = a.project_id
         WHERE a.project_id IN (${placeholders})
         ORDER BY a.created_at DESC
         LIMIT 25`
      )
      .all(...projectIds);

    res.json({ members: enriched, activities });
  });

  router.post('/demo/seed', (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (!canCreateProject(user.role)) {
      res.status(403).json({ error: 'Only Project Managers or Administrators can add sample data.' });
      return;
    }

    const db = getDb();
    const today = new Date().toISOString().slice(0, 10);
    const dueDate = (daysFromNow: number) =>
      new Date(Date.now() + daysFromNow * 86400 * 1000).toISOString().slice(0, 10);
    const sampleProjects = [
      {
        title: 'Website Refresh',
        description: 'A sample project to explore planning and tracking work in TaskFlow.',
        status: 'Active',
        tasks: [
          { title: 'Collect homepage requirements', priority: 'High', status: 'Done', dueIn: -2 },
          { title: 'Create updated page layout', priority: 'High', status: 'In Progress', dueIn: 2 },
          { title: 'Review mobile experience', priority: 'Medium', status: 'To Do', dueIn: 5 },
        ],
      },
      {
        title: 'Team Workflow Setup',
        description: 'A second sample project with tasks in different workflow stages.',
        status: 'Planning',
        tasks: [
          { title: 'Map the project workflow', priority: 'Medium', status: 'In Review', dueIn: 3 },
          { title: 'Prepare launch checklist', priority: 'Urgent', status: 'To Do', dueIn: 1 },
        ],
      },
    ] as const;

    let taskCount = 0;
    const projectIds: number[] = [];

    db.exec('BEGIN IMMEDIATE');
    try {
      const alreadySeeded = db
        .prepare('SELECT user_id FROM demo_workspace_seeds WHERE user_id = ?')
        .get(user.id);
      const existingProject = db
        .prepare(
          `SELECT p.id FROM projects p
           LEFT JOIN project_memberships pm ON pm.project_id = p.id
           WHERE p.manager_id = ? OR pm.user_id = ?
           LIMIT 1`
        )
        .get(user.id, user.id);
      if (alreadySeeded || existingProject) throw new DemoWorkspaceNotAvailableError();

      for (const sample of sampleProjects) {
        const projectResult = db
          .prepare(
            `INSERT INTO projects (title, description, start_date, due_date, status, manager_id, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            sample.title,
            sample.description,
            dueDate(-10),
            dueDate(30),
            sample.status,
            user.id,
            user.id
          );
        const projectId = Number(projectResult.lastInsertRowid);
        projectIds.push(projectId);

        db.prepare(
          `INSERT INTO project_memberships (project_id, user_id, role, added_by)
           VALUES (?, ?, 'manager', ?)`
        ).run(projectId, user.id, user.id);
        logActivity(projectId, user.id, 'project_created', `Created project "${sample.title}"`);

        for (const [position, task] of sample.tasks.entries()) {
          const taskResult = db
            .prepare(
              `INSERT INTO tasks
               (project_id, title, description, assigned_to, created_by, priority, status, start_date, due_date, position)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              projectId,
              task.title,
              'Sample task: edit or delete it whenever you are ready.',
              user.id,
              user.id,
              task.priority,
              task.status,
              dueDate(task.dueIn - 7),
              dueDate(task.dueIn),
              position + 1
            );
          const taskId = Number(taskResult.lastInsertRowid);
          taskCount += 1;
          logActivity(
            projectId,
            user.id,
            'task_created',
            `Created task "${task.title}" (${task.priority} priority)`,
            taskId
          );
        }
      }

      db.prepare('INSERT INTO demo_workspace_seeds (user_id) VALUES (?)').run(user.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      if (error instanceof DemoWorkspaceNotAvailableError) {
        res.status(409).json({ error: 'Sample data is only available for an empty workspace.' });
        return;
      }
      throw error;
    }

    realtimeHub.scanApproachingDeadlines();
    for (const projectId of projectIds) {
      realtimeHub.broadcastToProject(projectId, 'activity:created', {
        projectId,
        message: 'Sample project and tasks added.',
      });
    }
    res.status(201).json({ created: { projects: projectIds.length, tasks: taskCount } });
  });

  router.get('/dashboard', (req: AuthenticatedRequest, res) => {
    const db = getDb();
    const user = req.user!;
    realtimeHub.scanApproachingDeadlines();

    let projects: ProjectRow[];
    if (user.role === 'admin') {
      projects = db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as unknown as ProjectRow[];
    } else {
      projects = db
        .prepare(
          `SELECT DISTINCT p.*
           FROM projects p
           LEFT JOIN project_memberships pm ON pm.project_id = p.id
           WHERE p.manager_id = ? OR pm.user_id = ?
           ORDER BY p.updated_at DESC`
        )
        .all(user.id, user.id) as unknown as ProjectRow[];
    }

    if (projects.length === 0) {
      const demoSeed = db
        .prepare('SELECT user_id FROM demo_workspace_seeds WHERE user_id = ?')
        .get(user.id);
      res.json({
        demo_available: canCreateProject(user.role) && !demoSeed,
        kpis: {
          total_projects: 0,
          active_projects: 0,
          completed_projects: 0,
          total_tasks: 0,
          pending_tasks: 0,
          in_progress_tasks: 0,
          in_review_tasks: 0,
          completed_tasks: 0,
          overdue_tasks: 0,
        },
        upcoming_deadlines: [],
        recent_activities: [],
        charts: {
          project_progress: [],
          status_distribution: { 'To Do': 0, 'In Progress': 0, 'In Review': 0, Done: 0 },
          priority_distribution: { Low: 0, Medium: 0, High: 0, Urgent: 0 },
          team_completion: [],
        },
      });
      return;
    }

    const projectIds = projects.map((p) => p.id);
    const placeholders = projectIds.map(() => '?').join(',');
    const tasks = db
      .prepare(
        `SELECT t.*, p.title AS project_title, u.full_name AS assignee_name
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN users u ON u.id = t.assigned_to
         WHERE t.project_id IN (${placeholders})`
      )
      .all(...projectIds) as unknown as Array<
      TaskRow & { project_title: string; assignee_name: string | null }
    >;

    const today = new Date().toISOString().slice(0, 10);
    const nextWeek = new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10);

    const statusDist = { 'To Do': 0, 'In Progress': 0, 'In Review': 0, Done: 0 };
    const priorityDist = { Low: 0, Medium: 0, High: 0, Urgent: 0 };
    let overdue = 0;

    for (const t of tasks) {
      statusDist[t.status] = (statusDist[t.status] ?? 0) + 1;
      priorityDist[t.priority] = (priorityDist[t.priority] ?? 0) + 1;
      if (t.due_date && t.due_date < today && t.status !== 'Done') {
        overdue += 1;
      }
    }

    const projectProgress = projects.slice(0, 8).map((p) => {
      const pTasks = tasks.filter((t) => t.project_id === p.id);
      const done = pTasks.filter((t) => t.status === 'Done').length;
      const total = pTasks.length;
      return {
        id: p.id,
        title: p.title,
        total,
        done,
        percent: total > 0 ? Math.round((done / total) * 100) : 0,
      };
    });

    const teamCompletion = db
      .prepare(
        `SELECT u.id, u.full_name, u.username,
                COUNT(t.id) AS assigned,
                SUM(CASE WHEN t.status = 'Done' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN t.status != 'Done' THEN 1 ELSE 0 END) AS pending
         FROM project_memberships pm
         JOIN users u ON u.id = pm.user_id
        LEFT JOIN tasks t ON t.assigned_to = u.id AND t.project_id = pm.project_id
         WHERE pm.project_id IN (${placeholders})
         GROUP BY u.id
         ORDER BY completed DESC, assigned DESC
         LIMIT 10`
      )
      .all(...projectIds);

    const upcomingDeadlines = tasks
      .filter((t) => t.status !== 'Done' && t.due_date && t.due_date >= today && t.due_date <= nextWeek)
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''))
      .slice(0, 8);

    const recentActivities = db
      .prepare(
        `SELECT a.*, u.full_name AS actor_name, u.username AS actor_username, u.avatar_color AS actor_color, p.title AS project_title
         FROM activity_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         JOIN projects p ON p.id = a.project_id
         WHERE a.project_id IN (${placeholders})
         ORDER BY a.created_at DESC
         LIMIT 15`
      )
      .all(...projectIds);

    res.json({
      demo_available: false,
      kpis: {
        total_projects: projects.length,
        active_projects: projects.filter((p) => p.status === 'Active').length,
        completed_projects: projects.filter((p) => p.status === 'Completed').length,
        total_tasks: tasks.length,
        pending_tasks: statusDist['To Do'],
        in_progress_tasks: statusDist['In Progress'],
        in_review_tasks: statusDist['In Review'],
        completed_tasks: statusDist.Done,
        overdue_tasks: overdue,
      },
      upcoming_deadlines: upcomingDeadlines,
      recent_activities: recentActivities,
      charts: {
        project_progress: projectProgress,
        status_distribution: statusDist,
        priority_distribution: priorityDist,
        team_completion: teamCompletion,
      },
    });
  });

  return router;
}
