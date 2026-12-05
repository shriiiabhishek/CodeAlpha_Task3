# TaskFlow — Collaborative Project Management System

**Copyright © 2026 Abhishek Shrivastava. All India Rights Reserved.**

## 1. Project Introduction
TaskFlow is a full-stack collaborative project management platform inspired by Trello, Asana, and Linear. It centralizes project planning, Kanban task tracking, team collaboration, real-time WebSocket synchronization, notifications, analytics, and multi-language accessibility.

## 2. Problem Statement
Student teams and engineering groups frequently struggle with fragmented spreadsheets, delayed status updates, and scattered communication channels. TaskFlow solves this by uniting task assignments, role-based permissions, threaded comments, live Kanban boards, deadline reminders, and real-time analytics in one secure workspace.

## 3. Project Objectives
- Support independent multi-user registration, authentication, and role-based access control (Admin, Project Manager, Team Member).
- Enforce strict backend privacy so users only view and collaborate on authorized projects.
- Provide drag-and-drop Kanban boards persisted in a relational database and synchronized via WebSockets.
- Deliver real-time notifications, approaching-deadline reminders, and Chart.js project analytics.
- Support 6 languages: English, Hindi (हिन्दी), Marathi (मराठी), Gujarati (ગુજરાતી), Tamil (தமிழ்), and Kannada (ಕನ್ನಡ).

## 4. Features
- Complete authentication (Register, Login, Logout, Password Reset, Profile Edit, Change Password).
- Project management (Create, Edit, Delete, Search, Filter, Sort, Member Management).
- Task management (Create, Edit, Delete, Assign to project members, Priority, Status, Due-date validation).
- Interactive Kanban board with drag-and-drop and optimistic rollback on backend errors.
- Task comments & activity log history.
- Notification bell, unread count, mark read / mark all read, deduplicated deadline reminders.
- Real-time WebSocket updates across connected sessions.
- Database-driven Chart.js analytics dashboard.

## 5. Technology Stack
- **Frontend**: HTML5, CSS3, Vanilla JavaScript, Bootstrap 5, Bootstrap Icons, Chart.js
- **Backend**: Python 3.11+, Django 5.1, Django REST Framework, Django Channels, Daphne
- **Database**: PostgreSQL (production via `DATABASE_URL`) / SQLite (local development)
- **Real-Time Layer**: Redis (`REDIS_URL` + `channels-redis`) / `InMemoryChannelLayer` (local fallback)

## 6. Database Architecture
Core relational models: `User`, `UserProfile`, `Project`, `ProjectMembership` (unique `(project, user)`), `Task`, `Comment`, `Notification` (unique `event_key` for deduplicated deadline alerts), and `ActivityLog`.

## 7. Installation & Setup
```bash
cd taskflow
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
```

### Database Setup & Migrations
- For **SQLite (local)**: leave `DATABASE_URL=` blank in `.env`.
- For **PostgreSQL (production)**: set `DATABASE_URL=postgresql://user:password@localhost:5432/taskflow_db`.

```bash
python manage.py makemigrations
python manage.py migrate
python manage.py createsuperuser
```

## 8. Execution & WebSocket Configuration
- **Local Development (with InMemoryChannelLayer if Redis is unavailable)**:
  ```bash
  python manage.py runserver
  ```
- **Production ASGI with Redis**:
  Set `REDIS_URL=redis://127.0.0.1:6379/0` in `.env`, then run:
  ```bash
  daphne -b 0.0.0.0 -p 8000 config.asgi:application
  ```
- **Deadline Reminder Scheduler (cron / periodic task)**:
  ```bash
  python manage.py send_deadline_reminders
  ```

## 9. Testing
```bash
python manage.py test tests
```

## 10. API Endpoints
- `POST /api/auth/register/`, `POST /api/auth/login/`, `POST /api/auth/logout/`, `GET/PATCH /api/auth/profile/`
- `GET/POST /api/projects/`, `GET/PATCH/DELETE /api/projects/{id}/`, `GET/POST /api/projects/{id}/members/`, `DELETE /api/projects/{id}/members/{member_id}/`
- `GET/POST /api/tasks/`, `GET/PATCH/DELETE /api/tasks/{id}/`
- `GET/POST /api/comments/`, `PATCH/DELETE /api/comments/{id}/`
- `GET /api/notifications/`, `POST /api/notifications/{id}/read/`, `POST /api/notifications/read-all/`
- `GET /api/dashboard/`

## 11. Screenshots
*(Capture screenshots of Dashboard, Kanban Board, Task Modal, and Multi-language UI after deployment.)*

## 12. Future Improvements
- File attachments on tasks and comments via S3/Cloud Storage.
- Email/SMTP and push notifications integration.
- Sprint burndown charts and CSV/PDF reporting.
