from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from .models import User, UserProfile


@admin.register(User)
class CustomUserAdmin(UserAdmin):
    list_display = ('username', 'email', 'full_name', 'role', 'preferred_language', 'is_staff')
    fieldsets = UserAdmin.fieldsets + (
        ('TaskFlow Role & Language', {'fields': ('full_name', 'role', 'preferred_language')}),
    )


admin.site.register(UserProfile)
