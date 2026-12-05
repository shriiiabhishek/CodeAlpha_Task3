from datetime import timedelta
from django.db import IntegrityError
from django.utils import timezone
from apps.projects.broadcast import broadcast_user_notification
from apps.tasks.models import Task
from .models import Notification


def generate_deadline_reminders() -> int:
    today = timezone.localdate()
    horizon = today + timedelta(days=2)
    tasks = (
        Task.objects.select_related('project', 'assigned_to')
        .filter(
            assigned_to__isnull=False,
            due_date__isnull=False,
            due_date__gte=today,
            due_date__lte=horizon,
        )
        .exclude(status=Task.Status.DONE)
    )
    created = 0
    for task in tasks:
        event_key = f'deadline:{task.id}:{task.due_date.isoformat()}'
        if Notification.objects.filter(event_key=event_key).exists():
            continue
        try:
            notif = Notification.objects.create(
                recipient=task.assigned_to,
                project=task.project,
                task=task,
                type=Notification.NotificationType.DEADLINE_APPROACHING,
                title='Deadline Approaching',
                message=f'Task "{task.title}" in {task.project.title} is due on {task.due_date}.',
                event_key=event_key,
            )
            created += 1
            broadcast_user_notification(
                task.assigned_to_id,
                {'id': notif.id, 'title': notif.title, 'message': notif.message},
            )
        except IntegrityError:
            continue
    return created
