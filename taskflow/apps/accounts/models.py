from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = 'admin', 'Administrator'
        PROJECT_MANAGER = 'project_manager', 'Project Manager'
        TEAM_MEMBER = 'team_member', 'Team Member'

    class Language(models.TextChoices):
        ENGLISH = 'en', 'English'
        HINDI = 'hi', 'Hindi'
        MARATHI = 'mr', 'Marathi'
        GUJARATI = 'gu', 'Gujarati'
        TAMIL = 'ta', 'Tamil'
        KANNADA = 'kn', 'Kannada'

    email = models.EmailField(unique=True, db_index=True)
    full_name = models.CharField(max_length=120)
    role = models.CharField(
        max_length=24,
        choices=Role.choices,
        default=Role.PROJECT_MANAGER,
        db_index=True,
    )
    preferred_language = models.CharField(
        max_length=5,
        choices=Language.choices,
        default=Language.ENGLISH,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    REQUIRED_FIELDS = ['email', 'full_name']

    def __str__(self):
        return f'{self.full_name} (@{self.username})'


class UserProfile(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='profile')
    bio = models.TextField(blank=True, default='')
    job_title = models.CharField(max_length=80, blank=True, default='')
    phone = models.CharField(max_length=30, blank=True, default='')
    avatar = models.ImageField(upload_to='avatars/', blank=True, null=True)
    avatar_color = models.CharField(max_length=16, default='#4F46E5')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'Profile({self.user.username})'
