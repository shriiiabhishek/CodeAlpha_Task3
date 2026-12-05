import json
from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncWebsocketConsumer
from django.db.models import Q
from .models import Project


class ProjectCollaborationConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        user = self.scope.get('user')
        if not user or not user.is_authenticated:
            await self.close(code=4401)
            return

        self.project_id = int(self.scope['url_route']['kwargs']['project_id'])
        has_access = await self.user_has_project_access(user, self.project_id)
        if not has_access:
            await self.close(code=4403)
            return

        self.project_group = f'project_{self.project_id}'
        self.user_group = f'user_{user.id}'

        await self.channel_layer.group_add(self.project_group, self.channel_name)
        await self.channel_layer.group_add(self.user_group, self.channel_name)
        await self.accept()
        await self.send(
            text_data=json.dumps({
                'type': 'connection:ready',
                'projectId': self.project_id,
                'userId': user.id,
            })
        )

    async def disconnect(self, close_code):
        if hasattr(self, 'project_group'):
            await self.channel_layer.group_discard(self.project_group, self.channel_name)
        if hasattr(self, 'user_group'):
            await self.channel_layer.group_discard(self.user_group, self.channel_name)

    async def receive(self, text_data=None, bytes_data=None):
        # Mutations go through validated DRF/Django HTTP endpoints before broadcast.
        # Only lightweight heartbeat pings are handled directly over the socket.
        try:
            payload = json.loads(text_data or '{}')
            if payload.get('type') == 'ping':
                await self.send(text_data=json.dumps({'type': 'pong'}))
        except json.JSONDecodeError:
            await self.send(text_data=json.dumps({'type': 'error', 'message': 'Invalid JSON'}))

    async def project_event(self, event):
        await self.send(text_data=json.dumps(event['data']))

    @database_sync_to_async
    def user_has_project_access(self, user, project_id: int) -> bool:
        if user.role == 'admin':
            return Project.objects.filter(pk=project_id).exists()
        return Project.objects.filter(
            Q(pk=project_id) & (Q(manager=user) | Q(memberships__user=user))
        ).exists()
