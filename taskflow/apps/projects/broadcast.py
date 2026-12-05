from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer


def broadcast_project_event(project_id: int, event_type: str, payload: dict):
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    async_to_sync(channel_layer.group_send)(
        f'project_{project_id}',
        {
            'type': 'project_event',
            'data': {
                'type': event_type,
                'projectId': project_id,
                'payload': payload,
            },
        },
    )


def broadcast_user_notification(user_id: int, notification_data: dict):
    channel_layer = get_channel_layer()
    if channel_layer is None:
        return
    async_to_sync(channel_layer.group_send)(
        f'user_{user_id}',
        {
            'type': 'project_event',
            'data': {
                'type': 'notification:created',
                'payload': {'notification': notification_data},
            },
        },
    )
