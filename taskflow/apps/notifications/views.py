from django.contrib.auth.decorators import login_required
from django.shortcuts import get_object_or_404, render
from rest_framework.decorators import api_view
from rest_framework.response import Response
from .models import Notification
from .serializers import NotificationSerializer
from .tasks import generate_deadline_reminders


@api_view(['GET'])
def api_list_notifications(request):
    generate_deadline_reminders()
    qs = Notification.objects.filter(recipient=request.user)[:60]
    unread = Notification.objects.filter(recipient=request.user, is_read=False).count()
    return Response({
        'notifications': NotificationSerializer(qs, many=True).data,
        'unread_count': unread,
    })


@api_view(['POST'])
def api_mark_read(request, pk):
    notif = get_object_or_404(Notification, pk=pk, recipient=request.user)
    notif.is_read = True
    notif.save(update_fields=['is_read'])
    return Response({'ok': True})


@api_view(['POST'])
def api_mark_all_read(request):
    Notification.objects.filter(recipient=request.user, is_read=False).update(is_read=True)
    return Response({'ok': True})


@login_required
def notification_list_view(request):
    generate_deadline_reminders()
    items = Notification.objects.filter(recipient=request.user)[:60]
    return render(request, 'notifications/list.html', {'notifications': items})
