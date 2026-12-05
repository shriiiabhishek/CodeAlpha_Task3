from django.core.management.base import BaseCommand
from apps.notifications.tasks import generate_deadline_reminders


class Command(BaseCommand):
    help = 'Generates non-duplicate deadline reminder notifications for upcoming tasks.'

    def handle(self, *args, **options):
        count = generate_deadline_reminders()
        self.stdout.write(self.style.SUCCESS(f'Generated {count} deadline reminder(s).'))
