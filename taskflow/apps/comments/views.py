from django.db.models import Q
from rest_framework import viewsets
from rest_framework.exceptions import PermissionDenied
from apps.accounts.permissions import can_manage_project, is_project_member
from apps.notifications.models import Notification
from apps.projects.broadcast import broadcast_project_event, broadcast_user_notification
from apps.projects.models import ActivityLog
from .models import Comment
from .serializers import CommentSerializer


class CommentViewSet(viewsets.ModelViewSet):
    serializer_class = CommentSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Comment.objects.select_related('task', 'task__project', 'author')
        if user.role != 'admin':
            qs = qs.filter(
                Q(task__project__manager=user) | Q(task__project__memberships__user=user)
            ).distinct()
        task_id = self.request.query_params.get('task_id')
        if task_id:
            qs = qs.filter(task_id=task_id)
        return qs

    def perform_create(self, serializer):
        task = serializer.validated_data['task']
        if not is_project_member(self.request.user, task.project):
            raise PermissionDenied('You must be a project member to comment.')
        comment = serializer.save(author=self.request.user)
        ActivityLog.objects.create(
            project=task.project,
            task=task,
            actor=self.request.user,
            action='comment_added',
            details=f'Commented on "{task.title}"',
        )
        recipients = {task.project.manager_id}
        if task.assigned_to_id:
            recipients.add(task.assigned_to_id)
        recipients.discard(self.request.user.id)
        for rid in recipients:
            notif = Notification.objects.create(
                recipient_id=rid,
                actor=self.request.user,
                project=task.project,
                task=task,
                type=Notification.NotificationType.TASK_COMMENT,
                title='New Comment on Task',
                message=f'{self.request.user.full_name} commented on "{task.title}".',
            )
            broadcast_user_notification(rid, {'id': notif.id, 'title': notif.title, 'message': notif.message})
        broadcast_project_event(
            task.project_id,
            'comment:created',
            {'taskId': task.id, 'comment': CommentSerializer(comment).data},
        )

    def perform_update(self, serializer):
        comment = self.get_object()
        if not is_project_member(self.request.user, comment.task.project) or comment.author_id != self.request.user.id:
            raise PermissionDenied('You can only edit your own comments.')
        updated = serializer.save()
        broadcast_project_event(
            updated.task.project_id,
            'comment:updated',
            {'taskId': updated.task_id, 'comment': CommentSerializer(updated).data},
        )

    def perform_destroy(self, instance):
        if not is_project_member(self.request.user, instance.task.project):
            raise PermissionDenied('Forbidden.')
        if instance.author_id != self.request.user.id and not can_manage_project(self.request.user, instance.task.project):
            raise PermissionDenied('You can only delete your own comments.')
        pid = instance.task.project_id
        tid = instance.task_id
        cid = instance.id
        instance.delete()
        broadcast_project_event(pid, 'comment:deleted', {'taskId': tid, 'commentId': cid})
