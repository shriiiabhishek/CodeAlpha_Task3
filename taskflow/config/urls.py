from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path('admin/', admin.site.urls),
    path('', include('apps.dashboard.urls')),
    path('accounts/', include('apps.accounts.urls')),
    path('projects/', include('apps.projects.urls')),
    path('tasks/', include('apps.tasks.urls')),
    path('notifications/', include('apps.notifications.urls')),
    path('api/auth/', include('apps.accounts.api_urls')),
    path('api/projects/', include('apps.projects.api_urls')),
    path('api/tasks/', include('apps.tasks.api_urls')),
    path('api/comments/', include('apps.comments.api_urls')),
    path('api/notifications/', include('apps.notifications.api_urls')),
    path('api/dashboard/', include('apps.dashboard.api_urls')),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
