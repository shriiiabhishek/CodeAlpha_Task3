from django.contrib.auth.decorators import login_required
from django.db.models import Q
from django.shortcuts import render
from rest_framework import viewsets
from rest_framework.exceptions import PermissionDenied
from apps.accounts.permissions import can_manage_project, is_project_member
from apps.notifications.models import Notification
from apps.projects.broadcast import broadcast_project_event, broadcast_user_notification
from apps.projects.models import ActivityLog
from .models import Task
from .serializers import TaskSerializer


class TaskViewSet(viewsets.ModelViewSet):
    serializer_class = TaskSerializer

    def get_queryset(self):
        user = self.request.user
        if user.role == 'admin':
            qs = Task.objects.select_related('project', 'assigned_to').all()
        else:
            qs = Task.objects.select_related('project', 'assigned_to').filter(
                Q(project__manager=user) | Q(project__memberships__user=user)
            ).distinct()

        q = self.request.query_params.get('q', '').strip()
        project_id = self.request.query_params.get('project_id')
        status_val = self.request.query_params.get('status')
        priority_val = self.request.query_params.get('priority')
        if q:
            qs = qs.filter(Q(title__icontains=q) | Q(description__icontains=q))
        if project_id:
            qs = qs.filter(project_id=project_id)
        if status_val:
            qs = qs.filter(status=status_val)
        if priority_val:
            qs = qs.filter(priority=priority_val)
        return qs

    def perform_create(self, serializer):
        project = serializer.validated_data['project']
        if not can_manage_project(self.request.user, project):
            raise PermissionDenied('Only project managers or admins can create tasks.')
        task = serializer.save(created_by=self.request.user)
        ActivityLog.objects.create(
            project=project,
            task=task,
            actor=self.request.user,
            action='task_created',
            details=f'Created task "{task.title}"',
        )
        if task.assigned_to and task.assigned_to_id != self.request.user.id:
            notif = Notification.objects.create(
                recipient=task.assigned_to,
                actor=self.request.user,
                project=project,
                task=task,
                type=Notification.NotificationType.TASK_ASSIGNED,
                title='New Task Assigned',
                message=f'{self.request.user.full_name} assigned "{task.title}" to you.',
            )
            broadcast_user_notification(
                task.assigned_to_id,
                {'id': notif.id, 'title': notif.title, 'message': notif.message},
            )
        broadcast_project_event(project.id, 'task:created', {'task': TaskSerializer(task).data})

    def perform_update(self, serializer):
        task = self.get_object()
        if not is_project_member(self.request.user, task.project):
            raise PermissionDenied('Access denied.')

        is_manager = can_manage_project(self.request.user, task.project)
        if not is_manager and task.assigned_to_id != self.request.user.id:
            raise PermissionDenied('You cannot modify another user’s task.')

        if not is_manager:
            restricted = {'title', 'description', 'assigned_to', 'priority', 'start_date', 'due_date', 'project'}
            if any(field in self.request.data for field in restricted):
                raise PermissionDenied('Team members can only update status on tasks assigned to them.')

        old_status = task.status
        old_assignee = task.assigned_to_id
        updated = serializer.save()

        ActivityLog.objects.create(
            project=updated.project,
            task=updated,
            actor=self.request.user,
            action='task_updated',
            details=f'Updated "{updated.title}" ({updated.status})',
        )
        if updated.assigned_to and updated.assigned_to_id != old_assignee and updated.assigned_to_id != self.request.user.id:
            notif = Notification.objects.create(
                recipient=updated.assigned_to,
                actor=self.request.user,
                project=updated.project,
                task=updated,
                type=Notification.NotificationType.TASK_ASSIGNED,
                title='Task Assigned',
                message=f'{self.request.user.full_name} assigned "{updated.title}" to you.',
            )
            broadcast_user_notification(
                updated.assigned_to_id,
                {'id': notif.id, 'title': notif.title, 'message': notif.message},
            )
        if updated.status != old_status:
            recipients = {updated.project.manager_id}
            if updated.assigned_to_id:
                recipients.add(updated.assigned_to_id)
            recipients.discard(self.request.user.id)
            for rid in recipients:
                notif = Notification.objects.create(
                    recipient_id=rid,
                    actor=self.request.user,
                    project=updated.project,
                    task=updated,
                    type=Notification.NotificationType.STATUS_CHANGED,
                    title='Task Status Updated',
                    message=f'{self.request.user.full_name} moved "{updated.title}" to {updated.status}.',
                )
                broadcast_user_notification(rid, {'id': notif.id, 'title': notif.title, 'message': notif.message})

        broadcast_project_event(updated.project_id, 'task:updated', {'task': TaskSerializer(updated).data})

    def perform_destroy(self, instance):
        if not can_manage_project(self.request.user, instance.project):
            raise PermissionDenied('Only project managers or admins can delete tasks.')
        pid = instance.project_id
        tid = instance.id
        instance.delete()
        broadcast_project_event(pid, 'task:deleted', {'taskId': tid, 'projectId': pid})


@login_required
def task_list_view(request):
    tasks = Task.objects.select_related('project', 'assigned_to').filter(
        Q(project__manager=request.user) | Q(project__memberships__user=request.user)
    ).distinct()
    return render(request, 'tasks/task_list.html', {'tasks': tasks})
