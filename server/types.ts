export type UserRole = 'admin' | 'project_manager' | 'team_member';
export type LanguageCode = 'en' | 'hi' | 'mr' | 'gu' | 'ta' | 'kn';
export type ProjectStatus = 'Planning' | 'Active' | 'On Hold' | 'Completed';
export type TaskPriority = 'Low' | 'Medium' | 'High' | 'Urgent';
export type TaskStatus = 'To Do' | 'In Progress' | 'In Review' | 'Done';

export interface SafeUser {
  id: number;
  username: string;
  email: string;
  full_name: string;
  role: UserRole;
  preferred_language: LanguageCode;
  avatar_color: string;
  bio: string;
  job_title: string;
  phone: string;
  created_at: string;
  updated_at: string;
}

export interface UserRow extends SafeUser {
  password_hash: string;
}

export interface ProjectRow {
  id: number;
  title: string;
  description: string;
  start_date: string | null;
  due_date: string | null;
  status: ProjectStatus;
  manager_id: number;
  created_by: number;
  created_at: string;
  updated_at: string;
}

export interface TaskRow {
  id: number;
  project_id: number;
  title: string;
  description: string;
  assigned_to: number | null;
  created_by: number;
  priority: TaskPriority;
  status: TaskStatus;
  start_date: string | null;
  due_date: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface CommentRow {
  id: number;
  task_id: number;
  author_id: number;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationRow {
  id: number;
  recipient_id: number;
  actor_id: number | null;
  project_id: number | null;
  task_id: number | null;
  type: string;
  title: string;
  message: string;
  is_read: number;
  event_key: string | null;
  created_at: string;
}

export interface ActivityLogRow {
  id: number;
  project_id: number;
  task_id: number | null;
  actor_id: number | null;
  action: string;
  details: string;
  created_at: string;
}
