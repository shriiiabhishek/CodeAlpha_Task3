const DJANGO_I18N = {
  en: { nav_dashboard: 'Dashboard', nav_projects: 'Projects', nav_tasks: 'Tasks', nav_notifications: 'Notifications', nav_profile: 'Profile' },
  hi: { nav_dashboard: 'डैशबोर्ड', nav_projects: 'प्रोजेक्ट्स', nav_tasks: 'कार्य', nav_notifications: 'सूचनाएं', nav_profile: 'प्रोफ़ाइल' },
  mr: { nav_dashboard: 'डॅशबोर्ड', nav_projects: 'प्रकल्प', nav_tasks: 'कार्ये', nav_notifications: 'सूचना', nav_profile: 'प्रोफाइल' },
  gu: { nav_dashboard: 'ડેશબોર્ડ', nav_projects: 'પ્રોજેક્ટ્સ', nav_tasks: 'કાર્યો', nav_notifications: 'સૂચનાઓ', nav_profile: 'પ્રોફાઇલ' },
  ta: { nav_dashboard: 'டாஷ்போர்டு', nav_projects: 'திட்டங்கள்', nav_tasks: 'பணிகள்', nav_notifications: 'அறிவிப்புகள்', nav_profile: 'சுயவிவரம்' },
  kn: { nav_dashboard: 'ಡ್ಯಾಶ್‌ಬೋರ್ಡ್', nav_projects: 'ಯೋಜನೆಗಳು', nav_tasks: 'ಕಾರ್ಯಗಳು', nav_notifications: 'ಸೂಚನೆಗಳು', nav_profile: 'ಪ್ರೊಫೈಲ್' },
};

document.addEventListener('DOMContentLoaded', () => {
  const sel = document.getElementById('django-lang-select');
  if (!sel) return;
  const saved = localStorage.getItem('taskflow_lang') || 'en';
  sel.value = saved;
  applyLang(saved);
  sel.addEventListener('change', () => {
    localStorage.setItem('taskflow_lang', sel.value);
    applyLang(sel.value);
  });
  function applyLang(code) {
    const dict = DJANGO_I18N[code] || DJANGO_I18N.en;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (dict[k]) el.textContent = dict[k];
    });
  }
});
