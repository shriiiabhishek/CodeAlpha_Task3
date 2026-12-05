from django.test import TestCase
from rest_framework.test import APIClient
from apps.accounts.models import User


class ProjectPermissionTests(TestCase):
    def setUp(self):
        self.abhishek = User.objects.create_user(
            username='abhishek', email='a@example.com', password='Password123!',
            full_name='Abhishek', role='project_manager'
        )
        self.rahul = User.objects.create_user(
            username='rahul', email='r@example.com', password='Password123!',
            full_name='Rahul', role='team_member'
        )
        self.outsider = User.objects.create_user(
            username='outsider', email='o@example.com', password='Password123!',
            full_name='Outsider', role='team_member'
        )

    def test_project_privacy_and_membership(self):
        c1 = APIClient()
        c1.force_authenticate(self.abhishek)
        res = c1.post('/api/projects/', {'title': 'College Management System'}, format='json')
        self.assertEqual(res.status_code, 201)
        pid = res.data['id']

        c_out = APIClient()
        c_out.force_authenticate(self.outsider)
        self.assertEqual(c_out.get(f'/api/projects/{pid}/').status_code, 404)

        add_res = c1.post(f'/api/projects/{pid}/members/', {'identifier': 'rahul'}, format='json')
        self.assertEqual(add_res.status_code, 201)

        c2 = APIClient()
        c2.force_authenticate(self.rahul)
        self.assertEqual(c2.get(f'/api/projects/{pid}/').status_code, 200)
        self.assertEqual(c2.delete(f'/api/projects/{pid}/').status_code, 403)
