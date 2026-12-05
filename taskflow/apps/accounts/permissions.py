from rest_framework.permissions import BasePermission
from apps.projects.models import Project, ProjectMembership


def is_project_member(user, project: Project) -> bool:
    if not user or not user.is_authenticated:
        return False
    if user.role == 'admin' or project.manager_id == user.id:
        return True
    return ProjectMembership.objects.filter(project=project, user=user).exists()


def can_manage_project(user, project: Project) -> bool:
    if not user or not user.is_authenticated:
        return False
    if user.role == 'admin' or project.manager_id == user.id:
        return True
    return ProjectMembership.objects.filter(
        project=project, user=user, role=ProjectMembership.MemberRole.MANAGER
    ).exists()


class CanCreateProject(BasePermission):
    message = 'Only Project Managers or Administrators can create projects.'

    def has_permission(self, request, view):
        if request.method in ('GET', 'HEAD', 'OPTIONS'):
            return request.user and request.user.is_authenticated
        return (
            request.user
            and request.user.is_authenticated
            and request.user.role in ('admin', 'project_manager')
        )
