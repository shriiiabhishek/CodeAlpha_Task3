from django.contrib.auth.decorators import login_required
from django.db.models import Q
from django.http import HttpResponseForbidden
from django.shortcuts import get_object_or_404, render
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from apps.accounts.models import User
from apps.accounts.permissions import CanCreateProject, can_manage_project, is_project_member
from apps.notifications.models import Notification
from .broadcast import broadcast_project_event, broadcast_user_notification
from .models import ActivityLog, Project, ProjectMembership
from .serializers import ActivityLogSerializer, ProjectMembershipSerializer, ProjectSerializer


def _accessible_projects_queryset(user):
    if user.role == 'admin':
        return Project.objects.all()
    return Project.objects.filter(Q(manager=user) | Q(memberships__user=user)).distinct()


class ProjectViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectSerializer
    permission_classes = [CanCreateProject]

    def get_queryset(self):
        qs = _accessible_projects_queryset(self.request.user)
        q = self.request.query_params.get('q', '').strip()
        status_filter = self.request.query_params.get('status', '').strip()
        sort_by = self.request.query_params.get('sort', '-updated_at')
        if q:
            qs = qs.filter(Q(title__icontains=q) | Q(description__icontains=q))
        if status_filter:
            qs = qs.filter(status=status_filter)
        if sort_by in ('title', 'due_date', 'created_at', '-updated_at'):
            qs = qs.order_by(sort_by)
        return qs

    def perform_create(self, serializer):
        project = serializer.save(manager=self.request.user, created_by=self.request.user)
        ProjectMembership.objects.get_or_create(
            project=project,
            user=self.request.user,
            defaults={'role': ProjectMembership.MemberRole.MANAGER, 'added_by': self.request.user},
        )
        ActivityLog.objects.create(
            project=project,
            actor=self.request.user,
            action='project_created',
            details=f'Created project "{project.title}"',
        )

    def perform_update(self, serializer):
        project = self.get_object()
        if not can_manage_project(self.request.user, project):
            raise PermissionDenied('Only project managers or admins can edit this project.')
        updated = serializer.save()
        ActivityLog.objects.create(
            project=updated,
            actor=self.request.user,
            action='project_updated',
            details=f'Updated project "{updated.title}"',
        )
        broadcast_project_event(updated.id, 'project:updated', {'project': ProjectSerializer(updated).data})

    def perform_destroy(self, instance):
        if not can_manage_project(self.request.user, instance):
            raise PermissionDenied('Only project managers or admins can delete this project.')
        instance.delete()

    @action(detail=True, methods=['get', 'post'], url_path='members')
    def members(self, request, pk=None):
        project = self.get_object()
        if not is_project_member(request.user, project):
            raise PermissionDenied('Access denied.')

        if request.method == 'GET':
            qs = project.memberships.select_related('user').all()
            return Response({'members': ProjectMembershipSerializer(qs, many=True).data})

        if not can_manage_project(request.user, project):
            raise PermissionDenied('Only managers can add project members.')

        identifier = str(request.data.get('identifier', '')).strip()
        user_id = request.data.get('user_id')
        target = (
            User.objects.filter(pk=user_id).first()
            if user_id
            else User.objects.filter(Q(username=identifier) | Q(email__iexact=identifier)).first()
        )
        if not target:
            return Response({'error': 'User not found.'}, status=status.HTTP_404_NOT_FOUND)

        if ProjectMembership.objects.filter(project=project, user=target).exists():
            return Response({'error': 'User is already a member.'}, status=status.HTTP_409_CONFLICT)

        ProjectMembership.objects.create(
            project=project, user=target, role=ProjectMembership.MemberRole.MEMBER, added_by=request.user
        )
        ActivityLog.objects.create(
            project=project,
            actor=request.user,
            action='member_added',
            details=f'Added {target.full_name} to the project',
        )
        if target.id != request.user.id:
            notif = Notification.objects.create(
                recipient=target,
                actor=request.user,
                project=project,
                type=Notification.NotificationType.MEMBER_ADDED,
                title='Added to Project',
                message=f'{request.user.full_name} added you to "{project.title}".',
            )
            broadcast_user_notification(target.id, {'id': notif.id, 'title': notif.title, 'message': notif.message})

        qs = project.memberships.select_related('user').all()
        data = ProjectMembershipSerializer(qs, many=True).data
        broadcast_project_event(project.id, 'member:added', {'members': data})
        return Response({'members': data}, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['delete'], url_path=r'members/(?P<member_id>\d+)')
    def remove_member(self, request, pk=None, member_id=None):
        project = self.get_object()
        if not can_manage_project(request.user, project):
            raise PermissionDenied('Only managers can remove project members.')
        if int(member_id) == project.manager_id:
            return Response({'error': 'Cannot remove the primary project manager.'}, status=status.HTTP_400_BAD_REQUEST)
        deleted, _ = ProjectMembership.objects.filter(project=project, user_id=member_id).delete()
        if not deleted:
            return Response({'error': 'Membership not found.'}, status=status.HTTP_404_NOT_FOUND)
        project.tasks.filter(assigned_to_id=member_id).update(assigned_to=None)
        qs = project.memberships.select_related('user').all()
        data = ProjectMembershipSerializer(qs, many=True).data
        broadcast_project_event(project.id, 'member:removed', {'members': data})
        return Response({'members': data})

    @action(detail=True, methods=['get'], url_path='activities')
    def activities(self, request, pk=None):
        project = self.get_object()
        if not is_project_member(request.user, project):
            raise PermissionDenied('Access denied.')
        qs = project.activities.select_related('actor')[:40]
        return Response({'activities': ActivityLogSerializer(qs, many=True).data})


@login_required
def project_list_view(request):
    projects = _accessible_projects_queryset(request.user).order_by('-updated_at')
    return render(request, 'projects/project_list.html', {'projects': projects})


@login_required
def project_detail_view(request, pk):
    project = get_object_or_404(Project, pk=pk)
    if not is_project_member(request.user, project):
        return HttpResponseForbidden('You do not have access to this private project.')
    return render(
        request,
        'projects/project_detail.html',
        {
            'project': project,
            'can_manage': can_manage_project(request.user, project),
            'tasks': project.tasks.select_related('assigned_to').all(),
            'members': project.memberships.select_related('user').all(),
            'activities': project.activities.select_related('actor')[:30],
        },
    )
