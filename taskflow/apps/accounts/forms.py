from django import forms
from django.contrib.auth.forms import UserCreationForm
from .models import User, UserProfile


class UserRegisterForm(UserCreationForm):
    full_name = forms.CharField(max_length=120)
    email = forms.EmailField()
    role = forms.ChoiceField(
        choices=[
            (User.Role.PROJECT_MANAGER, 'Project Manager'),
            (User.Role.TEAM_MEMBER, 'Team Member'),
        ]
    )

    class Meta:
        model = User
        fields = ['full_name', 'email', 'username', 'role', 'preferred_language']

    def clean_email(self):
        email = self.cleaned_data['email'].strip().lower()
        if User.objects.filter(email__iexact=email).exists():
            raise forms.ValidationError('An account with this email already exists.')
        return email


class ProfileEditForm(forms.ModelForm):
    bio = forms.CharField(widget=forms.Textarea(attrs={'rows': 3}), required=False)
    job_title = forms.CharField(max_length=80, required=False)
    phone = forms.CharField(max_length=30, required=False)

    class Meta:
        model = User
        fields = ['full_name', 'email', 'preferred_language']

    def clean_email(self):
        email = self.cleaned_data['email'].strip().lower()
        if User.objects.filter(email__iexact=email).exclude(pk=self.instance.pk).exists():
            raise forms.ValidationError('Email is already registered to another user.')
        return email
