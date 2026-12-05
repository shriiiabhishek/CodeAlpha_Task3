from rest_framework import serializers
from .models import ActivityLog, Project, ProjectMembership


class ProjectMembershipSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source='user.username', read_only=True)
    full_name = serializers.CharField(source='user.full_name', read_only=True)
    email = serializers.EmailField(source='user.email', read_only=True)

    class Meta:
        model = ProjectMembership
        fields = ['id', 'user', 'username', 'full_name', 'email', 'role', 'joined_at']


class ProjectSerializer(serializers.ModelSerializer):
    manager_name = serializers.CharField(source='manager.full_name', read_only=True)
    member_count = serializers.IntegerField(source='memberships.count', read_only=True)

    class Meta:
        model = Project
        fields = [
            'id',
            'title',
            'description',
            'start_date',
            'due_date',
            'status',
            'manager',
            'manager_name',
            'member_count',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'manager', 'created_at', 'updated_at']

    def validate(self, attrs):
        start = attrs.get('start_date')
        due = attrs.get('due_date')
        if start and due and due < start:
            raise serializers.ValidationError({'due_date': 'Due date cannot be earlier than start date.'})
        return attrs


class ActivityLogSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source='actor.full_name', read_only=True)

    class Meta:
        model = ActivityLog
        fields = ['id', 'project', 'task', 'actor', 'actor_name', 'action', 'details', 'created_at']
