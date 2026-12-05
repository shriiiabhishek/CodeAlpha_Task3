from django.test import TestCase
from rest_framework.test import APIClient
from apps.accounts.models import User


class AuthTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_registration_login_logout_and_duplicate_email(self):
        res = self.client.post('/api/auth/register/', {
            'full_name': 'Abhishek Shrivastava',
            'email': 'abhishek@example.com',
            'username': 'abhishek',
            'password': 'StrongPassword123!',
            'confirm_password': 'StrongPassword123!',
            'role': 'project_manager',
        }, format='json')
        self.assertEqual(res.status_code, 201)

        dup = self.client.post('/api/auth/register/', {
            'full_name': 'Other User',
            'email': 'abhishek@example.com',
            'username': 'other',
            'password': 'StrongPassword123!',
            'confirm_password': 'StrongPassword123!',
        }, format='json')
        self.assertEqual(dup.status_code, 400)

        self.client.post('/api/auth/logout/')
        unauth = self.client.get('/api/projects/')
        self.assertEqual(unauth.status_code, 403)

        bad_login = self.client.post('/api/auth/login/', {
            'identifier': 'abhishek',
            'password': 'wrong',
        }, format='json')
        self.assertEqual(bad_login.status_code, 400)

        ok_login = self.client.post('/api/auth/login/', {
            'identifier': 'abhishek',
            'password': 'StrongPassword123!',
        }, format='json')
        self.assertEqual(ok_login.status_code, 200)
        self.assertEqual(User.objects.count(), 1)
