from django.contrib import messages
from django.contrib.auth import login, logout, update_session_auth_hash
from django.contrib.auth.decorators import login_required
from django.contrib.auth.forms import PasswordChangeForm
from django.db.models import Q
from django.shortcuts import redirect, render
from rest_framework import permissions, status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response
from .forms import ProfileEditForm, UserRegisterForm
from .models import User, UserProfile
from .serializers import LoginSerializer, RegisterSerializer, UserSerializer


def register_view(request):
    if request.user.is_authenticated:
        return redirect('dashboard:index')
    form = UserRegisterForm(request.POST or None)
    if request.method == 'POST' and form.is_valid():
        user = form.save()
        UserProfile.objects.get_or_create(user=user)
        login(request, user)
        messages.success(request, 'Account created successfully.')
        return redirect('dashboard:index')
    return render(request, 'accounts/register.html', {'form': form})


@login_required
def profile_view(request):
    profile, _ = UserProfile.objects.get_or_create(user=request.user)
    form = ProfileEditForm(
        request.POST or None,
        instance=request.user,
        initial={'bio': profile.bio, 'job_title': profile.job_title, 'phone': profile.phone},
    )
    pw_form = PasswordChangeForm(request.user, request.POST or None)
    if request.method == 'POST':
        if 'save_profile' in request.POST and form.is_valid():
            form.save()
            profile.bio = form.cleaned_data.get('bio', '')
            profile.job_title = form.cleaned_data.get('job_title', '')
            profile.phone = form.cleaned_data.get('phone', '')
            profile.save()
            messages.success(request, 'Profile updated.')
            return redirect('accounts:profile')
        if 'change_password' in request.POST and pw_form.is_valid():
            user = pw_form.save()
            update_session_auth_hash(request, user)
            messages.success(request, 'Password changed successfully.')
            return redirect('accounts:profile')
    return render(request, 'accounts/profile.html', {'form': form, 'pw_form': pw_form})


@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def api_register(request):
    serializer = RegisterSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    user = serializer.save()
    login(request, user)
    return Response({'user': UserSerializer(user).data}, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([permissions.AllowAny])
def api_login(request):
    serializer = LoginSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    user = serializer.validated_data['user']
    login(request, user)
    return Response({'user': UserSerializer(user).data})


@api_view(['POST'])
def api_logout(request):
    logout(request)
    return Response({'ok': True})


@api_view(['GET', 'PATCH'])
def api_profile(request):
    profile, _ = UserProfile.objects.get_or_create(user=request.user)
    if request.method == 'PATCH':
        serializer = UserSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        for field in ('bio', 'job_title', 'phone'):
            if field in request.data:
                setattr(profile, field, str(request.data[field])[:400])
        profile.save()
    return Response({'user': UserSerializer(request.user).data})


@api_view(['GET'])
def api_user_search(request):
    q = request.GET.get('q', '').strip()
    qs = User.objects.all().order_by('full_name')
    if q:
        qs = qs.filter(Q(username__icontains=q) | Q(full_name__icontains=q) | Q(email__icontains=q))
    return Response({'users': UserSerializer(qs[:30], many=True).data})
