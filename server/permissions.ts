import { getDb } from './db.ts';
import type { UserRole } from './types.ts';

export function canCreateProject(role: UserRole): boolean {
  return role === 'admin' || role === 'project_manager';
}

export function isProjectMember(userId: number, projectId: number, role: UserRole): boolean {
  if (role === 'admin') return true;
  const db = getDb();
  const project = db
    .prepare('SELECT id, manager_id FROM projects WHERE id = ?')
    .get(projectId) as { id: number; manager_id: number } | undefined;
  if (!project) return false;
  if (project.manager_id === userId) return true;
  const membership = db
    .prepare('SELECT id FROM project_memberships WHERE project_id = ? AND user_id = ?')
    .get(projectId, userId);
  return Boolean(membership);
}

export function canManageProject(userId: number, projectId: number, role: UserRole): boolean {
  if (role === 'admin') return true;
  const db = getDb();
  const project = db
    .prepare('SELECT id, manager_id FROM projects WHERE id = ?')
    .get(projectId) as { id: number; manager_id: number } | undefined;
  if (!project) return false;
  if (project.manager_id === userId) return true;
  const membership = db
    .prepare("SELECT id FROM project_memberships WHERE project_id = ? AND user_id = ? AND role = 'manager'")
    .get(projectId, userId);
  return Boolean(membership);
}
