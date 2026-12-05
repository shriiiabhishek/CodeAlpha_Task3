from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from apps.projects.models import Project, ProjectMembership


class Task(models.Model):
    class Priority(models.TextChoices):
        LOW = 'Low', 'Low'
        MEDIUM = 'Medium', 'Medium'
        HIGH = 'High', 'High'
        URGENT = 'Urgent', 'Urgent'

    class Status(models.TextChoices):
        TODO = 'To Do', 'To Do'
        IN_PROGRESS = 'In Progress', 'In Progress'
        IN_REVIEW = 'In Review', 'In Review'
        DONE = 'Done', 'Done'

    project = models.ForeignKey(
        Project, on_delete=models.CASCADE, related_name='tasks'
    )
    title = models.CharField(max_length=160, db_index=True)
    description = models.TextField(blank=True, default='')
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='assigned_tasks',
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name='created_tasks',
    )
    priority = models.CharField(
        max_length=16, choices=Priority.choices, default=Priority.MEDIUM, db_index=True
    )
    status = models.CharField(
        max_length=20, choices=Status.choices, default=Status.TODO, db_index=True
    )
    start_date = models.DateField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True, db_index=True)
    position = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['position', '-created_at']

    def clean(self):
        if self.start_date and self.due_date and self.due_date < self.start_date:
            raise ValidationError('Due date cannot be earlier than start date.')
        if self.assigned_to and self.project_id:
            is_member = (
                self.project.manager_id == self.assigned_to_id
                or ProjectMembership.objects.filter(
                    project_id=self.project_id, user_id=self.assigned_to_id
                ).exists()
            )
            if not is_member:
                raise ValidationError('Assigned user must be a member of the project.')

    def __str__(self):
        return f'{self.title} [{self.status}]'
