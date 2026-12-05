from datetime import timedelta
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient
from apps.accounts.models import User
from apps.notifications.models import Notification
from apps.notifications.tasks import generate_deadline_reminders
from apps.projects.models import Project, ProjectMembership
from apps.tasks.models import Task


class NotificationAndDashboardTests(TestCase):
    def setUp(self):
        self.abhishek = User.objects.create_user(
            username='abhishek', email='a@example.com', password='Password123!',
            full_name='Abhishek', role='project_manager'
        )
        self.rahul = User.objects.create_user(
            username='rahul', email='r@example.com', password='Password123!',
            full_name='Rahul', role='team_member'
        )
        self.project = Project.objects.create(
            title='CMS', manager=self.abhishek, created_by=self.abhishek
        )
        ProjectMembership.objects.create(project=self.project, user=self.abhishek, role='manager')
        ProjectMembership.objects.create(project=self.project, user=self.rahul, role='member')

    def test_deadline_reminders_no_duplicates_and_dashboard_stats(self):
        Task.objects.create(
            project=self.project,
            title='Submit Report',
            assigned_to=self.rahul,
            created_by=self.abhishek,
            due_date=timezone.localdate() + timedelta(days=1),
            status=Task.Status.IN_PROGRESS,
        )
        self.assertEqual(generate_deadline_reminders(), 1)
        self.assertEqual(generate_deadline_reminders(), 0)
        self.assertEqual(Notification.objects.count(), 1)

        c = APIClient()
        c.force_authenticate(self.abhishek)
        dash = c.get('/api/dashboard/')
        self.assertEqual(dash.status_code, 200)
        self.assertEqual(dash.data['kpis']['total_tasks'], 1)
        self.assertEqual(dash.data['kpis']['in_progress_tasks'], 1)
