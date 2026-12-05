from django.urls import path
from . import views

urlpatterns = [
    path('', views.api_list_notifications, name='api-notifications-list'),
    path('<int:pk>/read/', views.api_mark_read, name='api-notifications-read'),
    path('read-all/', views.api_mark_all_read, name='api-notifications-read-all'),
]
