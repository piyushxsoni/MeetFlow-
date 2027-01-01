/* ==========================================================================
   MeetFlow AI — Landing Page Interactions
   Note: All workspace data and AI responses are frontend UI preview samples.
   No live Google Calendar, Gmail, or AI backend is connected.
   ========================================================================== */

(function () {
  'use strict';

  // Centralized route targets — update these paths to point to existing pages
  window.MEETFLOW_ROUTES = {
    home: 'index.html',
    signin: 'signin.html',
    signup: 'signup.html',
    dashboard: 'dashboard.html',
  };

  // Apply configured routes to any link marked with data-route
  document.querySelectorAll('[data-route]').forEach(function (link) {
    var key = link.getAttribute('data-route');
    if (window.MEETFLOW_ROUTES[key]) {
      link.setAttribute('href', window.MEETFLOW_ROUTES[key]);
    }
  });

  // If user already has a real Supabase Auth session, surface Dashboard link
  (function checkSupabaseSession() {
    if (!window.meetflowSupabase || !window.meetflowSupabase.auth) return;
    window.meetflowSupabase.auth.getSession().then(function (res) {
      if (res && res.data && res.data.session) {
        document.querySelectorAll('.nav-actions [data-route="signup"]').forEach(function (btn) {
          btn.setAttribute('href', window.MEETFLOW_ROUTES.dashboard);
          btn.textContent = 'Open Dashboard';
        });
      }
    }).catch(function () { /* ignore */ });
  })();

  // ------------------------------------------------------------------------
  // 1. Sticky Navbar Shadow & Active Link Spy
  // ------------------------------------------------------------------------
  var navbar = document.getElementById('navbar');
  var navLinks = Array.prototype.slice.call(document.querySelectorAll('.nav-links .nav-link'));
  var sectionIds = ['home', 'features', 'about', 'contact'];
  var sections = sectionIds
    .map(function (id) { return document.getElementById(id); })
    .filter(Boolean);

  function updateNavbarState() {
    if (!navbar) return;
    navbar.classList.toggle('scrolled', window.scrollY > 8);

    var scrollPos = window.scrollY + 120;
    var activeId = 'home';

    // If near bottom of page, highlight Contact
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 40) {
      activeId = 'contact';
    } else {
      sections.forEach(function (section) {
        if (section.offsetTop <= scrollPos) {
          activeId = section.id;
        }
      });
    }

    navLinks.forEach(function (link) {
      var href = link.getAttribute('href');
      link.classList.toggle('active', href === '#' + activeId);
    });
  }

  window.addEventListener('scroll', updateNavbarState, { passive: true });
  updateNavbarState();

  // ------------------------------------------------------------------------
  // 2. Mobile Menu Toggle
  // ------------------------------------------------------------------------
  var mobileBtn = document.getElementById('mobile-menu-btn');
  var mobileMenu = document.getElementById('mobile-menu');
  var iconMenu = mobileBtn ? mobileBtn.querySelector('.icon-menu') : null;
  var iconClose = mobileBtn ? mobileBtn.querySelector('.icon-close') : null;

  function setMobileMenuOpen(open) {
    if (!mobileBtn || !mobileMenu) return;
    mobileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    mobileMenu.hidden = !open;
    if (iconMenu) iconMenu.hidden = open;
    if (iconClose) iconClose.hidden = !open;
  }

  if (mobileBtn && mobileMenu) {
    mobileBtn.addEventListener('click', function () {
      var isOpen = mobileBtn.getAttribute('aria-expanded') === 'true';
      setMobileMenuOpen(!isOpen);
    });

    mobileMenu.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        setMobileMenuOpen(false);
      });
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 768) {
        setMobileMenuOpen(false);
      }
    });
  }

  // ------------------------------------------------------------------------
  // 3. Interactive Product Preview — Workspace Tabs
  // ------------------------------------------------------------------------
  var workspaceMain = document.querySelector('.workspace-main');
  var wsTabButtons = Array.prototype.slice.call(document.querySelectorAll('[data-ws-tab]'));

  wsTabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var view = btn.getAttribute('data-ws-tab');
      wsTabButtons.forEach(function (item) {
        var isActive = item === btn;
        item.classList.toggle('active', isActive);
        item.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      if (workspaceMain) {
        if (view === 'all') {
          workspaceMain.removeAttribute('data-view');
        } else {
          workspaceMain.setAttribute('data-view', view);
        }
      }
    });
  });

  // ------------------------------------------------------------------------
  // 4. Interactive Product Preview — Day Strip Schedule Switcher
  // ------------------------------------------------------------------------
  var agendasByDay = {
    Mon: [
      { time: '09:00 AM', title: 'Sprint Planning', duration: '60 min', desc: 'Confirm weekly goals and owners · Video call', tone: 'teal' },
      { time: '01:30 PM', title: 'Inbox Triage Block', duration: '30 min', desc: 'Review priority threads and follow-ups', tone: 'neutral' },
      { time: '03:30 PM', title: '1:1 Check-In', duration: '30 min', desc: 'Weekly progress and upcoming blockers', tone: 'emerald' },
    ],
    Tue: [
      { time: '10:00 AM', title: 'Design Workshop', duration: '45 min', desc: 'Review onboarding wireframes · Room 2A', tone: 'emerald' },
      { time: '02:00 PM', title: 'Deep Work Block', duration: '90 min', desc: 'Calendar hold · Reminders paused', tone: 'neutral' },
    ],
    Wed: [
      { time: '09:30 AM', title: 'Team Standup', duration: '15 min', desc: 'Quick daily sync · Video call', tone: 'teal' },
      { time: '11:30 AM', title: 'Vendor Sync', duration: '30 min', desc: 'Confirm Q4 delivery schedule', tone: 'emerald' },
      { time: '04:00 PM', title: 'Documentation Review', duration: '45 min', desc: 'Walk through release checklist', tone: 'neutral' },
    ],
    Thu: [
      { time: '09:30 AM', title: 'Team Standup', duration: '15 min', desc: 'Daily sync and priorities · Video call', tone: 'teal' },
      { time: '11:00 AM', title: 'Product Roadmap Review', duration: '45 min', desc: 'Align on milestone dates · Meeting Room B', tone: 'emerald' },
      { time: '02:30 PM', title: 'Focus Block — Proposal Draft', duration: '60 min', desc: 'Calendar hold · Reminders paused', tone: 'neutral' },
    ],
    Fri: [
      { time: '10:30 AM', title: 'Weekly Design Critique', duration: '45 min', desc: 'Feedback on UI polish · Video call', tone: 'teal' },
      { time: '03:00 PM', title: 'Weekly Wrap-Up', duration: '30 min', desc: 'Review completed tasks and next week plan', tone: 'emerald' },
    ],
  };

  var dayPills = Array.prototype.slice.call(document.querySelectorAll('.day-pill'));
  var selectedDateEl = document.getElementById('ws-selected-date');
  var agendaContainer = document.getElementById('ws-agenda');

  function renderAgenda(dayKey) {
    if (!agendaContainer || !agendasByDay[dayKey]) return;
    agendaContainer.textContent = '';

    agendasByDay[dayKey].forEach(function (item) {
      var slot = document.createElement('div');
      slot.className = 'agenda-slot';

      var timeEl = document.createElement('span');
      timeEl.className = 'agenda-time';
      timeEl.textContent = item.time;

      var eventEl = document.createElement('div');
      eventEl.className = 'agenda-event agenda-event-' + item.tone;

      var topEl = document.createElement('div');
      topEl.className = 'agenda-event-top';

      var titleEl = document.createElement('strong');
      titleEl.textContent = item.title;

      var durationEl = document.createElement('span');
      durationEl.className = 'agenda-duration';
      durationEl.textContent = item.duration;

      var descEl = document.createElement('span');
      descEl.textContent = item.desc;

      topEl.appendChild(titleEl);
      topEl.appendChild(durationEl);
      eventEl.appendChild(topEl);
      eventEl.appendChild(descEl);
      slot.appendChild(timeEl);
      slot.appendChild(eventEl);
      agendaContainer.appendChild(slot);
    });
  }

  dayPills.forEach(function (pill) {
    pill.addEventListener('click', function () {
      dayPills.forEach(function (p) { p.classList.remove('active'); });
      pill.classList.add('active');
      if (selectedDateEl) {
        selectedDateEl.textContent = pill.getAttribute('data-date-label');
      }
      renderAgenda(pill.getAttribute('data-day'));
    });
  });

  // ------------------------------------------------------------------------
  // 5. Interactive Pending Tasks Counter
  // ------------------------------------------------------------------------
  var taskList = document.getElementById('ws-task-list');
  var taskCountEl = document.getElementById('ws-task-count');

  function updateTaskCount() {
    if (!taskList || !taskCountEl) return;
    var checkboxes = taskList.querySelectorAll('.ws-checkbox');
    var pending = 0;
    checkboxes.forEach(function (cb) {
      if (!cb.checked) pending += 1;
    });
    taskCountEl.textContent = pending === 0 ? 'All done' : pending + ' pending';
  }

  if (taskList) {
    taskList.addEventListener('change', updateTaskCount);
    updateTaskCount();
  }

  // ------------------------------------------------------------------------
  // 6. Interactive AI Assistant Preview (sample replies only)
  // ------------------------------------------------------------------------
  var chatArea = document.getElementById('ai-chat-area');
  var aiForm = document.getElementById('ai-preview-form');
  var aiInput = document.getElementById('ai-preview-input');
  var promptChips = Array.prototype.slice.call(document.querySelectorAll('.prompt-chip'));

  var sampleReplies = {
    'find a free slot tomorrow': 'Sample preview: Friday has open availability from 11:30 AM to 2:30 PM. Once your calendar is connected, MeetFlow AI can check real availability.',
    'draft a meeting agenda': 'Sample agenda: 1) Quick status updates (5 min), 2) Goals & timeline review (15 min), 3) Action items and owners (10 min).',
    'list overdue reminders': 'Sample preview: No overdue reminders shown. 2 tasks are marked due today in this workspace preview.',
  };

  function appendChatMessage(role, text) {
    if (!chatArea) return;
    var msg = document.createElement('div');
    msg.className = 'chat-msg ' + (role === 'user' ? 'chat-msg-user' : 'chat-msg-ai');
    msg.textContent = text;
    chatArea.appendChild(msg);
    chatArea.scrollTop = chatArea.scrollHeight;
  }

  function handlePreviewPrompt(rawText) {
    var text = rawText.trim();
    if (!text) return;
    appendChatMessage('user', text);

    var key = text.toLowerCase();
    var reply = sampleReplies[key] ||
      'UI preview response: connect Google Calendar, Gmail, and your AI backend to enable live assistant actions for "' + text + '".';

    window.setTimeout(function () {
      appendChatMessage('ai', reply);
    }, 220);
  }

  promptChips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      handlePreviewPrompt(chip.getAttribute('data-prompt') || chip.textContent);
    });
  });

  if (aiForm && aiInput) {
    aiForm.addEventListener('submit', function (e) {
      e.preventDefault();
      handlePreviewPrompt(aiInput.value);
      aiInput.value = '';
    });
  }

  // ------------------------------------------------------------------------
  // 7. Legal Info Modal (Privacy Policy / Terms of Service placeholders)
  // ------------------------------------------------------------------------
  var modal = document.getElementById('info-modal');
  var modalTitle = document.getElementById('info-modal-title');
  var modalBody = document.getElementById('info-modal-body');
  var modalClose = document.getElementById('info-modal-close');
  var modalOk = document.getElementById('info-modal-ok');

  var modalContent = {
    privacy: {
      title: 'Privacy Policy',
      paragraphs: [
        'This is a placeholder Privacy Policy notice for the MeetFlow AI landing page preview.',
        'No account data, emails, calendar events, or prompts are collected, stored, or sent to any external service on this page.',
      ],
    },
    terms: {
      title: 'Terms of Service',
      paragraphs: [
        'This is a placeholder Terms of Service notice for the MeetFlow AI landing page preview.',
        'Final terms covering connected calendar, email, and AI assistant features can be linked here when your application launches.',
      ],
    },
  };

  function openModal(key) {
    if (!modal || !modalContent[key]) return;
    modalTitle.textContent = modalContent[key].title;
    modalBody.textContent = '';
    modalContent[key].paragraphs.forEach(function (pText) {
      var p = document.createElement('p');
      p.textContent = pText;
      modalBody.appendChild(p);
    });
    modal.hidden = false;
    if (modalOk) modalOk.focus();
  }

  function closeModal() {
    if (!modal) return;
    modal.hidden = true;
  }

  document.querySelectorAll('[data-open-modal]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      openModal(btn.getAttribute('data-open-modal'));
    });
  });

  if (modalClose) modalClose.addEventListener('click', closeModal);
  if (modalOk) modalOk.addEventListener('click', closeModal);
  if (modal) {
    modal.addEventListener('click', function (e) {
      if (e.target === modal) closeModal();
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeModal();
      setMobileMenuOpen(false);
    }
  });
})();
