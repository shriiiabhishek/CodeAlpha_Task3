from django.urls import re_path
from .consumers import ProjectCollaborationConsumer

websocket_urlpatterns = [
    re_path(r'^ws/projects/(?P<project_id>\d+)/$', ProjectCollaborationConsumer.as_asgi()),
]
