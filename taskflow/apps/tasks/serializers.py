from rest_framework import serializers
from apps.projects.models import ProjectMembership
from .models import Task


class TaskSerializer(serializers.ModelSerializer):
    project_title = serializers.CharField(source='project.title', read_only=True)
    assignee_name = serializers.CharField(source='assigned_to.full_name', read_only=True)
    comment_count = serializers.IntegerField(source='comments.count', read_only=True)

    class Meta:
        model = Task
        fields = [
            'id',
            'project',
            'project_title',
            'title',
            'description',
            'assigned_to',
            'assignee_name',
            'priority',
            'status',
            'start_date',
            'due_date',
            'position',
            'comment_count',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate(self, attrs):
        start = attrs.get('start_date', getattr(self.instance, 'start_date', None))
        due = attrs.get('due_date', getattr(self.instance, 'due_date', None))
        if start and due and due < start:
            raise serializers.ValidationError({'due_date': 'Due date cannot be earlier than start date.'})
        project = attrs.get('project', getattr(self.instance, 'project', None))
        assigned_to = attrs.get('assigned_to', getattr(self.instance, 'assigned_to', None))
        if project and assigned_to:
            is_member = (
                project.manager_id == assigned_to.id
                or ProjectMembership.objects.filter(project=project, user=assigned_to).exists()
            )
            if not is_member:
                raise serializers.ValidationError({'assigned_to': 'Assigned user must belong to this project.'})
        return attrs
