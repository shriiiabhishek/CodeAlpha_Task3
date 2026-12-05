from django.urls import path
from . import views

urlpatterns = [
    path('', views.api_dashboard, name='api-dashboard'),
]
