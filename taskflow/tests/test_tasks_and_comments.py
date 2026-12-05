from django.test import TestCase
from rest_framework.test import APIClient
from apps.accounts.models import User
from apps.projects.models import Project, ProjectMembership


class TaskAndCommentTests(TestCase):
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
            title='College Management System', manager=self.abhishek, created_by=self.abhishek
        )
        ProjectMembership.objects.create(project=self.project, user=self.abhishek, role='manager')
        ProjectMembership.objects.create(project=self.project, user=self.rahul, role='member')

    def test_task_workflow_and_comments(self):
        c1 = APIClient()
        c1.force_authenticate(self.abhishek)
        task_res = c1.post('/api/tasks/', {
            'project': self.project.id,
            'title': 'Frontend Development',
            'assigned_to': self.rahul.id,
            'priority': 'High',
        }, format='json')
        self.assertEqual(task_res.status_code, 201)
        tid = task_res.data['id']

        c2 = APIClient()
        c2.force_authenticate(self.rahul)
        self.assertEqual(c2.patch(f'/api/tasks/{tid}/', {'status': 'In Progress'}, format='json').status_code, 200)
        self.assertEqual(c2.patch(f'/api/tasks/{tid}/', {'title': 'Hacked'}, format='json').status_code, 403)

        cmt = c2.post('/api/comments/', {'task': tid, 'content': 'Started UI'}, format='json')
        self.assertEqual(cmt.status_code, 201)
        cid = cmt.data['id']
        self.assertEqual(c1.patch(f'/api/comments/{cid}/', {'content': 'Edited'}, format='json').status_code, 403)
