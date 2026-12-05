from rest_framework.routers import DefaultRouter
from .views import CommentViewSet

router = DefaultRouter()
router.register('', CommentViewSet, basename='api-comments')
urlpatterns = router.urls
