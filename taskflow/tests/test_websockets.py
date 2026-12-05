from channels.testing import WebsocketCommunicator
from django.test import TransactionTestCase
from apps.accounts.models import User
from apps.projects.models import Project, ProjectMembership
from config.asgi import application


class WebSocketTests(TransactionTestCase):
    async def test_websocket_authorization(self):
        abhishek = await User.objects.acreate_user(
            username='abhishek', email='a@example.com', password='Password123!',
            full_name='Abhishek', role='project_manager'
        )
        outsider = await User.objects.acreate_user(
            username='outsider', email='o@example.com', password='Password123!',
            full_name='Outsider', role='team_member'
        )
        project = await Project.objects.acreate(
            title='CMS', manager=abhishek, created_by=abhishek
        )
        await ProjectMembership.objects.acreate(project=project, user=abhishek, role='manager')

        # Unauthenticated rejected
        anon_comm = WebsocketCommunicator(application, f'/ws/projects/{project.id}/')
        connected, _ = await anon_comm.connect()
        self.assertFalse(connected)

        # Non-member rejected
        out_comm = WebsocketCommunicator(application, f'/ws/projects/{project.id}/')
        out_comm.scope['user'] = outsider
        connected, _ = await out_comm.connect()
        self.assertFalse(connected)

        # Authorized member connects
        auth_comm = WebsocketCommunicator(application, f'/ws/projects/{project.id}/')
        auth_comm.scope['user'] = abhishek
        connected, _ = await auth_comm.connect()
        self.assertTrue(connected)
        await auth_comm.disconnect()
