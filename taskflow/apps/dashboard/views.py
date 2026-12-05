from datetime import timedelta
from django.contrib.auth.decorators import login_required
from django.db.models import Count, Q
from django.shortcuts import render
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.response import Response
from apps.accounts.models import User
from apps.projects.models import ActivityLog, Project
from apps.projects.serializers import ActivityLogSerializer
from apps.tasks.models import Task
from apps.tasks.serializers import TaskSerializer


def _authorized_projects(user):
    if user.role == 'admin':
        return Project.objects.all()
    return Project.objects.filter(Q(manager=user) | Q(memberships__user=user)).distinct()


def _build_dashboard_payload(user):
    today = timezone.localdate()
    next_week = today + timedelta(days=7)
    projects = _authorized_projects(user)
    tasks = Task.objects.filter(project__in=projects).select_related('project', 'assigned_to')

    status_dist = {
        'To Do': tasks.filter(status=Task.Status.TODO).count(),
        'In Progress': tasks.filter(status=Task.Status.IN_PROGRESS).count(),
        'In Review': tasks.filter(status=Task.Status.IN_REVIEW).count(),
        'Done': tasks.filter(status=Task.Status.DONE).count(),
    }
    priority_dist = {
        'Low': tasks.filter(priority=Task.Priority.LOW).count(),
        'Medium': tasks.filter(priority=Task.Priority.MEDIUM).count(),
        'High': tasks.filter(priority=Task.Priority.HIGH).count(),
        'Urgent': tasks.filter(priority=Task.Priority.URGENT).count(),
    }
    overdue = tasks.filter(due_date__lt=today).exclude(status=Task.Status.DONE).count()
    upcoming = tasks.filter(due_date__gte=today, due_date__lte=next_week).exclude(status=Task.Status.DONE)[:8]
    activities = ActivityLog.objects.filter(project__in=projects).select_related('actor', 'project')[:15]

    project_progress = []
    for p in projects[:8]:
        total = p.tasks.count()
        done = p.tasks.filter(status=Task.Status.DONE).count()
        project_progress.append({
            'id': p.id,
            'title': p.title,
            'total': total,
            'done': done,
            'percent': round((done / total) * 100) if total else 0,
        })

    team_rows = (
        User.objects.filter(project_memberships__project__in=projects)
        .distinct()
        .annotate(
            assigned=Count('assigned_tasks', filter=Q(assigned_tasks__project__in=projects), distinct=True),
            completed=Count(
                'assigned_tasks',
                filter=Q(assigned_tasks__project__in=projects, assigned_tasks__status=Task.Status.DONE),
                distinct=True,
            ),
        )[:10]
    )
    team_completion = [
        {
            'id': u.id,
            'full_name': u.full_name,
            'username': u.username,
            'assigned': u.assigned,
            'completed': u.completed,
            'pending': max(0, u.assigned - u.completed),
        }
        for u in team_rows
    ]

    return {
        'kpis': {
            'total_projects': projects.count(),
            'active_projects': projects.filter(status=Project.Status.ACTIVE).count(),
            'completed_projects': projects.filter(status=Project.Status.COMPLETED).count(),
            'total_tasks': tasks.count(),
            'pending_tasks': status_dist['To Do'],
            'in_progress_tasks': status_dist['In Progress'],
            'in_review_tasks': status_dist['In Review'],
            'completed_tasks': status_dist['Done'],
            'overdue_tasks': overdue,
        },
        'upcoming_deadlines': TaskSerializer(upcoming, many=True).data,
        'recent_activities': ActivityLogSerializer(activities, many=True).data,
        'charts': {
            'project_progress': project_progress,
            'status_distribution': status_dist,
            'priority_distribution': priority_dist,
            'team_completion': team_completion,
        },
    }


@api_view(['GET'])
def api_dashboard(request):
    return Response(_build_dashboard_payload(request.user))


@login_required
def index_view(request):
    payload = _build_dashboard_payload(request.user)
    return render(request, 'dashboard/index.html', {'dashboard': payload})
