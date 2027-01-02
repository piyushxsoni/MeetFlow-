/* ==========================================================================
   MeetFlow AI — Complete Dashboard Controller
   - Supabase Auth & Postgres (RLS enforced)
   - Google Calendar & Gmail OAuth Sync (when Google provider is enabled)
   - 3-Column Kanban Tasks (To Do / In Progress / Completed)
   - Gemini AI Assistant via secure server-side Supabase Edge Function
   ========================================================================== */

(function () {
  'use strict';

  var Store = window.MeetFlowStore;
  var currentUser = null;
  var state = {
    userId: null,
    profile: { name: 'Loading...', email: '', role: '', timezone: 'UTC', googleConnected: false, lastCalendarSync: null, lastGmailSync: null },
    preferences: { meetingReminders: true, emailDigest: false, browserNotifications: false, defaultDuration: '30' },
    meetings: [],
    tasks: [],
    emails: [],
    reminders: [],
    assistantHistory: [],
    notifications: [],
    meetingHistory: [],
  };

  var realtimeChannel = null;
  var alertTimer = null;
  var autoSyncTimer = null;
  var isAutoSyncing = false;

  var ui = {
    view: 'overview',
    search: '',
    meetingFilter: 'upcoming',
    taskPriorityFilter: 'all',
    emailFolder: 'inbox',
    selectedEmailId: null,
    calendarMode: 'month',
    calendarYear: new Date().getFullYear(),
    calendarMonth: new Date().getMonth(),
    calendarFocusDate: Store.todayISO(),
    reminderFilter: 'all',
    aiStatus: 'checking', // 'ready' | 'missing_secret' | 'error' | 'checking'
    aiStatusNote: '',
    editingMsgId: null,
    historyFilter: 'all',
    historyYear: 'all',
    historyMonth: 'all',
  };

  var appContent = document.getElementById('app-content');
  var topbarTitle = document.getElementById('topbar-title');
  var globalSearch = document.getElementById('global-search');
  var sidebar = document.getElementById('app-sidebar');
  var sidebarBackdrop = document.getElementById('sidebar-backdrop');
  var modal = document.getElementById('app-modal');
  var modalTitle = document.getElementById('app-modal-title');
  var modalContent = document.getElementById('app-modal-content');
  var toastContainer = document.getElementById('toast-container');
  var liveSyncDot = document.getElementById('live-sync-dot');
  var liveSyncLabel = document.getElementById('live-sync-label');
  var notifBellBtn = document.getElementById('notif-bell-btn');
  var notifPanel = document.getElementById('notif-panel');
  var notifCountBadge = document.getElementById('notif-count-badge');
  var notifList = document.getElementById('notif-list');
  var notifDesktopBar = document.getElementById('notif-desktop-bar');

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function initials(name) {
    var parts = String(name || 'MF').trim().split(/\s+/);
    return parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function formatReadableDate(iso) {
    if (!iso) return '';
    if (iso === Store.todayISO()) return 'Today';
    if (iso === Store.addDaysISO(1)) return 'Tomorrow';
    var p = iso.split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function formatTime12(hhmm) {
    if (!hhmm || hhmm.indexOf(':') === -1) return hhmm || '';
    var p = hhmm.split(':');
    var h = Number(p[0]);
    return (h % 12 || 12) + ':' + p[1] + ' ' + (h >= 12 ? 'PM' : 'AM');
  }

  function toMinutes(hhmm) {
    var p = String(hhmm || '00:00').split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function fromMinutes(total) {
    var h = Math.floor(total / 60);
    var m = total % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function getGreeting() {
    var h = new Date().getHours();
    return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  }

  function showToast(message, type) {
    if (!toastContainer) return;
    var el = document.createElement('div');
    el.className = 'app-toast' + (type === 'error' ? ' toast-error' : type === 'success' ? ' toast-success' : '');
    el.textContent = message;
    toastContainer.appendChild(el);
    window.setTimeout(function () { el.remove(); }, 3600);
  }

  function handleDbError(err, fallback) {
    showToast((err && err.message) ? err.message : (fallback || 'Request failed.'), 'error');
  }

  function openModal(title, html, onMount) {
    modalTitle.textContent = title;
    modalContent.innerHTML = html;
    modal.hidden = false;
    if (typeof onMount === 'function') onMount(modalContent);
  }

  function closeModal() {
    modal.hidden = true;
    modalContent.innerHTML = '';
  }

  function setSidebarOpen(open) {
    sidebar.classList.toggle('open', open);
    sidebarBackdrop.classList.toggle('open', open);
  }

  function hasGoogleToken() {
    return Boolean(Store.getGoogleToken() || Store.hasPermanentGoogleSync());
  }

  // Single source of truth for Google Calendar & Gmail status across ALL views
  // Returns: 'live' | 'linked' | 'disconnected'
  function getGoogleState() {
    if (hasGoogleToken()) return 'live';
    if (state.profile && state.profile.googleConnected) return 'linked';
    return 'disconnected';
  }

  function formatSyncMeta(iso) {
    if (!iso) return 'Not synced yet';
    return 'Last synced ' + relativeTime(iso);
  }

  function showGoogleSetupModal(reason) {
    openModal(
      'Connect Google Calendar & Gmail',
      '<div class="modal-body modal-form-body">' +
        (reason ? '<div class="auth-banner banner-error">' + esc(reason) + '</div>' : '') +
        '<p>To sync real <strong>Google Calendar events</strong> and <strong>Gmail messages</strong>, complete these quick steps once:</p>' +
        '<ol style="padding-left:18px;display:flex;flex-direction:column;gap:8px;font-size:13.5px;color:var(--color-text-secondary);">' +
          '<li>In <strong>Google Cloud Console</strong>, enable <strong>Google Calendar API</strong> &amp; <strong>Gmail API</strong>.</li>' +
          '<li>Create an OAuth 2.0 Web Client with redirect URI:<br><code style="font-size:12px;">https://qadvirpbfkrvqrielooo.supabase.co/auth/v1/callback</code></li>' +
          '<li>In <strong>Supabase Dashboard &rarr; Auth &rarr; Providers &rarr; Google</strong>, turn ON Google and paste your Client ID &amp; Secret.</li>' +
          '<li>Add <code>http://127.0.0.1:8000/dashboard.html</code> to Supabase Redirect URLs.</li>' +
        '</ol>' +
      '</div>' +
      '<div class="modal-footer modal-footer-gap">' +
        '<a href="https://supabase.com/dashboard/project/qadvirpbfkrvqrielooo/auth/providers" target="_blank" rel="noopener" class="btn btn-outline btn-sm">Open Supabase Providers</a>' +
        '<button type="button" class="btn btn-primary btn-sm" id="g-retry-btn">Connect with Google</button>' +
      '</div>',
      function (root) {
        root.querySelector('#g-retry-btn').addEventListener('click', function () {
          closeModal();
          triggerGoogleConnect();
        });
      }
    );
  }

  async function triggerGoogleConnect() {
    try {
      await Store.signInWithGoogle(true);
    } catch (err) {
      var msg = (err && err.message) ? err.message : 'Google OAuth could not start.';
      showGoogleSetupModal(msg);
    }
  }

  async function runCalendarSync(btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      var result = await Store.syncGoogleCalendar(state.userId);
      state.meetings = result.meetings;
      state.profile.googleConnected = true;
      state.profile.lastCalendarSync = new Date().toISOString();
      updateChrome();
      renderView();
      showToast('Synced ' + result.count + ' Google Calendar event(s)!', 'success');
    } catch (err) {
      if (err.message === 'GOOGLE_NOT_CONNECTED' || err.message === 'GOOGLE_TOKEN_EXPIRED') {
        showGoogleSetupModal(err.message === 'GOOGLE_TOKEN_EXPIRED' ? 'Your Google session expired. Please reconnect.' : '');
      } else {
        handleDbError(err);
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sync Calendar'; }
    }
  }

  async function runGmailSync(btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing...'; }
    try {
      var result = await Store.syncGmailInbox(state.userId);
      state.emails = result.emails;
      state.profile.googleConnected = true;
      state.profile.lastGmailSync = new Date().toISOString();
      ui.selectedEmailId = state.emails.length ? state.emails[0].id : null;
      updateChrome();
      renderView();
      showToast('Synced ' + result.count + ' Gmail message(s)!', 'success');
    } catch (err) {
      if (err.message === 'GOOGLE_NOT_CONNECTED' || err.message === 'GOOGLE_TOKEN_EXPIRED') {
        showGoogleSetupModal(err.message === 'GOOGLE_TOKEN_EXPIRED' ? 'Your Google session expired. Please reconnect.' : '');
      } else {
        handleDbError(err);
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sync Gmail'; }
    }
  }

  async function refreshAiStatus() {
    try {
      var res = await Store.pingGeminiAssistant();
      if (res && res.hasSecret) {
        ui.aiStatus = 'ready';
        ui.aiStatusNote = 'Gemini API secret configured';
      } else {
        ui.aiStatus = 'missing_secret';
        ui.aiStatusNote = 'GEMINI_API_KEY secret missing in Supabase Edge Functions';
      }
    } catch (err) {
      ui.aiStatus = 'error';
      ui.aiStatusNote = (err && err.message) ? err.message : 'Edge Function unreachable';
    }
    if (ui.view === 'assistant') renderAssistant();
  }

  function setSyncStatus(mode, text) {
    if (!liveSyncDot || !liveSyncLabel) return;
    liveSyncDot.className = 'live-dot' + (mode === 'online' ? ' online' : mode === 'syncing' ? ' syncing' : '');
    liveSyncLabel.textContent = text;
  }

  function relativeTime(iso) {
    if (!iso) return '';
    var diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function fireDesktopNotification(title, body) {
    if (typeof window.Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      try {
        new Notification(title, { body: body });
      } catch (e) { /* ignore browser restrictions */ }
    }
  }

  function renderNotificationsPanel() {
    if (!notifList || !notifCountBadge) return;
    var unread = state.notifications.filter(function (n) { return !n.read; }).length;
    notifCountBadge.textContent = unread > 99 ? '99+' : String(unread);
    notifCountBadge.hidden = unread === 0;

    if (notifDesktopBar) {
      var showEnable = typeof window.Notification !== 'undefined' && Notification.permission === 'default';
      notifDesktopBar.hidden = !showEnable;
    }

    if (!state.notifications.length) {
      notifList.innerHTML = '<div class="empty-state" style="padding:28px 16px;font-size:13px;">No notifications yet.</div>';
      return;
    }

    notifList.innerHTML = state.notifications.slice(0, 25).map(function (n) {
      return '<button type="button" class="notif-item' + (!n.read ? ' unread' : '') + '" data-notif-id="' + esc(n.id) + '" data-notif-view="' + esc(n.targetView || 'overview') + '">' +
        '<span class="notif-item-dot ' + esc(n.category || 'system') + '" aria-hidden="true"></span>' +
        '<div class="notif-item-body">' +
          '<div class="notif-item-title">' + esc(n.title) + '</div>' +
          (n.body ? '<div class="notif-item-desc">' + esc(n.body) + '</div>' : '') +
          '<div class="notif-item-time">' + esc(relativeTime(n.createdAt)) + '</div>' +
        '</div>' +
      '</button>';
    }).join('');

    notifList.querySelectorAll('[data-notif-id]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-notif-id');
        var view = btn.getAttribute('data-notif-view') || 'overview';
        var item = state.notifications.find(function (x) { return x.id === id; });
        if (item && !item.read) {
          item.read = true;
          try { await Store.markNotificationRead(state.userId, id); } catch (e) { /* ignore */ }
        }
        if (notifPanel) { notifPanel.hidden = true; notifBellBtn.setAttribute('aria-expanded', 'false'); }
        renderNotificationsPanel();
        switchView(view);
      });
    });
  }

  var firedAlertKeys = {};
  var firedEmailKeys = {};

  async function pushNotification(opts) {
    if (!state.userId) return;
    if (opts.dedupeKey && firedAlertKeys[opts.dedupeKey]) return;
    try {
      var saved = await Store.createNotification(state.userId, opts);
      if (opts.dedupeKey) firedAlertKeys[opts.dedupeKey] = true;
      if (saved) {
        var exists = state.notifications.some(function (x) { return x.id === saved.id; });
        if (!exists) state.notifications.unshift(saved);
        renderNotificationsPanel();
        if (opts.toast !== false) showToast(opts.title + (opts.body ? ' — ' + opts.body : ''), 'success');
        if (opts.desktop !== false) fireDesktopNotification(opts.title, opts.body || '');
        if (modal.hidden && ui.view === 'reminders') renderReminders();
      }
    } catch (e) {
      if (e && e.code === '23505') {
        if (opts.dedupeKey) firedAlertKeys[opts.dedupeKey] = true;
        return;
      }
      console.warn('Notification save failed:', e);
      // Still show live toast & desktop alert for time-sensitive reminders even if DB write fails
      if (opts.toast !== false && (opts.category === 'meeting' || opts.category === 'reminder')) {
        if (opts.dedupeKey) firedAlertKeys[opts.dedupeKey] = true;
        showToast(opts.title + (opts.body ? ' — ' + opts.body : ''), 'success');
        if (opts.desktop !== false) fireDesktopNotification(opts.title, opts.body || '');
      }
    }
  }

  async function recordMeetingHistory(meeting, action, summary) {
    if (!state.userId || !meeting) return;
    try {
      var saved = await Store.logMeetingHistory(state.userId, {
        meetingId: meeting.id || null,
        meetingTitle: meeting.title || '(Untitled Meeting)',
        action: action,
        summary: summary || '',
        date: meeting.date || null,
        start: meeting.start || null,
        end: meeting.end || null,
        location: meeting.location || '',
        source: meeting.source || 'manual',
      });
      if (!state.meetingHistory.some(function (h) { return h.id === saved.id; })) {
        state.meetingHistory.unshift(saved);
      }
      updateChrome();
    } catch (e) { /* non-fatal history log */ }
  }

  function mergeById(list, item) {
    var idx = list.findIndex(function (x) { return x.id === item.id; });
    if (idx === -1) return [item].concat(list);
    var copy = list.slice();
    copy[idx] = item;
    return copy;
  }

  function startRealtimeSync() {
    if (!state.userId) return;
    if (realtimeChannel) Store.unsubscribeRealtime(realtimeChannel);
    setSyncStatus('syncing', 'Connecting...');

    realtimeChannel = Store.subscribeRealtime(state.userId, {
      onStatus: function (status) {
        if (status === 'SUBSCRIBED') {
          setSyncStatus('online', 'Live Sync');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setSyncStatus('offline', 'Reconnecting...');
        }
      },
      onMeeting: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.meetings = state.meetings.filter(function (x) { return x.id !== oldId; });
        else if (item) state.meetings = mergeById(state.meetings, item);
        updateChrome();
        if (modal.hidden && ['overview', 'calendar', 'meetings'].indexOf(ui.view) !== -1) renderView();
      },
      onTask: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.tasks = state.tasks.filter(function (x) { return x.id !== oldId; });
        else if (item) state.tasks = mergeById(state.tasks, item);
        updateChrome();
        if (modal.hidden && ['overview', 'tasks'].indexOf(ui.view) !== -1) renderView();
      },
      onEmail: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.emails = state.emails.filter(function (x) { return x.id !== oldId; });
        else if (item) state.emails = mergeById(state.emails, item);
        updateChrome();
        if (modal.hidden && ['overview', 'inbox'].indexOf(ui.view) !== -1) renderView();
      },
      onReminder: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.reminders = state.reminders.filter(function (x) { return x.id !== oldId; });
        else if (item) state.reminders = mergeById(state.reminders, item);
        updateChrome();
        if (modal.hidden && ['overview', 'reminders'].indexOf(ui.view) !== -1) renderView();
      },
      onNotification: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.notifications = state.notifications.filter(function (x) { return x.id !== oldId; });
        else if (item) {
          var wasPresent = state.notifications.some(function (x) { return x.id === item.id; });
          state.notifications = mergeById(state.notifications, item);
          state.notifications.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
          if (eventType === 'INSERT' && !wasPresent && !item.read) {
            fireDesktopNotification(item.title, item.body || '');
          }
        }
        renderNotificationsPanel();
      },
      onMeetingHistory: function (eventType, item, oldId) {
        if (eventType === 'DELETE') state.meetingHistory = state.meetingHistory.filter(function (x) { return x.id !== oldId; });
        else if (item) {
          state.meetingHistory = mergeById(state.meetingHistory, item);
          state.meetingHistory.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
        }
        updateChrome();
        if (modal.hidden && ui.view === 'history') renderMeetingHistory();
      },
    });
  }

  // 3-Stage Meeting Reminder Schedule (within the final 1 hour before any meeting):
  // Non-overlapping catch-up windows ensure no stage is silently skipped if a tab opens late:
  //   1) 40 min before meeting (fires between 41m and 21m before start)
  //   2) 20 min before meeting (fires between 21m and 6m before start)
  //   3)  5 min before meeting (fires between 6m before and 1m after start)
  var MEETING_ALERT_STAGES = [
    { key: '40', targetMin: 40, minWin: 21, maxWin: 41, strictMin: true,  label: '1st of 3 reminders',       titlePrefix: 'Meeting in ~40 min' },
    { key: '20', targetMin: 20, minWin: 6,  maxWin: 21, strictMin: true,  label: '2nd of 3 reminders',       titlePrefix: 'Meeting in ~20 min' },
    { key: '5',  targetMin: 5,  minWin: -1, maxWin: 6,  strictMin: false, label: 'Final reminder (3rd of 3)', titlePrefix: 'Meeting in 5 min' },
  ];

  function matchesAlertStage(diffMin, stage) {
    return stage.strictMin
      ? (diffMin > stage.minWin && diffMin <= stage.maxWin)
      : (diffMin >= stage.minWin && diffMin <= stage.maxWin);
  }

  function playAlertChime() {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      var ctx = new AudioCtx();
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, ctx.currentTime);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.06, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.36);
    } catch (e) { /* browser autoplay policy may block until user interacts */ }
  }

  function meetingStartMs(m) {
    if (!m || !m.date || !m.start) return NaN;
    var dp = m.date.split('-');
    var tp = m.start.split(':');
    return new Date(Number(dp[0]), Number(dp[1]) - 1, Number(dp[2]), Number(tp[0]), Number(tp[1]), 0, 0).getTime();
  }

  // Automatic 30s meeting (3-stage) & custom reminder alert watcher
  function checkDueAlerts() {
    if (!state.userId) return;
    var nowMs = Date.now();
    var now = new Date(nowMs);
    var today = Store.todayISO();
    var nowMins = now.getHours() * 60 + now.getMinutes();

    // 3-stage reminders for upcoming meetings in the final 1 hour
    if (state.preferences.meetingReminders !== false) {
      state.meetings.forEach(function (m) {
        if (m.status === 'completed') return;
        var startMs = meetingStartMs(m);
        if (isNaN(startMs)) return;
        var diffMin = (startMs - nowMs) / 60000;
        if (diffMin < -1 || diffMin > 60) return;

        MEETING_ALERT_STAGES.forEach(function (stage) {
          if (matchesAlertStage(diffMin, stage)) {
            var remainingLabel = diffMin <= 0.5 ? 'starting now' : Math.ceil(diffMin) + ' min left';
            var dedupeKey = 'mtg_stage_' + stage.key + '_' + m.id + '_' + m.date + '_' + m.start;
            var alreadyInList = state.notifications.some(function (n) { return n.dedupeKey === dedupeKey; });
            if (!alreadyInList && !firedAlertKeys[dedupeKey]) {
              playAlertChime();
              pushNotification({
                title: (diffMin <= 0.5 ? 'Starting now' : 'In ' + Math.ceil(diffMin) + ' min') + ': ' + m.title,
                body: 'Starts at ' + formatTime12(m.start) + ' (' + remainingLabel + ') · ' + stage.label,
                category: 'meeting',
                targetView: 'calendar',
                dedupeKey: dedupeKey,
                toast: true,
                desktop: true,
              });
              // Optional Gmail reminder email to the user for each 3-stage alert
              if (state.preferences.emailDigest && hasGoogleToken() && state.profile.email && !firedEmailKeys[dedupeKey]) {
                firedEmailKeys[dedupeKey] = true;
                var remSubj = 'Meeting Reminder (' + remainingLabel + '): ' + m.title;
                var remBody = [
                  'Heads up — your upcoming meeting is starting soon!',
                  '',
                  'Meeting: ' + m.title,
                  'Starts: ' + formatReadableDate(m.date) + ' at ' + formatTime12(m.start) + ' (' + remainingLabel + ')',
                  'Link / Location: ' + (m.location || 'Video Call'),
                  '',
                  '(' + stage.label + ' — MeetFlow AI)',
                ].join('\n');
                Store.sendViaGmail(state.profile.email.trim(), remSubj, remBody, state.profile.email.trim())
                  .catch(function (err) { console.warn('Reminder Gmail failed:', err); });
              }
            }
          }
        });
      });
    }

    // Active custom reminders that are due (within past 10 minutes)
    state.reminders.forEach(function (r) {
      if (!r.active || r.date !== today) return;
      var diff = nowMins - toMinutes(r.time);
      if (diff >= 0 && diff <= 10) {
        var remKey = 'rem_due_' + r.id + '_' + r.date + '_' + r.time;
        var exists = state.notifications.some(function (n) { return n.dedupeKey === remKey; });
        if (!exists && !firedAlertKeys[remKey]) {
          playAlertChime();
          pushNotification({
            title: 'Reminder: ' + r.title,
            body: 'Scheduled for ' + formatTime12(r.time),
            category: 'reminder',
            targetView: 'reminders',
            dedupeKey: remKey,
            toast: true,
            desktop: true,
          });
        }
      }
    });

    // Keep countdown & Sent/Scheduled badges live while viewing Smart Reminders
    if (modal.hidden && ui.view === 'reminders') renderReminders();
  }

  var lastAutoSyncAt = 0;
  var syncFailStreak = 0;
  var BASE_SYNC_MS = 180000;      // 3 min normal cadence
  var MAX_SYNC_MS = 900000;       // 15 min max exponential backoff
  var VISIBILITY_COOLDOWN_MS = 45000; // avoid hammering Google on rapid tab switches

  function scheduleNextAutoSync() {
    if (autoSyncTimer) window.clearTimeout(autoSyncTimer);
    var delay = Math.min(MAX_SYNC_MS, BASE_SYNC_MS * Math.pow(2, Math.min(syncFailStreak, 3)));
    autoSyncTimer = window.setTimeout(function () {
      if (!document.hidden) {
        runAutoBackgroundSync('interval');
      } else {
        scheduleNextAutoSync();
      }
    }, delay);
  }

  function isUserTyping() {
    var el = document.activeElement;
    if (!el) return false;
    var tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  // Efficient parallel Google Calendar & Gmail background sync with diff-only re-render & backoff
  async function runAutoBackgroundSync(reason) {
    if (isAutoSyncing || !state.userId) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('offline', 'Offline');
      scheduleNextAutoSync();
      return;
    }
    var nowMs = Date.now();
    if (reason === 'visibility' && nowMs - lastAutoSyncAt < VISIBILITY_COOLDOWN_MS) return;

    var token = await Store.ensureGoogleToken();
    if (!token) {
      setSyncStatus('online', 'Live Sync');
      scheduleNextAutoSync();
      return;
    }

    isAutoSyncing = true;
    lastAutoSyncAt = nowMs;
    setSyncStatus('syncing', 'Syncing...');

    var prevMeetingIds = {};
    state.meetings.forEach(function (m) { if (m.googleEventId) prevMeetingIds[m.googleEventId] = true; });
    var prevEmailIds = {};
    state.emails.forEach(function (e) { if (e.externalId) prevEmailIds[e.externalId] = true; });

    // Run Calendar + Gmail sync in PARALLEL for 2x faster background refresh
    var results = await Promise.allSettled([
      Store.syncGoogleCalendar(state.userId),
      Store.syncGmailInbox(state.userId),
    ]);
    var calOutcome = results[0];
    var mailOutcome = results[1];
    var anyChanged = false;
    var failCount = 0;

    if (calOutcome.status === 'fulfilled' && calOutcome.value) {
      state.meetings = calOutcome.value.meetings;
      state.profile.lastCalendarSync = new Date().toISOString();
      if (calOutcome.value.changed) anyChanged = true;
      var newEvents = state.meetings.filter(function (m) { return m.googleEventId && !prevMeetingIds[m.googleEventId]; });
      if (newEvents.length) {
        newEvents.forEach(function (ev) {
          recordMeetingHistory(ev, 'synced_google', 'Synced automatically from Google Calendar');
        });
        pushNotification({
          title: 'Google Calendar Synced',
          body: newEvents.length + ' new event(s) imported automatically.',
          category: 'sync',
          targetView: 'calendar',
          dedupeKey: 'gcal_auto_' + newEvents[0].googleEventId,
          toast: true,
        });
      }
    } else {
      failCount += 1;
    }

    if (mailOutcome.status === 'fulfilled' && mailOutcome.value) {
      state.emails = mailOutcome.value.emails;
      state.profile.lastGmailSync = new Date().toISOString();
      if (mailOutcome.value.changed) anyChanged = true;
      var newUnread = state.emails.filter(function (e) { return e.externalId && !prevEmailIds[e.externalId] && e.unread; });
      if (newUnread.length) {
        pushNotification({
          title: 'New Gmail: ' + newUnread[0].from,
          body: newUnread[0].subject,
          category: 'email',
          targetView: 'inbox',
          dedupeKey: 'gmail_new_' + newUnread[0].externalId,
          toast: true,
        });
      }
    } else {
      failCount += 1;
    }

    isAutoSyncing = false;
    if (failCount === 2) {
      syncFailStreak = Math.min(syncFailStreak + 1, 3);
      setSyncStatus('offline', 'Sync retrying');
    } else {
      syncFailStreak = 0;
      setSyncStatus('online', 'Live Sync');
    }

    updateChrome();
    // Only re-render when real data changed AND user isn't typing or editing inside a modal
    if (anyChanged && modal.hidden && !isUserTyping() && ['overview', 'calendar', 'inbox', 'meetings'].indexOf(ui.view) !== -1) {
      renderView();
    }
    scheduleNextAutoSync();
  }

  function startBackgroundAutomation() {
    if (alertTimer) window.clearInterval(alertTimer);
    if (autoSyncTimer) window.clearTimeout(autoSyncTimer);

    checkDueAlerts();
    alertTimer = window.setInterval(checkDueAlerts, 30000);

    // Kick off first smart sync right after boot if Google is connected
    if (hasGoogleToken()) {
      window.setTimeout(function () { runAutoBackgroundSync('boot'); }, 350);
    } else {
      scheduleNextAutoSync();
    }
  }

  // Smart tab-return & online-recovery sync (with 45s cooldown to avoid spam)
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && hasGoogleToken() && state.userId) {
      runAutoBackgroundSync('visibility');
    }
  });
  window.addEventListener('online', function () {
    syncFailStreak = 0;
    if (state.userId) {
      setSyncStatus('online', 'Live Sync');
      if (hasGoogleToken()) runAutoBackgroundSync('online');
    }
  });
  window.addEventListener('offline', function () {
    setSyncStatus('offline', 'Offline');
  });

  function updateChrome() {
    var nameEl = document.getElementById('sidebar-user-name');
    var emailEl = document.getElementById('sidebar-user-email');
    var avatarEl = document.getElementById('sidebar-avatar');
    if (nameEl) nameEl.textContent = state.profile.name;
    if (emailEl) emailEl.textContent = state.profile.email;
    if (avatarEl) avatarEl.textContent = initials(state.profile.name);

    var upcomingCount = state.meetings.filter(function (m) { return m.status !== 'completed'; }).length;
    var unreadCount = state.emails.filter(function (e) { return e.folder === 'inbox' && e.unread; }).length;
    var openTasks = state.tasks.filter(function (t) { return t.status !== 'completed'; }).length;
    var activeRem = state.reminders.filter(function (r) { return r.active; }).length;

    var bm = document.getElementById('badge-meetings');
    var bh = document.getElementById('badge-history');
    var be = document.getElementById('badge-emails');
    var bt = document.getElementById('badge-tasks');
    var br = document.getElementById('badge-reminders');
    if (bm) bm.textContent = upcomingCount;
    if (bh) bh.textContent = state.meetingHistory.length;
    if (be) { be.textContent = unreadCount; be.style.display = unreadCount > 0 ? 'inline-flex' : 'none'; }
    if (bt) bt.textContent = openTasks;
    if (br) br.textContent = activeRem;

    document.querySelectorAll('.sidebar-link[data-view], .mobile-tab[data-view]').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-view') === ui.view);
    });

    var titles = {
      overview: 'Overview',
      calendar: 'Smart Calendar',
      meetings: 'Meetings',
      history: 'Meeting History',
      inbox: 'Email Inbox',
      tasks: 'Tasks Board',
      reminders: 'Smart Reminders',
      assistant: 'AI Assistant',
      settings: 'Settings & Integrations',
    };
    topbarTitle.textContent = titles[ui.view] || 'Overview';
  }

  function switchView(view) {
    ui.view = view;
    setSidebarOpen(false);
    updateChrome();
    renderView();
    if (appContent) appContent.focus({ preventScroll: true });
  }

  function matchesSearch(text) {
    var q = ui.search.trim().toLowerCase();
    return !q || String(text || '').toLowerCase().indexOf(q) !== -1;
  }

  function buildAssistantContext() {
    var now = new Date();
    return {
      userName: (state.profile && state.profile.name) || 'User',
      today: Store.todayISO(),
      weekday: now.toLocaleDateString('en-US', { weekday: 'long' }),
      nowTime: now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }),
      timezone: (state.profile && state.profile.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      meetings: state.meetings.map(function (m) { return { id: m.id, title: m.title, date: m.date, start: m.start, end: m.end, location: m.location, participants: m.participants, status: m.status }; }),
      tasks: state.tasks.map(function (t) { return { title: t.title, due: t.due, priority: t.priority, category: t.category, status: t.status }; }),
      unreadEmails: state.emails.filter(function (e) { return e.folder === 'inbox' && e.unread; }).map(function (e) { return { from: e.from, subject: e.subject, time: e.time }; }),
      reminders: state.reminders.filter(function (r) { return r.active; }).map(function (r) { return { title: r.title, date: r.date, time: r.time }; }),
    };
  }

  // XSS-safe lightweight markdown + clickable link formatter for AI replies
  function formatInlineMd(escapedText) {
    return escapedText
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      .replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function renderRichAiText(raw) {
    var lines = String(raw || '').split('\n');
    var out = [];
    var inUl = false;
    var inOl = false;

    function closeLists() {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
    }

    lines.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed) { closeLists(); return; }

      var hMatch = trimmed.match(/^#{1,3}\s+(.+)$/);
      if (hMatch) {
        closeLists();
        out.push('<div class="ai-heading">' + formatInlineMd(esc(hMatch[1])) + '</div>');
        return;
      }

      var ulMatch = trimmed.match(/^(?:[-*•])\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push('</ol>'); inOl = false; }
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push('<li>' + formatInlineMd(esc(ulMatch[1])) + '</li>');
        return;
      }

      var olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push('</ul>'); inUl = false; }
        if (!inOl) { out.push('<ol>'); inOl = true; }
        out.push('<li>' + formatInlineMd(esc(olMatch[1])) + '</li>');
        return;
      }

      closeLists();
      out.push('<p>' + formatInlineMd(esc(trimmed)) + '</p>');
    });

    closeLists();
    return out.join('') || '<p></p>';
  }

  function extractEmails(text) {
    var matches = String(text || '').match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    var seen = {};
    return matches.filter(function (e) {
      var k = e.toLowerCase();
      if (seen[k]) return false;
      seen[k] = true;
      return true;
    });
  }

  function splitParticipantsAndEmails(raw) {
    var text = String(raw || '').trim();
    if (!text || text === 'TBD') return { names: '', emails: '' };
    var emails = extractEmails(text);
    // Strip matched emails and empty separators to preserve human-readable participant names
    var cleaned = text
      .replace(/\(\s*[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\s*[,;]\s*[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})*\s*\)/g, ' ')
      .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, ' ')
      .replace(/[|·]/g, ',');
    var nameParts = cleaned.split(/[,;]+/).map(function (p) { return p.trim(); }).filter(function (p) {
      return p && p.toUpperCase() !== 'TBD';
    });
    var seenNames = {};
    var uniqueNames = nameParts.filter(function (n) {
      var k = n.toLowerCase();
      if (seenNames[k]) return false;
      seenNames[k] = true;
      return true;
    });
    return { names: uniqueNames.join(', '), emails: emails.join(', ') };
  }

  function combineParticipantsAndEmails(namesRaw, emailsArr) {
    var cleanNames = String(namesRaw || '').trim();
    if (cleanNames.toUpperCase() === 'TBD') cleanNames = '';
    var seen = {};
    var cleanEmails = (emailsArr || []).filter(function (e) {
      var k = String(e || '').toLowerCase();
      if (!k || seen[k]) return false;
      seen[k] = true;
      return true;
    });
    if (cleanNames && cleanEmails.length) {
      // Avoid duplicating if the user already pasted the exact email inside Participants
      var nameOnly = splitParticipantsAndEmails(cleanNames).names;
      return nameOnly ? (nameOnly + ' · ' + cleanEmails.join(', ')) : cleanEmails.join(', ');
    }
    if (cleanNames) return cleanNames;
    if (cleanEmails.length) return cleanEmails.join(', ');
    return 'TBD';
  }

  function buildMeetingInviteBody(meeting, isSelf, eventType) {
    var mode = eventType || 'scheduled';
    var parsedPeople = splitParticipantsAndEmails(meeting.participants);
    var intro = mode === 'rescheduled'
      ? (isSelf
          ? 'Your meeting has been rescheduled in MeetFlow AI. Here are the updated details:'
          : 'Hi, the following meeting has been rescheduled. Please note the updated time:')
      : mode === 'cancelled'
        ? (isSelf
            ? 'Your meeting has been cancelled and removed from your schedule via MeetFlow AI.'
            : 'Hi, the following meeting has been cancelled by the organizer.')
        : (isSelf
            ? 'Your meeting has been scheduled and saved to your calendar via MeetFlow AI.'
            : 'Hi, you have been invited to the following meeting scheduled via MeetFlow AI.');
    var lines = [
      intro,
      '',
      'Meeting: ' + meeting.title,
      'Date: ' + formatReadableDate(meeting.date) + ' (' + meeting.date + ')',
      'Time: ' + formatTime12(meeting.start) + ' – ' + formatTime12(meeting.end),
      'Link / Location: ' + (meeting.location || 'Video Call'),
    ];
    if (parsedPeople.names) lines.push('Participants: ' + parsedPeople.names);
    if (meeting.agenda && mode !== 'cancelled') lines.push('Agenda: ' + meeting.agenda);
    lines.push('', isSelf ? '— MeetFlow AI' : (mode === 'cancelled' ? 'Sorry for any inconvenience.\n— ' : 'Looking forward to speaking with you!\n— ') + (state.profile.name || 'MeetFlow AI'));
    return lines.join('\n');
  }

  async function sendMeetingGmailNotice(meeting, recipients, includeSelf, eventType) {
    var mode = eventType || 'scheduled';
    var sentTo = [];
    var failed = [];
    var ownerEmail = (state.profile && state.profile.email) ? state.profile.email.trim() : '';

    var selfPrefix = mode === 'rescheduled' ? 'Meeting Rescheduled: ' : mode === 'cancelled' ? 'Meeting Cancelled: ' : 'Meeting Confirmed: ';
    var guestPrefix = mode === 'rescheduled' ? 'Meeting Rescheduled: ' : mode === 'cancelled' ? 'Meeting Cancelled: ' : 'Meeting Invite: ';

    var targets = [];
    if (includeSelf && ownerEmail) {
      targets.push({ email: ownerEmail, isSelf: true, subject: selfPrefix + meeting.title });
    }
    (recipients || []).forEach(function (em) {
      var clean = String(em || '').trim();
      if (!clean || clean.toLowerCase() === ownerEmail.toLowerCase()) return;
      targets.push({ email: clean, isSelf: false, subject: guestPrefix + meeting.title });
    });

    if (!targets.length) return { sentTo: sentTo, failed: failed };

    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      var body = buildMeetingInviteBody(meeting, t.isSelf, mode);
      try {
        var res = await Store.sendViaGmail(t.email, t.subject, body, ownerEmail);
        var sentLive = Boolean(res && res.sent);
        var savedEml = await Store.upsertEmail(state.userId, {
          from: 'To: ' + t.email,
          fromEmail: t.email,
          subject: t.subject,
          preview: body.slice(0, 90),
          body: body,
          time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
          folder: 'sent',
          unread: false,
          starred: false,
          important: false,
          externalId: sentLive ? (res.id || null) : null,
          source: sentLive ? 'gmail' : 'manual',
        });
        state.emails.unshift(savedEml);
        if (sentLive) sentTo.push(t.email);
        else failed.push(t.email + ' (connect Gmail to send externally)');
      } catch (err) {
        failed.push(t.email + ' (' + ((err && err.message) || 'send error') + ')');
      }
    }
    return { sentTo: sentTo, failed: failed };
  }

  function openMeetingInviteModal(meeting) {
    var defaultBody = buildMeetingInviteBody(meeting, false);
    var prefillTo = extractEmails(meeting.participants || '').join(', ');
    openModal(
      'Send Meeting Link via Gmail',
      '<form id="invite-form"><div class="modal-body modal-form-body">' +
        '<div class="field-group"><label class="field-label" for="inv-to">Recipient Email(s)</label><input id="inv-to" class="input-control" type="text" required value="' + esc(prefillTo) + '" placeholder="colleague@gmail.com, client@company.com"></div>' +
        '<div class="field-group"><label class="field-label" for="inv-subject">Subject</label><input id="inv-subject" class="input-control" type="text" required value="' + esc('Meeting Invite: ' + meeting.title) + '"></div>' +
        '<div class="field-group"><label class="field-label" for="inv-body">Message &amp; Meeting Link</label><textarea id="inv-body" class="input-control" style="min-height:150px;" required>' + esc(defaultBody) + '</textarea></div>' +
        '<p class="panel-meta">' + (hasGoogleToken() ? 'Will send directly via your connected Gmail account.' : 'Connect Google in Settings to deliver via real Gmail.') + '</p>' +
      '</div><div class="modal-footer modal-footer-gap">' +
        '<button type="button" class="btn btn-outline btn-sm" id="inv-cancel">Cancel</button>' +
        '<button type="submit" class="btn btn-primary btn-sm" id="inv-submit">Send via Gmail</button>' +
      '</div></form>',
      function (root) {
        root.querySelector('#inv-cancel').addEventListener('click', closeModal);
        root.querySelector('#invite-form').addEventListener('submit', async function (e) {
          e.preventDefault();
          var btn = root.querySelector('#inv-submit');
          var emails = extractEmails(root.querySelector('#inv-to').value);
          if (!emails.length) {
            showToast('Please enter at least one valid email address.', 'error');
            return;
          }
          btn.disabled = true; btn.textContent = 'Sending...';
          var subject = root.querySelector('#inv-subject').value.trim();
          var body = root.querySelector('#inv-body').value.trim();
          var sentOk = [];
          var lastErr = null;
          var ownerEmail = (state.profile && state.profile.email) ? state.profile.email.trim() : '';
          for (var i = 0; i < emails.length; i++) {
            try {
              var res = await Store.sendViaGmail(emails[i], subject, body, ownerEmail);
              var live = Boolean(res && res.sent);
              var saved = await Store.upsertEmail(state.userId, {
                from: 'To: ' + emails[i], fromEmail: emails[i], subject: subject, preview: body.slice(0, 90), body: body,
                time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
                folder: 'sent', unread: false, starred: false, important: false,
                externalId: live ? (res.id || null) : null,
                source: live ? 'gmail' : 'manual',
              });
              state.emails.unshift(saved);
              if (live) sentOk.push(emails[i]);
              else lastErr = 'Gmail token not active — reconnect Google to send real emails.';
            } catch (err) {
              lastErr = (err && err.message) || 'Gmail send failed.';
            }
          }
          updateChrome();
          if (sentOk.length) {
            recordMeetingHistory(meeting, 'invite_sent', 'Meeting link emailed via Gmail to: ' + sentOk.join(', '));
            closeModal();
            showToast('Meeting link sent via Gmail to ' + sentOk.join(', ') + '!', 'success');
          } else {
            showToast(lastErr || 'Could not send invite.', 'error');
            btn.disabled = false; btn.textContent = 'Send via Gmail';
          }
        });
      }
    );
  }

  // ------------------------------------------------------------------------
  // AI Assistant Action Executor + Local Command Fallback
  // ------------------------------------------------------------------------
  // Execute ONE or MANY AI Assistant actions (supports batch 15-min interview slots accurately!)
  async function executeAssistantActions(actionsInput, originalPrompt) {
    var list = Array.isArray(actionsInput)
      ? actionsInput.filter(function (a) { return a && typeof a === 'object'; }).slice(0, 25)
      : (actionsInput && typeof actionsInput === 'object' ? [actionsInput] : []);
    if (!list.length) return '';

    var schedCount = list.filter(function (a) { return a.type === 'schedule_meeting'; }).length;
    var isBatchSchedule = schedCount > 1;
    var liveToken = list.some(function (a) { return a.type === 'schedule_meeting' || a.type === 'email_meeting_invite'; })
      ? await Store.ensureGoogleToken()
      : null;

    var receipts = [];
    var batchSummaryRows = [];

    for (var idx = 0; idx < list.length; idx++) {
      var action = list[idx];
      if (action.type === 'add_task' && action.title) {
        var st = ['todo', 'in_progress', 'completed'].indexOf(action.status) !== -1 ? action.status : 'todo';
        var savedTask = await Store.upsertTask(state.userId, {
          title: String(action.title).trim(),
          due: action.due || Store.todayISO(),
          priority: ['high', 'medium', 'low'].indexOf(action.priority) !== -1 ? action.priority : 'medium',
          category: action.category || 'General',
          status: st,
        });
        state.tasks.unshift(savedTask);
        receipts.push('Task added: **' + savedTask.title + '** (' + formatReadableDate(savedTask.due) + ')');
      } else if (action.type === 'update_task_status' && action.taskTitle) {
        var targetStatus = ['todo', 'in_progress', 'completed'].indexOf(action.status) !== -1 ? action.status : 'in_progress';
        var needle = String(action.taskTitle).toLowerCase();
        var found = state.tasks.find(function (t) { return t.title.toLowerCase().indexOf(needle) !== -1; });
        if (found) {
          var upd = await Store.upsertTask(state.userId, Object.assign({}, found, { status: targetStatus, completed: targetStatus === 'completed' }));
          state.tasks = state.tasks.map(function (t) { return t.id === found.id ? upd : t; });
          receipts.push('Task moved: **' + upd.title + '** → ' + targetStatus.replace('_', ' '));
        } else {
          receipts.push('Task not found: "' + action.taskTitle + '"');
        }
      } else if (action.type === 'email_meeting_invite' && action.to) {
        // Strict matching ONLY — NEVER fall back to an unrelated meeting like an old "Founder se meeting"!
        var mtgFound = null;
        if (action.meetingId) {
          mtgFound = state.meetings.find(function (x) { return x.id === action.meetingId; }) || null;
        }
        if (!mtgFound && action.meetingTitle) {
          var mNeedle = String(action.meetingTitle).trim().toLowerCase();
          var exactCandidates = state.meetings.filter(function (x) {
            return x.title.toLowerCase() === mNeedle || x.title.toLowerCase().indexOf(mNeedle) !== -1;
          });
          if (action.date) {
            var byDate = exactCandidates.filter(function (x) { return x.date === action.date; });
            if (byDate.length) exactCandidates = byDate;
          }
          if (action.start) {
            var byStart = exactCandidates.filter(function (x) { return x.start === action.start; });
            if (byStart.length) exactCandidates = byStart;
          }
          // Only match if unambiguous or exact title+date/start matched
          if (exactCandidates.length === 1 || (exactCandidates.length > 1 && action.date && action.start)) {
            mtgFound = exactCandidates[0];
          }
        }
        if (!mtgFound) {
          receipts.push('Not sent — no exact matching meeting found in your calendar for "' + (action.meetingTitle || action.meetingId || 'unknown') + '". Nothing was emailed.');
          continue;
        }
        var targetEmails = extractEmails(action.to);
        if (!targetEmails.length) {
          receipts.push('Not sent — invalid recipient email "' + action.to + '".');
          continue;
        }
        var notice = await sendMeetingGmailNotice(mtgFound, targetEmails, false, 'scheduled');
        if (notice.sentTo.length) {
          recordMeetingHistory(mtgFound, 'invite_sent', 'Gmail sent to: ' + notice.sentTo.join(', '));
          receipts.push('Sent **' + mtgFound.title + '** (' + formatReadableDate(mtgFound.date) + ', ' + formatTime12(mtgFound.start) + ' – ' + formatTime12(mtgFound.end) + ') to ' + notice.sentTo.join(', '));
        }
        if (notice.failed.length) {
          receipts.push('Failed: ' + notice.failed.join('; '));
        }
      } else if (action.type === 'schedule_meeting' && action.title) {
        // In batch mode, ONLY use THIS action's attendee email(s) — never leak all 7 emails from originalPrompt into slot #1!
        var attendeeSources = [];
        if (Array.isArray(action.attendees)) attendeeSources.push(action.attendees.join(', '));
        else if (action.attendees) attendeeSources.push(String(action.attendees));
        if (Array.isArray(action.emails)) attendeeSources.push(action.emails.join(', '));
        else if (action.emails) attendeeSources.push(String(action.emails));
        if (action.participants) attendeeSources.push(String(action.participants));
        var attendees = extractEmails(attendeeSources.join(', '));
        if (!attendees.length && !isBatchSchedule && originalPrompt) {
          attendees = extractEmails(String(originalPrompt));
        }

        var mtg = {
          title: String(action.title).trim(),
          date: action.date || Store.todayISO(),
          start: action.start || '15:00',
          end: action.end || '15:30',
          location: action.location || 'Video Call',
          participants: attendees.length ? attendees.join(', ') : (action.participants ? String(action.participants).trim() : 'Self'),
          agenda: action.agenda ? String(action.agenda).trim() : 'Scheduled via MeetFlow AI.',
          color: 'teal',
          status: 'upcoming',
          source: 'manual',
        };

        var gResult = null;
        if (liveToken) {
          gResult = await Store.pushMeetingToGoogleCalendar(mtg, attendees);
          if (gResult && gResult.id) {
            mtg.googleEventId = gResult.id;
            mtg.source = 'google_calendar';
            if (gResult.meetLink) mtg.location = gResult.meetLink;
            else if (gResult.htmlLink) mtg.location = gResult.htmlLink;
          }
        }

        var savedMtg = await Store.upsertMeeting(state.userId, mtg);
        state.meetings.push(savedMtg);
        recordMeetingHistory(savedMtg, 'created', 'Scheduled via MeetFlow AI Assistant' + (attendees.length ? ' · Invited: ' + attendees.join(', ') : ''));

        // Send individual exact slot invite to candidate(s); for single meeting also email user confirmation
        var emailReport = await sendMeetingGmailNotice(savedMtg, attendees, !isBatchSchedule, 'scheduled');
        if (emailReport.sentTo.length) {
          recordMeetingHistory(savedMtg, 'invite_sent', 'Gmail sent to: ' + emailReport.sentTo.join(', '));
        }

        var slotLabel = formatReadableDate(savedMtg.date) + ' · ' + formatTime12(savedMtg.start) + ' – ' + formatTime12(savedMtg.end);
        var statusBits = [savedMtg.source === 'google_calendar' ? 'Calendar ✅' : 'Calendar ⚠️ (reconnect Google)'];
        if (gResult && gResult.meetLink) statusBits.push(gResult.meetLink);
        if (emailReport.sentTo.length) statusBits.push('Gmail sent to: ' + emailReport.sentTo.join(', '));
        if (emailReport.failed.length) statusBits.push('Gmail failed: ' + emailReport.failed.join('; '));
        receipts.push('- **' + savedMtg.title + '** (' + slotLabel + ') — ' + statusBits.join(' · '));
        batchSummaryRows.push('- ' + slotLabel + ' — ' + savedMtg.title + ' — ' + (attendees.join(', ') || 'Self') + (gResult && gResult.meetLink ? ' (' + gResult.meetLink + ')' : ''));
      }
    }

    // For batch schedules (>1 slots), send ONE clean consolidated summary email to the user instead of N duplicate self-emails
    if (isBatchSchedule && batchSummaryRows.length) {
      var ownerEmail = (state.profile && state.profile.email) ? state.profile.email.trim() : '';
      if (ownerEmail && liveToken) {
        try {
          var sumSubj = 'Scheduled ' + batchSummaryRows.length + ' Meetings — MeetFlow AI Summary';
          var sumBody = ['Your ' + batchSummaryRows.length + ' meeting slots have been scheduled:', '', batchSummaryRows.join('\n'), '', '— MeetFlow AI'].join('\n');
          await Store.sendViaGmail(ownerEmail, sumSubj, sumBody, ownerEmail);
          receipts.push('- Summary confirmation sent to your Gmail: ' + ownerEmail);
        } catch (e) { /* non-fatal */ }
      }
      pushNotification({
        title: 'Scheduled ' + batchSummaryRows.length + ' Meetings',
        body: 'Individual calendar events, Meet links & invites processed.',
        category: 'meeting',
        targetView: 'meetings',
        toast: false,
        desktop: true,
      });
      showToast('Scheduled ' + batchSummaryRows.length + ' meeting slot(s)!', 'success');
    } else if (schedCount === 1 && state.meetings.length) {
      var latestM = state.meetings[state.meetings.length - 1];
      showToast('Scheduled: ' + latestM.title, 'success');
      pushNotification({
        title: 'Meeting Scheduled: ' + latestM.title,
        body: formatReadableDate(latestM.date) + ' at ' + formatTime12(latestM.start) + (latestM.location.indexOf('http') === 0 ? ' · Meet link ready' : ''),
        category: 'meeting',
        targetView: 'meetings',
        toast: false,
        desktop: true,
      });
    }

    if (!receipts.length) return '';
    return '**Verified Execution Status:**\n' + receipts.join('\n');
  }

  async function runLocalFallbackCommand(rawText) {
    var text = rawText.trim();
    var lower = text.toLowerCase();
    var today = Store.todayISO();
    var tomorrow = Store.addDaysISO(1);

    // Move task to in progress / completed / todo
    var moveMatch = text.match(/^(?:move|mark|set)\s+(?:task\s+)?["']?(.+?)["']?\s+(?:to|as)\s+(in\s+progress|todo|to\s+do|completed|done)$/i);
    if (moveMatch) {
      var rawTarget = moveMatch[2].toLowerCase();
      var newSt = rawTarget.indexOf('progress') !== -1 ? 'in_progress' : (rawTarget.indexOf('done') !== -1 || rawTarget.indexOf('completed') !== -1) ? 'completed' : 'todo';
      var q = moveMatch[1].trim().toLowerCase();
      var matchTask = state.tasks.find(function (t) { return t.title.toLowerCase().indexOf(q) !== -1; });
      if (!matchTask) return 'Could not find a task matching "' + moveMatch[1].trim() + '".';
      var updated = await Store.upsertTask(state.userId, Object.assign({}, matchTask, { status: newSt, completed: newSt === 'completed' }));
      state.tasks = state.tasks.map(function (t) { return t.id === matchTask.id ? updated : t; });
      return 'Moved task "' + updated.title + '" to ' + (newSt === 'in_progress' ? 'In Progress' : newSt === 'completed' ? 'Completed' : 'To Do') + '.';
    }

    var taskMatch = text.match(/^(?:add|create|new)\s+(?:a\s+)?(?:task|todo|to-do)[:\s]+(.+)$/i);
    if (taskMatch) {
      var title = taskMatch[1].trim();
      var due = /\btomorrow\b/i.test(title) ? tomorrow : today;
      var priority = /\b(high|urgent|important)\b/i.test(title) ? 'high' : /\blow\b/i.test(title) ? 'low' : 'medium';
      var status = /\bin\s+progress\b/i.test(title) ? 'in_progress' : 'todo';
      title = title.replace(/\s+(?:due\s+)?(?:today|tomorrow|in progress)\s*$/gi, '').trim() || taskMatch[1].trim();
      var saved = await Store.upsertTask(state.userId, { title: title, due: due, priority: priority, category: 'General', status: status });
      state.tasks.unshift(saved);
      return 'Task added (' + (status === 'in_progress' ? 'In Progress' : 'To Do') + '):\n• "' + saved.title + '" (Due: ' + formatReadableDate(saved.due) + ')';
    }

    var mtgMatch = text.match(/^(?:schedule|add|create|book)\s+(?:a\s+)?meeting[:\s]+(.+)$/i);
    if (mtgMatch) {
      var rest = mtgMatch[1].trim();
      var date = /\btomorrow\b/i.test(rest) ? tomorrow : today;
      var start = '15:00';
      var tm = rest.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
      if (tm) {
        var hr = Number(tm[1]);
        var mn = Number(tm[2] || '0');
        var ap = (tm[3] || '').toLowerCase();
        if (ap === 'pm' && hr < 12) hr += 12;
        if (ap === 'am' && hr === 12) hr = 0;
        start = fromMinutes(Math.min(22, Math.max(6, hr)) * 60 + mn);
      }
      var cleanTitle = rest.replace(/\btomorrow\b|\btoday\b/gi, '').replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, '').replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '').replace(/\s+/g, ' ').trim() || 'New Meeting';
      var end = fromMinutes(toMinutes(start) + Number(state.preferences.defaultDuration || 30));
      var fbAttendees = extractEmails(rest);
      var fbDraft = { title: cleanTitle, date: date, start: start, end: end, location: 'Video Call', participants: fbAttendees.length ? fbAttendees.join(', ') : 'TBD', agenda: 'Created from AI Assistant.', color: 'teal', status: 'upcoming', source: 'manual' };
      var fbToken = await Store.ensureGoogleToken();
      var fbGRes = null;
      if (fbToken) {
        fbGRes = await Store.pushMeetingToGoogleCalendar(fbDraft, fbAttendees);
        if (fbGRes && fbGRes.id) {
          fbDraft.googleEventId = fbGRes.id;
          fbDraft.source = 'google_calendar';
          if (fbGRes.meetLink) fbDraft.location = fbGRes.meetLink;
          else if (fbGRes.htmlLink) fbDraft.location = fbGRes.htmlLink;
        }
      }
      var savedM = await Store.upsertMeeting(state.userId, fbDraft);
      state.meetings.push(savedM);
      recordMeetingHistory(savedM, 'created', 'Scheduled via MeetFlow AI Assistant');
      var fbMail = await sendMeetingGmailNotice(savedM, fbAttendees, true, 'scheduled');
      if (fbMail.sentTo.length) recordMeetingHistory(savedM, 'invite_sent', 'Gmail sent to: ' + fbMail.sentTo.join(', '));
      var fbOut = ['Meeting scheduled:\n• ' + savedM.title + ' — ' + formatReadableDate(savedM.date) + ' at ' + formatTime12(savedM.start)];
      if (fbGRes && fbGRes.meetLink) fbOut.push('• Google Meet: ' + fbGRes.meetLink);
      if (fbMail.sentTo.length) fbOut.push('• Gmail sent to: ' + fbMail.sentTo.join(', '));
      else if (fbMail.failed.length) fbOut.push('• Gmail note: ' + fbMail.failed[0]);
      return fbOut.join('\n');
    }

    if (lower.indexOf('free') !== -1 || lower.indexOf('slot') !== -1) {
      var td = lower.indexOf('tomorrow') !== -1 ? tomorrow : today;
      var busy = state.meetings.filter(function (m) { return m.date === td && m.status !== 'completed'; }).sort(function (a, b) { return toMinutes(a.start) - toMinutes(b.start); });
      var cursor = 9 * 60, endDay = 18 * 60, gaps = [];
      busy.forEach(function (m) {
        var s = toMinutes(m.start), e = toMinutes(m.end);
        if (s - cursor >= 30) gaps.push(formatTime12(fromMinutes(cursor)) + ' – ' + formatTime12(fromMinutes(s)));
        cursor = Math.max(cursor, e);
      });
      if (endDay - cursor >= 30) gaps.push(formatTime12(fromMinutes(cursor)) + ' – ' + formatTime12(fromMinutes(endDay)));
      return gaps.length ? 'Open slots on ' + formatReadableDate(td) + ':\n' + gaps.map(function (g) { return '• ' + g; }).join('\n') : 'No open 30+ min slots found.';
    }

    if (lower.indexOf('meeting') !== -1 || lower.indexOf('schedule') !== -1 || lower.indexOf('calendar') !== -1) {
      var dt = lower.indexOf('tomorrow') !== -1 ? tomorrow : today;
      var list = state.meetings.filter(function (m) { return m.date === dt; }).sort(function (a, b) { return toMinutes(a.start) - toMinutes(b.start); });
      return list.length ? 'Schedule for ' + formatReadableDate(dt) + ':\n' + list.map(function (m) { return '• ' + formatTime12(m.start) + ' – ' + formatTime12(m.end) + ': ' + m.title; }).join('\n') : 'No meetings for ' + formatReadableDate(dt) + '.';
    }

    if (lower.indexOf('task') !== -1 || lower.indexOf('progress') !== -1) {
      var todo = state.tasks.filter(function (t) { return t.status === 'todo'; });
      var prog = state.tasks.filter(function (t) { return t.status === 'in_progress'; });
      return 'Tasks summary:\n• To Do: ' + todo.length + '\n• In Progress: ' + prog.length + (prog.length ? '\n' + prog.map(function (t) { return '  – ' + t.title; }).join('\n') : '');
    }

    if (lower.indexOf('email') !== -1 || lower.indexOf('gmail') !== -1 || lower.indexOf('inbox') !== -1) {
      var unread = state.emails.filter(function (e) { return e.folder === 'inbox' && e.unread; });
      return unread.length ? 'Unread emails (' + unread.length + '):\n' + unread.map(function (e) { return '• ' + e.from + ' — "' + e.subject + '"'; }).join('\n') : 'No unread emails.';
    }

    return 'Smart Mode reply (set GEMINI_API_KEY in Supabase Edge Function secrets for full Gemini AI).\nTry:\n• "What are my meetings today?"\n• "Find a free slot today"\n• "Add task: Prepare slides tomorrow"\n• "Move task Reply to Maya to in progress"\n• "Schedule meeting Sync tomorrow at 3pm"';
  }

  async function pushAssistantExchange(promptText) {
    var trimmed = promptText.trim();
    if (!trimmed) return;
    try {
      var uMsg = await Store.addAssistantMessage(state.userId, 'user', trimmed);
      state.assistantHistory.push(uMsg);
      var replyText = '';

      if (ui.aiStatus === 'ready') {
        try {
          var aiData = await Store.askGeminiAssistant(
            trimmed,
            buildAssistantContext(),
            state.assistantHistory.slice(-11, -1)
          );
          replyText = (aiData && aiData.reply) ? aiData.reply : 'Done.';
          var aiActions = (aiData && Array.isArray(aiData.actions) && aiData.actions.length)
            ? aiData.actions
            : (aiData && aiData.action ? [aiData.action] : []);
          if (aiActions.length) {
            var extraNote = await executeAssistantActions(aiActions, trimmed);
            if (extraNote) replyText += '\n\n' + extraNote;
          }
        } catch (edgeErr) {
          var fallback = await runLocalFallbackCommand(trimmed);
          replyText = fallback + '\n\n(Note: Gemini API unavailable — ' + ((edgeErr && edgeErr.message) || 'check Edge Function secret') + ')';
        }
      } else {
        replyText = await runLocalFallbackCommand(trimmed);
      }

      var aMsg = await Store.addAssistantMessage(state.userId, 'ai', replyText);
      state.assistantHistory.push(aMsg);
      updateChrome();
    } catch (err) {
      handleDbError(err, 'Could not send message.');
    }
  }

  // ------------------------------------------------------------------------
  // CRUD Modals
  // ------------------------------------------------------------------------
  function openMeetingModal(existing, presetDate) {
    var m = existing || { id: null, title: '', date: presetDate || Store.todayISO(), start: '10:00', end: '10:30', location: 'Video Call', participants: '', agenda: '', color: 'teal', status: 'upcoming', googleEventId: null, source: 'manual' };
    var parsedPeople = splitParticipantsAndEmails(m.participants);
    openModal(m.id ? 'Edit Meeting' : 'Schedule Meeting',
      '<form id="meeting-form"><div class="modal-body modal-form-body">' +
        '<div class="field-group"><label class="field-label" for="mf-title">Meeting Title</label><input id="mf-title" class="input-control" type="text" required value="' + esc(m.title) + '"></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="mf-date">Date</label><input id="mf-date" class="input-control" type="date" required value="' + esc(m.date) + '"></div><div class="field-group"><label class="field-label" for="mf-color">Color</label><select id="mf-color" class="input-control"><option value="teal"' + (m.color === 'teal' ? ' selected' : '') + '>Deep Teal</option><option value="emerald"' + (m.color === 'emerald' ? ' selected' : '') + '>Emerald</option><option value="slate"' + (m.color === 'slate' ? ' selected' : '') + '>Slate</option></select></div></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="mf-start">Start</label><input id="mf-start" class="input-control" type="time" required value="' + esc(m.start) + '"></div><div class="field-group"><label class="field-label" for="mf-end">End</label><input id="mf-end" class="input-control" type="time" required value="' + esc(m.end) + '"></div></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="mf-location">Location / Meet Link</label><input id="mf-location" class="input-control" type="text" value="' + esc(m.location) + '" placeholder="Auto Meet link when synced"></div><div class="field-group"><label class="field-label" for="mf-participants">Participants</label><input id="mf-participants" class="input-control" type="text" value="' + esc(parsedPeople.names) + '" placeholder="e.g. Founder, Rahul, Client"></div></div>' +
        '<div class="field-group"><label class="field-label" for="mf-attendee-emails">Attendee Email(s)</label><input id="mf-attendee-emails" class="input-control" type="text" value="' + esc(parsedPeople.emails) + '" placeholder="founder@company.com, rahul@gmail.com"></div>' +
        '<div class="field-group"><label class="field-label" for="mf-agenda">Agenda / Notes</label><textarea id="mf-agenda" class="input-control">' + esc(m.agenda) + '</textarea></div>' +
        (!m.googleEventId && hasGoogleToken() ? '<label class="checkbox-label"><input type="checkbox" id="mf-push-google" checked><span>Save to Google Calendar &amp; generate Google Meet link</span></label>' : '') +
        (hasGoogleToken()
          ? (m.id
            ? '<label class="checkbox-label"><input type="checkbox" id="mf-email-confirm"><span>Send Gmail update/invite to me &amp; attendee email(s)</span></label>'
            : '<label class="checkbox-label"><input type="checkbox" id="mf-email-confirm" checked><span>Send Gmail confirmation to me &amp; invites to attendee emails</span></label>')
          : '<div class="auth-banner" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;font-size:12.5px;line-height:1.45;"><span><strong>Gmail token expired:</strong> Refresh sync to send confirmation &amp; invite emails + Meet links.</span><button type="button" class="btn btn-primary btn-sm" id="mf-refresh-google">Refresh Sync</button></div>') +
      '</div><div class="modal-footer modal-footer-gap">' +
        (m.id ? '<button type="button" class="btn btn-danger btn-sm" id="mf-delete" style="margin-right:auto;">Delete</button>' : '') +
        (m.id ? '<button type="button" class="btn btn-outline btn-sm" id="mf-send-invite">Send Link</button>' : '') +
        '<button type="button" class="btn btn-outline btn-sm" id="mf-cancel">Cancel</button>' +
        '<button type="submit" class="btn btn-primary btn-sm" id="mf-submit">' + (m.id ? 'Save Changes' : 'Create Meeting') + '</button>' +
      '</div></form>',
      function (root) {
        root.querySelector('#mf-cancel').addEventListener('click', closeModal);
        var refreshBtn = root.querySelector('#mf-refresh-google');
        if (refreshBtn) refreshBtn.addEventListener('click', triggerGoogleConnect);
        var invBtn = root.querySelector('#mf-send-invite');
        if (invBtn) {
          invBtn.addEventListener('click', function () { openMeetingInviteModal(m); });
        }
        var delBtn = root.querySelector('#mf-delete');
        if (delBtn) {
          delBtn.addEventListener('click', async function () {
            try {
              var cancelEmails = extractEmails(m.participants || '');
              if (m.googleEventId && hasGoogleToken()) {
                await Store.deleteGoogleCalendarEvent(m.googleEventId, cancelEmails.length > 0);
              }
              await Store.deleteMeeting(state.userId, m.id);
              state.meetings = state.meetings.filter(function (x) { return x.id !== m.id; });
              await recordMeetingHistory(m, 'deleted', 'Meeting deleted & cancelled');
              if (hasGoogleToken()) {
                var cNotice = await sendMeetingGmailNotice(m, cancelEmails, true, 'cancelled');
                if (cNotice.sentTo.length) showToast('Cancellation email sent to: ' + cNotice.sentTo.join(', '), 'success');
              }
              pushNotification({
                title: 'Meeting Cancelled: ' + m.title,
                body: formatReadableDate(m.date) + ' at ' + formatTime12(m.start),
                category: 'meeting',
                targetView: 'meetings',
                toast: false,
                desktop: true,
              });
              updateChrome(); closeModal(); renderView(); showToast('Meeting deleted.', 'success');
            } catch (err) { handleDbError(err); }
          });
        }
        root.querySelector('#meeting-form').addEventListener('submit', async function (e) {
          e.preventDefault();
          var btn = root.querySelector('#mf-submit'); btn.disabled = true;
          try {
            var rawParticipantNames = root.querySelector('#mf-participants').value.trim();
            var rawAttendeeEmails = root.querySelector('#mf-attendee-emails').value.trim();
            var attendeeList = extractEmails(rawAttendeeEmails + ' ' + rawParticipantNames);
            var draft = {
              id: m.id,
              title: root.querySelector('#mf-title').value.trim(),
              date: root.querySelector('#mf-date').value,
              start: root.querySelector('#mf-start').value,
              end: root.querySelector('#mf-end').value,
              location: root.querySelector('#mf-location').value.trim() || 'Video Call',
              participants: combineParticipantsAndEmails(rawParticipantNames, attendeeList),
              agenda: root.querySelector('#mf-agenda').value.trim(),
              color: root.querySelector('#mf-color').value,
              status: m.status || 'upcoming',
              googleEventId: m.googleEventId,
              source: m.source || 'manual',
            };
            var pushCb = root.querySelector('#mf-push-google');
            var emailCb = root.querySelector('#mf-email-confirm');
            var prevEmails = extractEmails(m.participants || '').map(function (x) { return x.toLowerCase(); });
            var newAttendees = attendeeList.filter(function (x) { return prevEmails.indexOf(x.toLowerCase()) === -1; });
            if (!draft.googleEventId && pushCb && pushCb.checked) {
              var gRes = await Store.pushMeetingToGoogleCalendar(draft, attendeeList);
              if (gRes && gRes.id) {
                draft.googleEventId = gRes.id;
                draft.source = 'google_calendar';
                if (gRes.meetLink) draft.location = gRes.meetLink;
                else if (gRes.htmlLink) draft.location = gRes.htmlLink;
              }
            } else if (m.id && draft.googleEventId && hasGoogleToken()) {
              var gPatch = await Store.updateGoogleCalendarEvent(draft.googleEventId, draft, attendeeList);
              if (gPatch && gPatch.meetLink && (!draft.location || draft.location === 'Video Call')) {
                draft.location = gPatch.meetLink;
              }
            }
            var saved = await Store.upsertMeeting(state.userId, draft);
            var timeChanged = false;
            if (m.id) {
              state.meetings = state.meetings.map(function (x) { return x.id === m.id ? saved : x; });
              timeChanged = m.date !== saved.date || m.start !== saved.start || m.end !== saved.end;
              recordMeetingHistory(
                saved,
                timeChanged ? 'rescheduled' : 'updated',
                timeChanged
                  ? 'Rescheduled from ' + m.date + ' ' + formatTime12(m.start) + ' to ' + saved.date + ' ' + formatTime12(saved.start)
                  : 'Meeting details updated'
              );
              pushNotification({
                title: (timeChanged ? 'Meeting Rescheduled: ' : 'Meeting Updated: ') + saved.title,
                body: formatReadableDate(saved.date) + ' at ' + formatTime12(saved.start),
                category: 'meeting',
                targetView: 'meetings',
                toast: false,
                desktop: timeChanged,
              });
            } else {
              state.meetings.push(saved);
              recordMeetingHistory(saved, 'created', saved.source === 'google_calendar' ? 'Created & synced to Google Calendar' : 'Created manually');
              pushNotification({
                title: 'Meeting Scheduled: ' + saved.title,
                body: formatReadableDate(saved.date) + ' at ' + formatTime12(saved.start) + (saved.location && /https?:\/\//i.test(saved.location) ? ' · Meet link ready' : ''),
                category: 'meeting',
                targetView: 'meetings',
                toast: false,
                desktop: true,
              });
            }

            var shouldSendEmail = Boolean(hasGoogleToken() && ((emailCb && emailCb.checked) || (m.id && (newAttendees.length || timeChanged))));
            if (shouldSendEmail) {
              var emailType = (m.id && timeChanged) ? 'rescheduled' : 'scheduled';
              var includeSelf = !m.id || timeChanged || Boolean(emailCb && emailCb.checked);
              var emailTargets = m.id ? ((timeChanged || (emailCb && emailCb.checked)) ? attendeeList : newAttendees) : attendeeList;
              var notice = await sendMeetingGmailNotice(saved, emailTargets, includeSelf, emailType);
              if (notice.sentTo.length) {
                showToast('Gmail sent to: ' + notice.sentTo.join(', '), 'success');
                recordMeetingHistory(saved, 'invite_sent', (emailType === 'rescheduled' ? 'Reschedule' : 'Meeting') + ' email sent to: ' + notice.sentTo.join(', '));
              }
              if (notice.failed.length) {
                showToast('Email failed: ' + notice.failed[0], 'error');
              }
              if (rawAttendeeEmails && !extractEmails(rawAttendeeEmails).length) {
                showToast('Please enter valid email addresses (with @) in Attendee Email(s).', 'error');
              }
            } else if (!m.id && !hasGoogleToken()) {
              showToast('Meeting saved in MeetFlow only — click Refresh Sync to enable Gmail emails & Meet link.', 'error');
            } else if (m.id && (newAttendees.length || timeChanged) && !hasGoogleToken()) {
              showToast('Meeting updated locally — click Refresh Sync to send Gmail notification emails.', 'error');
            }
            updateChrome(); closeModal(); renderView();
            if (saved.source === 'google_calendar' && !m.id) {
              showToast('Saved to Google Calendar with Meet link!', 'success');
            } else if (m.id || hasGoogleToken()) {
              showToast('Meeting saved!', 'success');
            }
          } catch (err) { handleDbError(err); btn.disabled = false; }
        });
      }
    );
  }

  function openTaskModal(existing, presetStatus) {
    var t = existing || { id: null, title: '', due: Store.todayISO(), priority: 'medium', category: 'General', status: presetStatus || 'todo' };
    openModal(t.id ? 'Edit Task' : 'New Task',
      '<form id="task-form"><div class="modal-body modal-form-body">' +
        '<div class="field-group"><label class="field-label" for="tf-title">Task Title</label><input id="tf-title" class="input-control" type="text" required value="' + esc(t.title) + '"></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="tf-status">Status</label><select id="tf-status" class="input-control"><option value="todo"' + (t.status === 'todo' ? ' selected' : '') + '>To Do</option><option value="in_progress"' + (t.status === 'in_progress' ? ' selected' : '') + '>In Progress</option><option value="completed"' + (t.status === 'completed' ? ' selected' : '') + '>Completed</option></select></div>' +
        '<div class="field-group"><label class="field-label" for="tf-priority">Priority</label><select id="tf-priority" class="input-control"><option value="high"' + (t.priority === 'high' ? ' selected' : '') + '>High</option><option value="medium"' + (t.priority === 'medium' ? ' selected' : '') + '>Medium</option><option value="low"' + (t.priority === 'low' ? ' selected' : '') + '>Low</option></select></div></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="tf-due">Due Date</label><input id="tf-due" class="input-control" type="date" required value="' + esc(t.due) + '"></div><div class="field-group"><label class="field-label" for="tf-cat">Category</label><input id="tf-cat" class="input-control" type="text" value="' + esc(t.category) + '"></div></div>' +
      '</div><div class="modal-footer modal-footer-gap">' +
        '<button type="button" class="btn btn-outline btn-sm" id="tf-cancel">Cancel</button>' +
        '<button type="submit" class="btn btn-primary btn-sm" id="tf-submit">' + (t.id ? 'Save Task' : 'Add Task') + '</button>' +
      '</div></form>',
      function (root) {
        root.querySelector('#tf-cancel').addEventListener('click', closeModal);
        root.querySelector('#task-form').addEventListener('submit', async function (e) {
          e.preventDefault();
          var btn = root.querySelector('#tf-submit'); btn.disabled = true;
          try {
            var st = root.querySelector('#tf-status').value;
            var saved = await Store.upsertTask(state.userId, {
              id: t.id,
              title: root.querySelector('#tf-title').value.trim(),
              due: root.querySelector('#tf-due').value,
              priority: root.querySelector('#tf-priority').value,
              category: root.querySelector('#tf-cat').value.trim() || 'General',
              status: st,
              completed: st === 'completed',
            });
            if (t.id) state.tasks = state.tasks.map(function (x) { return x.id === t.id ? saved : x; });
            else state.tasks.unshift(saved);
            updateChrome(); closeModal(); renderView(); showToast('Task saved!', 'success');
          } catch (err) { handleDbError(err); btn.disabled = false; }
        });
      }
    );
  }

  function openReminderModal(existing) {
    var r = existing || { id: null, title: '', date: Store.todayISO(), time: '12:00', category: 'Meeting', priority: 'medium', active: true };
    openModal(r.id ? 'Edit Reminder' : 'New Reminder',
      '<form id="reminder-form"><div class="modal-body modal-form-body">' +
        '<div class="field-group"><label class="field-label" for="rf-title">Reminder Title</label><input id="rf-title" class="input-control" type="text" required value="' + esc(r.title) + '"></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="rf-date">Date</label><input id="rf-date" class="input-control" type="date" required value="' + esc(r.date) + '"></div><div class="field-group"><label class="field-label" for="rf-time">Time</label><input id="rf-time" class="input-control" type="time" required value="' + esc(r.time) + '"></div></div>' +
        '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="rf-cat">Category</label><select id="rf-cat" class="input-control"><option value="Meeting">Meeting</option><option value="Task">Task</option><option value="Email">Email</option><option value="Schedule">Schedule</option></select></div><div class="field-group"><label class="field-label" for="rf-priority">Priority</label><select id="rf-priority" class="input-control"><option value="high">High</option><option value="medium" selected>Medium</option><option value="low">Low</option></select></div></div>' +
      '</div><div class="modal-footer modal-footer-gap"><button type="button" class="btn btn-outline btn-sm" id="rf-cancel">Cancel</button><button type="submit" class="btn btn-primary btn-sm" id="rf-submit">Save Reminder</button></div></form>',
      function (root) {
        root.querySelector('#rf-cancel').addEventListener('click', closeModal);
        root.querySelector('#reminder-form').addEventListener('submit', async function (e) {
          e.preventDefault();
          try {
            var saved = await Store.upsertReminder(state.userId, { id: r.id, title: root.querySelector('#rf-title').value.trim(), date: root.querySelector('#rf-date').value, time: root.querySelector('#rf-time').value, category: root.querySelector('#rf-cat').value, priority: root.querySelector('#rf-priority').value, active: true });
            state.reminders.unshift(saved); updateChrome(); closeModal(); renderView(); showToast('Reminder saved!', 'success');
          } catch (err) { handleDbError(err); }
        });
      }
    );
  }

  function openComposeEmailModal(replyTo, prefill) {
    var initTo = (prefill && prefill.to) || (replyTo ? replyTo.fromEmail : '');
    var initSubject = (prefill && prefill.subject) || (replyTo ? (replyTo.subject.indexOf('Re:') === 0 ? replyTo.subject : 'Re: ' + replyTo.subject) : '');
    var initBody = (prefill && prefill.body) || '';
    openModal(replyTo ? 'Reply Email' : 'Compose Email',
      '<form id="compose-form"><div class="modal-body modal-form-body">' +
        '<div class="field-group"><label class="field-label" for="ef-to">To</label><input id="ef-to" class="input-control" type="email" required value="' + esc(initTo) + '"></div>' +
        '<div class="field-group"><label class="field-label" for="ef-subject">Subject</label><input id="ef-subject" class="input-control" type="text" required value="' + esc(initSubject) + '"></div>' +
        '<div class="field-group"><label class="field-label" for="ef-body">Message</label><textarea id="ef-body" class="input-control" style="min-height:150px;" required>' + esc(initBody) + '</textarea></div>' +
        '<p class="panel-meta">' + (hasGoogleToken() ? 'Connected: will send via Gmail API and save to Sent.' : 'Gmail not connected yet: will save to Supabase Sent folder.') + '</p>' +
      '</div><div class="modal-footer modal-footer-gap"><button type="button" class="btn btn-outline btn-sm" id="ef-cancel">Cancel</button><button type="submit" class="btn btn-primary btn-sm" id="ef-submit">' + (hasGoogleToken() ? 'Send via Gmail' : 'Save to Sent') + '</button></div></form>',
      function (root) {
        root.querySelector('#ef-cancel').addEventListener('click', closeModal);
        root.querySelector('#compose-form').addEventListener('submit', async function (e) {
          e.preventDefault();
          var btn = root.querySelector('#ef-submit'); btn.disabled = true;
          btn.textContent = hasGoogleToken() ? 'Sending...' : 'Saving...';
          try {
            var to = root.querySelector('#ef-to').value.trim();
            var subject = root.querySelector('#ef-subject').value.trim();
            var body = root.querySelector('#ef-body').value.trim();
            var gmailResult = await Store.sendViaGmail(to, subject, body);
            var sentLive = Boolean(gmailResult && gmailResult.sent);
            var saved = await Store.upsertEmail(state.userId, {
              from: 'To: ' + to, fromEmail: to, subject: subject, preview: body.slice(0, 90), body: body,
              time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
              folder: 'sent', unread: false, starred: false, important: false,
              externalId: sentLive ? (gmailResult.id || null) : null,
              source: sentLive ? 'gmail' : 'manual',
            });
            state.emails.unshift(saved); ui.emailFolder = 'sent'; ui.selectedEmailId = saved.id;
            updateChrome(); closeModal(); renderView();
            if (sentLive) {
              showToast('Email REAL Gmail se send ho gaya!', 'success');
            } else {
              showToast('Gmail connected nahi hai — sirf local Sent folder mein save hua.', 'error');
            }
          } catch (err) {
            handleDbError(err);
            btn.disabled = false;
            btn.textContent = hasGoogleToken() ? 'Send via Gmail' : 'Save to Sent';
          }
        });
      }
    );
  }

  // ------------------------------------------------------------------------
  // VIEW 1: Overview
  // ------------------------------------------------------------------------
  function renderOverview() {
    var today = Store.todayISO();
    var todayMeetings = state.meetings.filter(function (m) { return m.date === today; }).sort(function (a, b) { return toMinutes(a.start) - toMinutes(b.start); });
    var todoCount = state.tasks.filter(function (t) { return t.status === 'todo'; }).length;
    var inProgTasks = state.tasks.filter(function (t) { return t.status === 'in_progress'; });
    var unreadEmails = state.emails.filter(function (e) { return e.folder === 'inbox' && e.unread; });
    var activeRem = state.reminders.filter(function (r) { return r.active; });
    var firstName = state.profile.name.split(' ')[0] || state.profile.name;

    var googleBannerDismissed = false;
    try { googleBannerDismissed = localStorage.getItem('meetflow_hide_google_banner_v1') === '1'; } catch (e) {}
    var gState = getGoogleState();

    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">' + esc(getGreeting()) + ', ' + esc(firstName) + '</h2><p class="view-subtitle">Your schedule, Kanban tasks, inbox and AI assistant in one place.</p></div>' +
        '<div class="view-actions"><button type="button" class="btn btn-outline btn-sm" id="ov-add-task">+ Add Task</button><button type="button" class="btn btn-primary btn-sm" id="ov-add-mtg">+ Schedule Meeting</button></div></div>' +

      (gState === 'live'
        ? '<div class="sync-banner connected"><span><strong>Google Connected:</strong> Calendar &amp; Gmail auto-sync active.</span><div class="view-actions"><button type="button" class="btn btn-outline btn-sm" id="ov-sync-cal">Sync Calendar</button><button type="button" class="btn btn-outline btn-sm" id="ov-sync-gmail">Sync Gmail</button></div></div>'
        : gState === 'linked'
          ? '<div class="sync-banner connected"><span><strong>Google Connected:</strong> ' + esc(formatSyncMeta(state.profile.lastCalendarSync || state.profile.lastGmailSync)) + '. Refresh token to pull latest updates.</span><div class="view-actions"><button type="button" class="btn btn-outline btn-sm" id="ov-connect-google">Refresh Sync</button></div></div>'
          : (!googleBannerDismissed
              ? '<div class="sync-banner"><span>Optional: Connect <strong>Google Calendar &amp; Gmail</strong> anytime in Settings to sync external events and emails.</span><div class="view-actions"><button type="button" class="btn btn-outline btn-sm" id="ov-dismiss-google">Dismiss</button><button type="button" class="btn btn-primary btn-sm" id="ov-connect-google">Connect Google</button></div></div>'
              : '')) +

      '<div class="stats-grid">' +
        '<div class="stat-card"><div><div class="stat-label">Meetings Today</div><div class="stat-value">' + todayMeetings.length + '</div></div><span class="stat-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg></span></div>' +
        '<div class="stat-card"><div><div class="stat-label">In Progress Tasks</div><div class="stat-value">' + inProgTasks.length + '</div></div><span class="stat-icon" style="background:#FFFBEB;color:#D97706;"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg></span></div>' +
        '<div class="stat-card"><div><div class="stat-label">To Do Remaining</div><div class="stat-value">' + todoCount + '</div></div><span class="stat-icon emerald"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg></span></div>' +
        '<div class="stat-card"><div><div class="stat-label">Unread Emails</div><div class="stat-value">' + unreadEmails.length + '</div></div><span class="stat-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg></span></div>' +
      '</div>' +

      '<div class="overview-grid">' +
        '<div class="overview-col">' +
          '<section class="panel"><div class="panel-header"><h3 class="panel-title">Today\'s Schedule</h3><button type="button" class="text-link" data-jump="calendar">Open Calendar</button></div>' +
            (todayMeetings.length ? '<div class="item-list">' + todayMeetings.map(function (m) {
              return '<div class="item-card item-accent-' + esc(m.color) + '"><div class="item-main"><div class="item-title-row"><span class="item-title">' + esc(m.title) + '</span>' + (m.source === 'google_calendar' ? '<span class="chip chip-emerald">Google</span>' : '') + '</div><div class="item-meta">' + formatTime12(m.start) + ' – ' + formatTime12(m.end) + ' · ' + esc(m.location) + '</div></div><button type="button" class="btn btn-outline btn-sm" data-edit-mtg="' + esc(m.id) + '">Edit</button></div>';
            }).join('') + '</div>' : '<div class="empty-state">No meetings scheduled for today.</div>') +
          '</section>' +
          '<section class="panel"><div class="panel-header"><h3 class="panel-title">In Progress Tasks</h3><button type="button" class="text-link" data-jump="tasks">Open Kanban Board</button></div>' +
            (inProgTasks.length ? '<div class="item-list">' + inProgTasks.map(function (t) {
              return '<div class="item-card"><div class="item-main"><span class="item-title" style="font-size:13.5px;">' + esc(t.title) + '</span><span class="item-meta">Due ' + formatReadableDate(t.due) + ' · ' + esc(t.category) + '</span></div><button type="button" class="mini-move-btn" data-complete-task="' + esc(t.id) + '">Mark Done</button></div>';
            }).join('') + '</div>' : '<div class="empty-state">No tasks in progress. Move a task to In Progress on the board!</div>') +
          '</section>' +
        '</div>' +
        '<div class="overview-col">' +
          '<section class="quick-ai-box"><div class="panel-header" style="margin-bottom:0;"><h3 class="panel-title" style="color:var(--color-primary);">Quick AI Assistant</h3><span class="chip ' + (ui.aiStatus === 'ready' ? 'chip-emerald' : 'chip-amber') + '">' + (ui.aiStatus === 'ready' ? 'Gemini Live' : 'Smart Mode') + '</span></div><p class="panel-meta">Try <em>"Move task Reply to Maya to in progress"</em> or ask about today.</p><form class="quick-ai-form" id="ov-ai-form"><input type="text" id="ov-ai-input" placeholder="Ask MeetFlow AI..." required><button type="submit" class="btn btn-primary btn-sm">Ask</button></form></section>' +
          '<section class="panel"><div class="panel-header"><h3 class="panel-title">Recent Emails</h3><button type="button" class="text-link" data-jump="inbox">Open Inbox</button></div><div class="item-list">' +
            state.emails.filter(function (e) { return e.folder === 'inbox'; }).slice(0, 3).map(function (e) {
              return '<button type="button" class="item-card" style="width:100%;text-align:left;cursor:pointer;" data-open-email="' + esc(e.id) + '"><div class="item-main"><div class="item-title-row"><span class="item-title" style="font-size:13.5px;">' + esc(e.from) + '</span>' + (e.unread ? '<span class="chip chip-teal">New</span>' : '') + '</div><span class="item-meta">' + esc(e.subject) + '</span></div><span class="item-meta">' + esc(e.time) + '</span></button>';
            }).join('') +
          '</div></section>' +
          '<section class="panel"><div class="panel-header"><h3 class="panel-title">Active Reminders</h3><span class="chip chip-slate">' + activeRem.length + '</span></div><div class="item-list">' +
            activeRem.slice(0, 2).map(function (r) { return '<div class="item-card"><div class="item-main"><span class="item-title" style="font-size:13.5px;">' + esc(r.title) + '</span><span class="item-meta">' + formatReadableDate(r.date) + ' at ' + formatTime12(r.time) + '</span></div></div>'; }).join('') +
          '</div></section>' +
        '</div>' +
      '</div>';

    var cg = appContent.querySelector('#ov-connect-google'); if (cg) cg.addEventListener('click', triggerGoogleConnect);
    var dg = appContent.querySelector('#ov-dismiss-google');
    if (dg) {
      dg.addEventListener('click', function () {
        try { localStorage.setItem('meetflow_hide_google_banner_v1', '1'); } catch (e) {}
        renderOverview();
      });
    }
    var sc = appContent.querySelector('#ov-sync-cal'); if (sc) sc.addEventListener('click', function () { runCalendarSync(sc); });
    var sg = appContent.querySelector('#ov-sync-gmail'); if (sg) sg.addEventListener('click', function () { runGmailSync(sg); });
    appContent.querySelector('#ov-add-task').addEventListener('click', function () { openTaskModal(); });
    appContent.querySelector('#ov-add-mtg').addEventListener('click', function () { openMeetingModal(); });
    appContent.querySelectorAll('[data-jump]').forEach(function (btn) { btn.addEventListener('click', function () { switchView(btn.getAttribute('data-jump')); }); });
    appContent.querySelectorAll('[data-edit-mtg]').forEach(function (btn) { btn.addEventListener('click', function () { var f = state.meetings.find(function (x) { return x.id === btn.getAttribute('data-edit-mtg'); }); if (f) openMeetingModal(f); }); });
    appContent.querySelectorAll('[data-complete-task]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var id = btn.getAttribute('data-complete-task');
        var t = state.tasks.find(function (x) { return x.id === id; }); if (!t) return;
        try {
          var saved = await Store.upsertTask(state.userId, Object.assign({}, t, { status: 'completed', completed: true }));
          state.tasks = state.tasks.map(function (x) { return x.id === id ? saved : x; });
          updateChrome(); renderOverview(); showToast('Task completed!', 'success');
        } catch (err) { handleDbError(err); }
      });
    });
    appContent.querySelectorAll('[data-open-email]').forEach(function (btn) {
      btn.addEventListener('click', function () { ui.emailFolder = 'inbox'; ui.selectedEmailId = btn.getAttribute('data-open-email'); switchView('inbox'); });
    });
    appContent.querySelector('#ov-ai-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      await pushAssistantExchange(appContent.querySelector('#ov-ai-input').value);
      switchView('assistant');
    });
  }

  // ------------------------------------------------------------------------
  // VIEW 2: Smart Calendar (with Google Calendar Sync!)
  // ------------------------------------------------------------------------
  function renderCalendar() {
    var today = Store.todayISO();
    var monthDate = new Date(ui.calendarYear, ui.calendarMonth, 1);
    var monthLabel = monthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

    var calGState = getGoogleState();
    var html =
      '<div class="view-header"><div><h2 class="view-title">Smart Calendar</h2><p class="view-subtitle">Sync with Google Calendar, click any day to add events, or click an event to edit.</p></div>' +
        '<div class="view-actions">' +
          (calGState === 'live'
            ? '<button type="button" class="btn btn-outline btn-sm" id="cal-sync-btn">Sync Calendar</button>'
            : calGState === 'linked'
              ? '<button type="button" class="btn btn-outline btn-sm" id="cal-connect-btn">Refresh Sync</button>'
              : '<button type="button" class="btn btn-outline btn-sm" id="cal-connect-btn">Connect Google Calendar</button>') +
          '<button type="button" class="btn btn-primary btn-sm" id="cal-new-btn">+ Add Event</button>' +
        '</div></div>' +
      (calGState === 'live'
        ? '<div class="sync-banner connected"><span><strong>Google Calendar Connected.</strong> Auto-sync is active and new events push directly to Google Calendar.</span>' + (state.profile.lastCalendarSync ? '<span class="panel-meta">' + esc(formatSyncMeta(state.profile.lastCalendarSync)) + '</span>' : '') + '</div>'
        : calGState === 'linked'
          ? '<div class="sync-banner connected"><span><strong>Google Calendar Connected.</strong> ' + esc(formatSyncMeta(state.profile.lastCalendarSync)) + '. Click <strong>Refresh Sync</strong> to pull latest events.</span></div>'
          : '<div class="sync-banner"><span>Google Calendar is not connected yet. Connect your Google account to sync events automatically.</span><button type="button" class="text-link" id="cal-setup-btn">Setup guide</button></div>') +
      '<div class="panel"><div class="calendar-toolbar"><div class="calendar-nav-group">' +
        '<button type="button" class="btn btn-outline btn-sm" id="cal-prev">&larr;</button>' +
        '<span class="calendar-month-label" style="text-align:center;">' + esc(monthLabel) + '</span>' +
        '<button type="button" class="btn btn-outline btn-sm" id="cal-next">&rarr;</button>' +
        '<button type="button" class="btn btn-outline btn-sm" id="cal-today">Today</button></div>' +
        '<div class="pill-group"><button type="button" class="filter-pill' + (ui.calendarMode === 'month' ? ' active' : '') + '" data-cal-mode="month">Month</button><button type="button" class="filter-pill' + (ui.calendarMode === 'week' ? ' active' : '') + '" data-cal-mode="week">Week</button></div></div>';

    if (ui.calendarMode === 'month') {
      var firstDay = monthDate.getDay(), daysInMonth = new Date(ui.calendarYear, ui.calendarMonth + 1, 0).getDate(), prevDays = new Date(ui.calendarYear, ui.calendarMonth, 0).getDate();
      html += '<div class="calendar-month-grid">';
      ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach(function (w) { html += '<div class="cal-weekday">' + w + '</div>'; });
      var totalCells = Math.ceil((firstDay + daysInMonth) / 7) * 7;
      for (var i = 0; i < totalCells; i++) {
        var dayNum, cellDate, outside = false;
        if (i < firstDay) { dayNum = prevDays - firstDay + 1 + i; cellDate = new Date(ui.calendarYear, ui.calendarMonth - 1, dayNum); outside = true; }
        else if (i >= firstDay + daysInMonth) { dayNum = i - (firstDay + daysInMonth) + 1; cellDate = new Date(ui.calendarYear, ui.calendarMonth + 1, dayNum); outside = true; }
        else { dayNum = i - firstDay + 1; cellDate = new Date(ui.calendarYear, ui.calendarMonth, dayNum); }
        var iso = Store.formatDateISO(cellDate);
        var evs = state.meetings.filter(function (m) { return m.date === iso; }).sort(function (a, b) { return toMinutes(a.start) - toMinutes(b.start); });
        html += '<div class="cal-cell' + (outside ? ' is-outside' : '') + (iso === today ? ' is-today' : '') + '" data-cal-date="' + iso + '"><span class="cal-day-num">' + dayNum + '</span>' +
          evs.slice(0, 2).map(function (ev) { return '<div class="cal-event-pill ' + esc(ev.color) + '" data-cal-event="' + esc(ev.id) + '">' + esc(formatTime12(ev.start)) + ' ' + esc(ev.title) + '</div>'; }).join('') +
          (evs.length > 2 ? '<span class="cal-more">+' + (evs.length - 2) + ' more</span>' : '') + '</div>';
      }
      html += '</div>';
    } else {
      var p = ui.calendarFocusDate.split('-');
      var focus = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
      var sw = new Date(focus); sw.setDate(focus.getDate() - focus.getDay());
      html += '<div class="week-grid">';
      for (var d = 0; d < 7; d++) {
        var wd = new Date(sw); wd.setDate(sw.getDate() + d);
        var wIso = Store.formatDateISO(wd);
        var wEvs = state.meetings.filter(function (m) { return m.date === wIso; }).sort(function (a, b) { return toMinutes(a.start) - toMinutes(b.start); });
        html += '<div class="week-col' + (wIso === today ? ' is-today' : '') + '" data-cal-date="' + wIso + '"><div class="week-col-header"><span>' + wd.toLocaleDateString('en-US', { weekday: 'short' }) + '</span><strong>' + wd.getDate() + '</strong></div>' +
          wEvs.map(function (ev) { return '<div class="cal-event-pill ' + esc(ev.color) + '" style="white-space:normal;padding:6px 8px;cursor:pointer;" data-cal-event="' + esc(ev.id) + '"><strong>' + esc(ev.title) + '</strong><br>' + formatTime12(ev.start) + ' – ' + formatTime12(ev.end) + '</div>'; }).join('') + '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    appContent.innerHTML = html;

    var syncBtn = appContent.querySelector('#cal-sync-btn'); if (syncBtn) syncBtn.addEventListener('click', function () { runCalendarSync(syncBtn); });
    var connBtn = appContent.querySelector('#cal-connect-btn'); if (connBtn) connBtn.addEventListener('click', triggerGoogleConnect);
    var setupBtn = appContent.querySelector('#cal-setup-btn'); if (setupBtn) setupBtn.addEventListener('click', function () { showGoogleSetupModal(''); });
    appContent.querySelector('#cal-new-btn').addEventListener('click', function () { openMeetingModal(null, ui.calendarFocusDate); });
    appContent.querySelector('#cal-prev').addEventListener('click', function () {
      if (ui.calendarMode === 'month') { ui.calendarMonth -= 1; if (ui.calendarMonth < 0) { ui.calendarMonth = 11; ui.calendarYear -= 1; } }
      else { var p = ui.calendarFocusDate.split('-'); var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 7); ui.calendarFocusDate = Store.formatDateISO(dt); ui.calendarYear = dt.getFullYear(); ui.calendarMonth = dt.getMonth(); }
      renderCalendar();
    });
    appContent.querySelector('#cal-next').addEventListener('click', function () {
      if (ui.calendarMode === 'month') { ui.calendarMonth += 1; if (ui.calendarMonth > 11) { ui.calendarMonth = 0; ui.calendarYear += 1; } }
      else { var p = ui.calendarFocusDate.split('-'); var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + 7); ui.calendarFocusDate = Store.formatDateISO(dt); ui.calendarYear = dt.getFullYear(); ui.calendarMonth = dt.getMonth(); }
      renderCalendar();
    });
    appContent.querySelector('#cal-today').addEventListener('click', function () { var n = new Date(); ui.calendarYear = n.getFullYear(); ui.calendarMonth = n.getMonth(); ui.calendarFocusDate = Store.todayISO(); renderCalendar(); });
    appContent.querySelectorAll('[data-cal-mode]').forEach(function (btn) { btn.addEventListener('click', function () { ui.calendarMode = btn.getAttribute('data-cal-mode'); renderCalendar(); }); });
    appContent.querySelectorAll('[data-cal-event]').forEach(function (el) { el.addEventListener('click', function (e) { e.stopPropagation(); var f = state.meetings.find(function (m) { return m.id === el.getAttribute('data-cal-event'); }); if (f) openMeetingModal(f); }); });
    appContent.querySelectorAll('[data-cal-date]').forEach(function (c) { c.addEventListener('click', function () { openMeetingModal(null, c.getAttribute('data-cal-date')); }); });
  }

  // ------------------------------------------------------------------------
  // VIEW 3: Meetings
  // ------------------------------------------------------------------------
  function renderMeetings() {
    var list = state.meetings.filter(function (m) {
      if (ui.meetingFilter === 'upcoming' && m.status === 'completed') return false;
      if (ui.meetingFilter === 'completed' && m.status !== 'completed') return false;
      return matchesSearch(m.title + ' ' + m.participants + ' ' + m.location);
    }).sort(function (a, b) { return (a.date + a.start).localeCompare(b.date + b.start); });

    var mtgGState = getGoogleState();
    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">Meetings</h2><p class="view-subtitle">Create, edit, reschedule and sync with Google Calendar.</p></div><div class="view-actions">' +
        (mtgGState === 'live'
          ? '<button type="button" class="btn btn-outline btn-sm" id="mtg-sync-btn">Sync Calendar</button>'
          : mtgGState === 'linked'
            ? '<button type="button" class="btn btn-outline btn-sm" id="mtg-conn-btn">Refresh Sync</button>'
            : '<button type="button" class="btn btn-outline btn-sm" id="mtg-conn-btn">Connect Google</button>') +
        '<button type="button" class="btn btn-primary btn-sm" id="mtg-new-btn">+ New Meeting</button></div></div>' +
      '<div class="filter-bar"><div class="pill-group">' + ['upcoming', 'completed', 'all'].map(function (f) { return '<button type="button" class="filter-pill' + (ui.meetingFilter === f ? ' active' : '') + '" data-mtg-filter="' + f + '">' + (f.charAt(0).toUpperCase() + f.slice(1)) + '</button>'; }).join('') + '</div><span class="panel-meta">' + list.length + ' meeting(s)</span></div>' +
      '<div class="panel">' + (list.length ? '<div class="item-list">' + list.map(function (m) {
        return '<div class="item-card item-accent-' + esc(m.color) + '"><div class="item-main"><div class="item-title-row"><span class="item-title' + (m.status === 'completed' ? ' done' : '') + '">' + esc(m.title) + '</span>' + (m.source === 'google_calendar' ? '<span class="chip chip-emerald">Google Calendar</span>' : '<span class="chip chip-amber">Not synced</span>') + '<span class="chip ' + (m.status === 'completed' ? 'chip-slate' : 'chip-teal') + '">' + (m.status === 'completed' ? 'Done' : 'Upcoming') + '</span></div><div class="item-meta">' + formatReadableDate(m.date) + ' · ' + formatTime12(m.start) + ' – ' + formatTime12(m.end) + ' · ' + esc(m.location) + '</div><div class="item-meta">Participants: ' + esc(m.participants) + '</div></div><div class="item-actions"><button type="button" class="btn btn-outline btn-sm" data-mtg-invite="' + esc(m.id) + '">Send Link</button><button type="button" class="btn btn-outline btn-sm" data-mtg-toggle="' + esc(m.id) + '">' + (m.status === 'completed' ? 'Reopen' : 'Done') + '</button><button type="button" class="btn btn-outline btn-sm" data-mtg-edit="' + esc(m.id) + '">Edit</button><button type="button" class="icon-btn danger" data-mtg-del="' + esc(m.id) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path></svg></button></div></div>';
      }).join('') + '</div>' : '<div class="empty-state">No meetings match your filter.</div>') + '</div>';

    var ms = appContent.querySelector('#mtg-sync-btn'); if (ms) ms.addEventListener('click', function () { runCalendarSync(ms); });
    var mc = appContent.querySelector('#mtg-conn-btn'); if (mc) mc.addEventListener('click', triggerGoogleConnect);
    appContent.querySelector('#mtg-new-btn').addEventListener('click', function () { openMeetingModal(); });
    appContent.querySelectorAll('[data-mtg-filter]').forEach(function (b) { b.addEventListener('click', function () { ui.meetingFilter = b.getAttribute('data-mtg-filter'); renderMeetings(); }); });
    appContent.querySelectorAll('[data-mtg-invite]').forEach(function (b) { b.addEventListener('click', function () { var m = state.meetings.find(function (x) { return x.id === b.getAttribute('data-mtg-invite'); }); if (m) openMeetingInviteModal(m); }); });
    appContent.querySelectorAll('[data-mtg-toggle]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.getAttribute('data-mtg-toggle'); var m = state.meetings.find(function (x) { return x.id === id; }); if (!m) return;
        var nextStatus = m.status === 'completed' ? 'upcoming' : 'completed';
        try {
          var saved = await Store.upsertMeeting(state.userId, Object.assign({}, m, { status: nextStatus }));
          state.meetings = state.meetings.map(function (x) { return x.id === id ? saved : x; });
          recordMeetingHistory(saved, nextStatus === 'completed' ? 'completed' : 'reopened', nextStatus === 'completed' ? 'Meeting marked as completed' : 'Meeting reopened');
          updateChrome(); renderMeetings();
        } catch (err) { handleDbError(err); }
      });
    });
    appContent.querySelectorAll('[data-mtg-edit]').forEach(function (b) { b.addEventListener('click', function () { var m = state.meetings.find(function (x) { return x.id === b.getAttribute('data-mtg-edit'); }); if (m) openMeetingModal(m); }); });
    appContent.querySelectorAll('[data-mtg-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.getAttribute('data-mtg-del');
        var m = state.meetings.find(function (x) { return x.id === id; });
        try {
          var cancelEmails = m ? extractEmails(m.participants || '') : [];
          if (m && m.googleEventId && hasGoogleToken()) {
            await Store.deleteGoogleCalendarEvent(m.googleEventId, cancelEmails.length > 0);
          }
          await Store.deleteMeeting(state.userId, id);
          state.meetings = state.meetings.filter(function (x) { return x.id !== id; });
          if (m) {
            await recordMeetingHistory(m, 'deleted', 'Meeting deleted & cancelled');
            if (hasGoogleToken()) {
              var cNotice = await sendMeetingGmailNotice(m, cancelEmails, true, 'cancelled');
              if (cNotice.sentTo.length) showToast('Cancellation email sent to: ' + cNotice.sentTo.join(', '), 'success');
            }
            pushNotification({
              title: 'Meeting Cancelled: ' + m.title,
              body: formatReadableDate(m.date) + ' at ' + formatTime12(m.start),
              category: 'meeting',
              targetView: 'meetings',
              toast: false,
              desktop: true,
            });
          }
          updateChrome(); renderMeetings(); showToast('Meeting deleted.', 'success');
        } catch (err) { handleDbError(err); }
      });
    });
  }

  // ------------------------------------------------------------------------
  // VIEW 3B: Meeting History (Permanent Log in Supabase)
  // ------------------------------------------------------------------------
  function renderMeetingHistory() {
    var actionMeta = {
      created: { label: 'Created', chip: 'chip-teal' },
      updated: { label: 'Updated', chip: 'chip-slate' },
      rescheduled: { label: 'Rescheduled', chip: 'chip-amber' },
      completed: { label: 'Completed', chip: 'chip-emerald' },
      reopened: { label: 'Reopened', chip: 'chip-teal' },
      deleted: { label: 'Deleted', chip: 'chip-red' },
      invite_sent: { label: 'Invite Sent', chip: 'chip-teal' },
      synced_google: { label: 'Google Sync', chip: 'chip-emerald' },
    };

    var monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];

    function getHistoryYearMonth(h) {
      var ref = h.date || h.createdAt || '';
      if (/^\d{4}-\d{2}/.test(ref)) {
        return { year: ref.slice(0, 4), month: ref.slice(5, 7) };
      }
      var d = ref ? new Date(ref) : new Date();
      var m = d.getMonth() + 1;
      return { year: String(d.getFullYear()), month: m < 10 ? '0' + m : String(m) };
    }

    var yearsSet = {};
    state.meetingHistory.forEach(function (h) {
      yearsSet[getHistoryYearMonth(h).year] = true;
    });
    var availableYears = Object.keys(yearsSet).sort(function (a, b) { return Number(b) - Number(a); });

    var list = state.meetingHistory.filter(function (h) {
      if (ui.historyFilter !== 'all' && h.action !== ui.historyFilter) return false;
      var ym = getHistoryYearMonth(h);
      if (ui.historyYear !== 'all' && ym.year !== ui.historyYear) return false;
      if (ui.historyMonth !== 'all' && ym.month !== ui.historyMonth) return false;
      return matchesSearch(h.meetingTitle + ' ' + h.summary + ' ' + h.location + ' ' + h.action);
    });

    // Group filtered records by Year + Month (newest first)
    var groupsMap = {};
    list.forEach(function (h) {
      var ym = getHistoryYearMonth(h);
      var key = ym.year + '-' + ym.month;
      if (!groupsMap[key]) {
        groupsMap[key] = {
          key: key,
          year: ym.year,
          monthIndex: Number(ym.month) - 1,
          label: (monthNames[Number(ym.month) - 1] || 'Unknown') + ' ' + ym.year,
          items: [],
        };
      }
      groupsMap[key].items.push(h);
    });
    var groups = Object.keys(groupsMap)
      .sort(function (a, b) { return b.localeCompare(a); })
      .map(function (k) { return groupsMap[k]; });

    appContent.innerHTML =
      '<div class="view-header">' +
        '<div><h2 class="view-title">Meeting History</h2><p class="view-subtitle">Organized by year and month — created, rescheduled, completed, invited &amp; deleted meetings.</p></div>' +
        '<div class="view-actions">' +
          '<button type="button" class="btn btn-danger btn-sm" id="hist-clear-btn">Clear History</button>' +
        '</div>' +
      '</div>' +
      '<div class="history-ym-bar">' +
        '<div class="history-ym-selects">' +
          '<select id="hist-year-select" class="input-control history-select" aria-label="Filter by year">' +
            '<option value="all"' + (ui.historyYear === 'all' ? ' selected' : '') + '>All Years</option>' +
            availableYears.map(function (y) {
              return '<option value="' + esc(y) + '"' + (ui.historyYear === y ? ' selected' : '') + '>' + esc(y) + '</option>';
            }).join('') +
          '</select>' +
          '<select id="hist-month-select" class="input-control history-select" aria-label="Filter by month">' +
            '<option value="all"' + (ui.historyMonth === 'all' ? ' selected' : '') + '>All Months</option>' +
            monthNames.map(function (mn, idx) {
              var val = idx + 1 < 10 ? '0' + (idx + 1) : String(idx + 1);
              return '<option value="' + val + '"' + (ui.historyMonth === val ? ' selected' : '') + '>' + mn + '</option>';
            }).join('') +
          '</select>' +
          ((ui.historyYear !== 'all' || ui.historyMonth !== 'all' || ui.historyFilter !== 'all')
            ? '<button type="button" class="btn btn-outline btn-sm" id="hist-reset-filters">Reset Filters</button>'
            : '') +
        '</div>' +
        '<span class="panel-meta">' + list.length + ' record(s) across ' + groups.length + ' month(s)</span>' +
      '</div>' +
      '<div class="filter-bar">' +
        '<div class="pill-group">' +
          [
            { k: 'all', l: 'All' },
            { k: 'created', l: 'Created' },
            { k: 'rescheduled', l: 'Rescheduled' },
            { k: 'completed', l: 'Completed' },
            { k: 'invite_sent', l: 'Invite Sent' },
            { k: 'synced_google', l: 'Google Sync' },
            { k: 'deleted', l: 'Deleted' },
          ].map(function (f) {
            return '<button type="button" class="filter-pill' + (ui.historyFilter === f.k ? ' active' : '') + '" data-hist-filter="' + f.k + '">' + f.l + '</button>';
          }).join('') +
        '</div>' +
      '</div>' +
      (groups.length
        ? '<div class="history-groups">' + groups.map(function (g) {
            return '<section class="panel history-group-panel">' +
              '<div class="history-group-header">' +
                '<h3 class="history-group-title">' + esc(g.label) + '</h3>' +
                '<span class="chip chip-teal">' + g.items.length + ' ' + (g.items.length === 1 ? 'record' : 'records') + '</span>' +
              '</div>' +
              '<div class="item-list">' + g.items.map(function (h) {
                var meta = actionMeta[h.action] || { label: h.action, chip: 'chip-slate' };
                var isLink = h.location && /^https?:\/\//i.test(h.location);
                var whenStr = h.date ? formatReadableDate(h.date) + (h.start ? ' · ' + formatTime12(h.start) + (h.end ? ' – ' + formatTime12(h.end) : '') : '') : '';
                return '<div class="item-card">' +
                  '<div class="item-main">' +
                    '<div class="item-title-row">' +
                      '<span class="item-title">' + esc(h.meetingTitle) + '</span>' +
                      '<span class="chip ' + meta.chip + '">' + esc(meta.label) + '</span>' +
                      (h.source === 'google_calendar' ? '<span class="chip chip-slate">Google</span>' : '') +
                    '</div>' +
                    (h.summary ? '<div class="item-meta">' + esc(h.summary) + '</div>' : '') +
                    (whenStr || h.location
                      ? '<div class="item-meta">' + esc(whenStr) + (whenStr && h.location ? ' · ' : '') + (isLink ? '<a href="' + esc(h.location) + '" target="_blank" rel="noopener noreferrer" class="text-link">Join Link</a>' : esc(h.location)) + '</div>'
                      : '') +
                  '</div>' +
                  '<div class="item-meta" style="white-space:nowrap;">' + esc(relativeTime(h.createdAt)) + '</div>' +
                '</div>';
              }).join('') + '</div>' +
            '</section>';
          }).join('') + '</div>'
        : '<div class="panel"><div class="empty-state">No meeting history records match the selected year/month filter.</div></div>');

    appContent.querySelector('#hist-year-select').addEventListener('change', function (e) {
      ui.historyYear = e.target.value;
      renderMeetingHistory();
    });
    appContent.querySelector('#hist-month-select').addEventListener('change', function (e) {
      ui.historyMonth = e.target.value;
      renderMeetingHistory();
    });
    var resetBtn = appContent.querySelector('#hist-reset-filters');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        ui.historyYear = 'all';
        ui.historyMonth = 'all';
        ui.historyFilter = 'all';
        renderMeetingHistory();
      });
    }

    appContent.querySelectorAll('[data-hist-filter]').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.historyFilter = b.getAttribute('data-hist-filter');
        renderMeetingHistory();
      });
    });

    appContent.querySelector('#hist-clear-btn').addEventListener('click', function () {
      openModal(
        'Clear Meeting History?',
        '<div class="modal-body"><p>This clears your activity log only. Your active meetings in Calendar will <strong>not</strong> be deleted.</p></div>' +
        '<div class="modal-footer modal-footer-gap"><button type="button" class="btn btn-outline btn-sm" id="hc-cancel">Cancel</button><button type="button" class="btn btn-danger btn-sm" id="hc-confirm">Clear Log</button></div>',
        function (root) {
          root.querySelector('#hc-cancel').addEventListener('click', closeModal);
          root.querySelector('#hc-confirm').addEventListener('click', async function () {
            try {
              await Store.clearMeetingHistory(state.userId);
              state.meetingHistory = [];
              updateChrome(); closeModal(); renderMeetingHistory();
              showToast('Meeting History cleared.', 'success');
            } catch (err) { handleDbError(err); }
          });
        }
      );
    });
  }

  // ------------------------------------------------------------------------
  // VIEW 4: Smart AI Email Hub (Full Body, 2-Way Gmail Sync, Gemini Actions)
  // ------------------------------------------------------------------------
  function isMeetingEmail(e) {
    var blob = ((e.subject || '') + ' ' + (e.preview || '') + ' ' + (e.body || '')).toLowerCase();
    return /\b(meeting|invite|invitation|confirmed|calendar|meet\.google\.com|zoom|agenda|schedule|call|sync|standup)\b/.test(blob);
  }

  function avatarToneClass(name) {
    var tones = ['av-teal', 'av-emerald', 'av-indigo', 'av-amber', 'av-slate'];
    var s = String(name || 'M');
    var sum = 0;
    for (var i = 0; i < s.length; i++) sum += s.charCodeAt(i);
    return tones[sum % tones.length];
  }

  function renderInbox() {
    var inboxEmails = state.emails.filter(function (e) { return e.folder === 'inbox'; });
    var sentEmails = state.emails.filter(function (e) { return e.folder === 'sent'; });
    var meetingEmails = state.emails.filter(isMeetingEmail);
    var starredEmails = state.emails.filter(function (e) { return !!e.starred; });
    var importantEmails = state.emails.filter(function (e) { return !!e.important; });
    var unreadCount = inboxEmails.filter(function (e) { return e.unread; }).length;

    // Avoid blank screen: if Inbox has 0 rows and Sent has rows, jump smoothly to Sent
    if (!ui.emailFolderTouched && ui.emailFolder === 'inbox' && !inboxEmails.length && sentEmails.length) {
      ui.emailFolder = 'sent';
    }

    var folderEmails = state.emails.filter(function (e) {
      var ok = false;
      if (ui.emailFolder === 'inbox') ok = e.folder === 'inbox';
      else if (ui.emailFolder === 'meetings') ok = isMeetingEmail(e);
      else if (ui.emailFolder === 'starred') ok = !!e.starred;
      else if (ui.emailFolder === 'important') ok = !!e.important;
      else ok = e.folder === 'sent';
      return ok && matchesSearch(e.from + ' ' + e.fromEmail + ' ' + e.subject + ' ' + e.body);
    });

    var selected = folderEmails.find(function (e) { return e.id === ui.selectedEmailId; }) || folderEmails[0] || null;
    if (selected) ui.selectedEmailId = selected.id;
    var cachedSummary = selected && ui.emailSummaries ? ui.emailSummaries[selected.id] : '';
    var emlGState = getGoogleState();

    var folders = [
      { key: 'inbox', label: 'Inbox', count: inboxEmails.length, highlight: unreadCount > 0 },
      { key: 'meetings', label: 'Meeting Mail', count: meetingEmails.length },
      { key: 'starred', label: 'Starred', count: starredEmails.length },
      { key: 'important', label: 'Important', count: importantEmails.length },
      { key: 'sent', label: 'Sent', count: sentEmails.length },
    ];

    appContent.innerHTML =
      '<div class="mail-app-shell">' +
        /* Sleek Unified Top Mail Bar */
        '<div class="mail-header-bar">' +
          '<div class="mail-header-left">' +
            '<h2 class="mail-title">Email Hub</h2>' +
            '<span class="mail-sync-chip ' + (emlGState === 'live' ? 'is-live' : emlGState === 'linked' ? 'is-linked' : '') + '">' +
              '<span class="mail-sync-dot"></span>' +
              (emlGState === 'live'
                ? 'Gmail Live' + (state.profile.lastGmailSync ? ' · ' + esc(relativeTime(state.profile.lastGmailSync)) : '')
                : emlGState === 'linked'
                  ? 'Synced · ' + esc(relativeTime(state.profile.lastGmailSync))
                  : 'Not connected') +
            '</span>' +
          '</div>' +
          '<div class="mail-header-right">' +
            (emlGState === 'live'
              ? '<button type="button" class="btn btn-outline btn-sm" id="eml-sync-btn">Sync Gmail</button>'
              : emlGState === 'linked'
                ? '<button type="button" class="btn btn-outline btn-sm" id="eml-conn-btn">Refresh Sync</button>'
                : '<button type="button" class="btn btn-outline btn-sm" id="eml-conn-btn">Connect Gmail</button>') +
            '<button type="button" class="btn btn-primary btn-sm" id="eml-compose-btn">' +
              '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>' +
              'Compose' +
            '</button>' +
          '</div>' +
        '</div>' +

        /* Horizontal Folder Tabs (replaces cramped nested sidebar!) */
        '<div class="mail-tabs-bar" role="tablist" aria-label="Email folders">' +
          folders.map(function (f) {
            return '<button type="button" role="tab" aria-selected="' + (ui.emailFolder === f.key ? 'true' : 'false') + '" class="mail-tab' + (ui.emailFolder === f.key ? ' active' : '') + '" data-eml-folder="' + f.key + '">' +
              '<span>' + f.label + '</span>' +
              '<span class="mail-tab-count' + (f.highlight ? ' has-unread' : '') + '">' + f.count + '</span>' +
            '</button>';
          }).join('') +
        '</div>' +

        /* Modern 2-Pane Mail Body */
        '<div class="mail-split' + (ui.mobileMailOpen ? ' mobile-reader-open' : '') + '">' +
          /* Left List Pane */
          '<div class="mail-list-pane">' +
            (folderEmails.length
              ? folderEmails.map(function (e) {
                  var isMtg = isMeetingEmail(e);
                  var displayName = String(e.from || '').replace(/^To:\s*/i, '');
                  var isSentItem = e.folder === 'sent';
                  return '<button type="button" class="mail-list-item' + (e.unread ? ' is-unread' : '') + (selected && selected.id === e.id ? ' is-selected' : '') + '" data-eml-select="' + esc(e.id) + '">' +
                    '<span class="mail-avatar ' + avatarToneClass(displayName) + '">' + esc(initials(displayName)) + '</span>' +
                    '<div class="mail-item-body">' +
                      '<div class="mail-item-top">' +
                        '<span class="mail-sender">' +
                          (isSentItem ? '<span class="mail-dir-tag">To</span>' : '') +
                          esc(displayName) +
                        '</span>' +
                        '<span class="mail-time">' + esc(e.time) + '</span>' +
                      '</div>' +
                      '<div class="mail-subject">' +
                        (e.unread ? '<span class="mail-unread-dot" aria-label="Unread"></span>' : '') +
                        '<span class="mail-subject-text">' + esc(e.subject) + '</span>' +
                      '</div>' +
                      '<div class="mail-snippet">' + esc(e.preview || e.body) + '</div>' +
                      (isMtg || e.starred
                        ? '<div class="mail-item-tags">' +
                            (isMtg ? '<span class="mail-tag mail-tag-teal">Meeting</span>' : '') +
                            (e.starred ? '<span class="mail-tag mail-tag-amber">Starred</span>' : '') +
                          '</div>'
                        : '') +
                    '</div>' +
                  '</button>';
                }).join('')
              : '<div class="mail-empty">' +
                  '<div class="mail-empty-icon">' +
                    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>' +
                  '</div>' +
                  '<strong>No emails in ' + esc(ui.emailFolder) + '</strong>' +
                  '<p>Sync Gmail to pull your latest 25 full-body messages into MeetFlow AI.</p>' +
                  (emlGState === 'live'
                    ? '<button type="button" class="btn btn-primary btn-sm" id="eml-empty-sync">Sync Gmail Now</button>'
                    : '<button type="button" class="btn btn-primary btn-sm" id="eml-empty-conn">' + (emlGState === 'linked' ? 'Refresh Sync' : 'Connect Gmail') + '</button>') +
                '</div>') +
          '</div>' +

          /* Right Reading Pane */
          '<div class="mail-reader-pane">' +
            (selected
              ? (function () {
                  var selDisplay = String(selected.from || '').replace(/^To:\s*/i, '');
                  var selIsSent = selected.folder === 'sent';
                  return '<div class="mail-mobile-back">' +
                    '<button type="button" class="btn btn-outline btn-sm" id="eml-mobile-back">&larr; Back</button>' +
                  '</div>' +
                  '<div class="mail-reader-header">' +
                    '<h3 class="mail-reader-subject">' + esc(selected.subject) + '</h3>' +
                    '<div class="mail-reader-toolbar">' +
                      (selected.source === 'gmail' ? '<span class="chip chip-emerald">Gmail</span>' : '') +
                      '<button type="button" class="mail-icon-btn' + (selected.starred ? ' is-starred' : '') + '" id="eml-star-btn" title="Star (2-way sync)">' +
                        '<svg width="16" height="16" viewBox="0 0 24 24" fill="' + (selected.starred ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>' +
                      '</button>' +
                      '<button type="button" class="mail-icon-btn" id="eml-toggle-read" title="' + (selected.unread ? 'Mark Read' : 'Mark Unread') + '">' +
                        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path></svg>' +
                      '</button>' +
                      '<button type="button" class="mail-icon-btn is-danger" id="eml-del-btn" title="Move to Gmail Trash">' +
                        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path></svg>' +
                      '</button>' +
                    '</div>' +
                  '</div>' +

                  '<div class="mail-reader-meta-row">' +
                    '<span class="mail-avatar mail-avatar-lg ' + avatarToneClass(selDisplay) + '">' + esc(initials(selDisplay)) + '</span>' +
                    '<div class="mail-reader-meta-info">' +
                      '<div class="mail-reader-sender">' + (selIsSent ? '<span class="mail-dir-tag">To</span>' : '') + '<strong>' + esc(selDisplay) + '</strong></div>' +
                      '<div class="mail-reader-email">' + esc(selected.fromEmail) + '</div>' +
                    '</div>' +
                    '<span class="mail-reader-date">' + esc(selected.time) + '</span>' +
                  '</div>' +

                  /* Sleek AI Copilot Action Strip */
                  '<div class="mail-ai-strip">' +
                    '<span class="mail-ai-label">' +
                      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"></path></svg>' +
                      'AI' +
                    '</span>' +
                    '<button type="button" class="mail-ai-chip" id="eml-ai-summarize">Summarize</button>' +
                    '<button type="button" class="mail-ai-chip" id="eml-ai-reply">Draft Reply</button>' +
                    '<button type="button" class="mail-ai-chip" id="eml-ai-schedule">Schedule Meeting</button>' +
                    '<button type="button" class="mail-ai-chip" id="eml-ai-tasks">Extract Tasks</button>' +
                  '</div>' +

                  (cachedSummary ? '<div class="mail-ai-summary-card"><div class="mail-ai-summary-head">AI Summary</div>' + renderRichAiText(cachedSummary) + '</div>' : '') +

                  '<div class="mail-reader-body">' + formatInlineMd(esc(selected.body || selected.preview || '')) + '</div>' +

                  '<div class="mail-reader-footer">' +
                    '<button type="button" class="btn btn-primary btn-sm" id="eml-reply-btn">' +
                      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 17 4 12 9 7"></polyline><path d="M20 18v-2a4 4 0 0 0-4-4H4"></path></svg>' +
                      'Reply' +
                    '</button>' +
                    '<button type="button" class="btn btn-outline btn-sm" id="eml-create-task">+ Add to Tasks</button>' +
                  '</div>';
                })()
              : '<div class="mail-empty">' +
                  '<div class="mail-empty-icon">' +
                    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"></path><polyline points="22,6 12,13 2,6"></polyline></svg>' +
                  '</div>' +
                  '<strong>Select an email</strong>' +
                  '<p>Choose a message on the left to read the full body and run AI actions.</p>' +
                '</div>') +
          '</div>' +
        '</div>' +
      '</div>';

    var es = appContent.querySelector('#eml-sync-btn'); if (es) es.addEventListener('click', function () { runGmailSync(es); });
    var ec = appContent.querySelector('#eml-conn-btn'); if (ec) ec.addEventListener('click', triggerGoogleConnect);
    var ees = appContent.querySelector('#eml-empty-sync'); if (ees) ees.addEventListener('click', function () { runGmailSync(ees); });
    var eec = appContent.querySelector('#eml-empty-conn'); if (eec) eec.addEventListener('click', triggerGoogleConnect);
    var backBtn = appContent.querySelector('#eml-mobile-back'); if (backBtn) backBtn.addEventListener('click', function () { ui.mobileMailOpen = false; renderInbox(); });
    appContent.querySelector('#eml-compose-btn').addEventListener('click', function () { openComposeEmailModal(null); });
    appContent.querySelectorAll('[data-eml-folder]').forEach(function (b) {
      b.addEventListener('click', function () {
        ui.emailFolderTouched = true;
        ui.mobileMailOpen = false;
        ui.emailFolder = b.getAttribute('data-eml-folder');
        renderInbox();
      });
    });
    appContent.querySelectorAll('[data-eml-select]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.getAttribute('data-eml-select');
        ui.selectedEmailId = id;
        ui.mobileMailOpen = true;
        var e = state.emails.find(function (x) { return x.id === id; });
        if (e && e.unread) {
          try {
            var s = await Store.upsertEmail(state.userId, Object.assign({}, e, { unread: false }));
            state.emails = state.emails.map(function (x) { return x.id === id ? s : x; });
            if (e.externalId && hasGoogleToken()) Store.modifyGmailLabels(e.externalId, [], ['UNREAD']);
            updateChrome();
          } catch (err) { /* ignore */ }
        }
        renderInbox();
      });
    });

    if (selected) {
      appContent.querySelector('#eml-star-btn').addEventListener('click', async function () {
        var nextStar = !selected.starred;
        try {
          var s = await Store.upsertEmail(state.userId, Object.assign({}, selected, { starred: nextStar }));
          state.emails = state.emails.map(function (x) { return x.id === selected.id ? s : x; });
          if (selected.externalId && hasGoogleToken()) {
            var ok = await Store.modifyGmailLabels(selected.externalId, nextStar ? ['STARRED'] : [], nextStar ? [] : ['STARRED']);
            if (ok) showToast(nextStar ? 'Starred in Gmail & MeetFlow!' : 'Unstarred in Gmail!', 'success');
          }
          renderInbox();
        } catch (err) { handleDbError(err); }
      });

      appContent.querySelector('#eml-del-btn').addEventListener('click', async function () {
        try {
          var trashedGmail = false;
          if (selected.externalId && hasGoogleToken()) trashedGmail = await Store.trashGmailMessage(selected.externalId);
          await Store.deleteEmail(state.userId, selected.id);
          state.emails = state.emails.filter(function (x) { return x.id !== selected.id; });
          ui.selectedEmailId = null;
          ui.mobileMailOpen = false;
          updateChrome(); renderInbox();
          showToast(trashedGmail ? 'Moved to Gmail Trash!' : 'Deleted from workspace.', 'success');
        } catch (err) { handleDbError(err); }
      });

      appContent.querySelector('#eml-reply-btn').addEventListener('click', function () { openComposeEmailModal(selected); });

      appContent.querySelector('#eml-toggle-read').addEventListener('click', async function () {
        var nextUnread = !selected.unread;
        try {
          var s = await Store.upsertEmail(state.userId, Object.assign({}, selected, { unread: nextUnread }));
          state.emails = state.emails.map(function (x) { return x.id === selected.id ? s : x; });
          if (selected.externalId && hasGoogleToken()) {
            await Store.modifyGmailLabels(selected.externalId, nextUnread ? ['UNREAD'] : [], nextUnread ? [] : ['UNREAD']);
          }
          updateChrome(); renderInbox();
          showToast(nextUnread ? 'Marked unread' : 'Marked read', 'success');
        } catch (err) { handleDbError(err); }
      });

      appContent.querySelector('#eml-create-task').addEventListener('click', async function () {
        try {
          var s = await Store.upsertTask(state.userId, { title: 'Follow up: ' + selected.subject, due: Store.todayISO(), priority: 'medium', category: 'Email', status: 'todo' });
          state.tasks.unshift(s); updateChrome(); showToast('Added to To Do column!', 'success');
        } catch (err) { handleDbError(err); }
      });

      var sumBtn = appContent.querySelector('#eml-ai-summarize');
      sumBtn.addEventListener('click', async function () {
        sumBtn.disabled = true; sumBtn.textContent = 'Summarizing...';
        try {
          var data = await Store.runEmailAiAction('email_summarize', selected, buildAssistantContext());
          if (!ui.emailSummaries) ui.emailSummaries = {};
          ui.emailSummaries[selected.id] = (data && data.summary) || 'No summary generated.';
          renderInbox();
          showToast('AI summary ready!', 'success');
        } catch (err) {
          handleDbError(err, 'AI summarize failed — check GEMINI_API_KEY.');
          sumBtn.disabled = false; sumBtn.textContent = 'Summarize';
        }
      });

      var draftBtn = appContent.querySelector('#eml-ai-reply');
      draftBtn.addEventListener('click', async function () {
        draftBtn.disabled = true; draftBtn.textContent = 'Drafting...';
        try {
          var data = await Store.runEmailAiAction('email_reply', selected, buildAssistantContext());
          openComposeEmailModal(selected, {
            to: selected.fromEmail,
            subject: (data && data.subject) || ('Re: ' + selected.subject),
            body: (data && data.body) || '',
          });
        } catch (err) {
          handleDbError(err, 'Could not draft AI reply.');
        } finally {
          draftBtn.disabled = false; draftBtn.textContent = 'Draft Reply';
        }
      });

      var schedBtn = appContent.querySelector('#eml-ai-schedule');
      schedBtn.addEventListener('click', async function () {
        schedBtn.disabled = true; schedBtn.textContent = 'Extracting...';
        try {
          var data = await Store.runEmailAiAction('email_schedule', selected, buildAssistantContext());
          openMeetingModal({
            id: null,
            title: (data && data.title) || selected.subject,
            date: (data && data.date) || Store.addDaysISO(1),
            start: (data && data.start) || '10:00',
            end: (data && data.end) || '10:30',
            location: (data && data.location) || 'Video Call',
            participants: (data && data.participants) || selected.fromEmail,
            agenda: (data && data.agenda) || ('Follow-up on email: ' + selected.subject),
            color: 'teal',
            status: 'upcoming',
          });
        } catch (err) {
          handleDbError(err, 'Could not extract meeting details.');
        } finally {
          schedBtn.disabled = false; schedBtn.textContent = 'Schedule Meeting';
        }
      });

      var tasksBtn = appContent.querySelector('#eml-ai-tasks');
      tasksBtn.addEventListener('click', async function () {
        tasksBtn.disabled = true; tasksBtn.textContent = 'Extracting...';
        try {
          var data = await Store.runEmailAiAction('email_tasks', selected, buildAssistantContext());
          var items = (data && Array.isArray(data.tasks)) ? data.tasks : [];
          if (!items.length) {
            showToast('No action items found in this email.', 'success');
          } else {
            for (var i = 0; i < items.length; i++) {
              var it = items[i];
              if (!it || !it.title) continue;
              var saved = await Store.upsertTask(state.userId, {
                title: String(it.title).trim(),
                due: it.due || Store.todayISO(),
                priority: ['high', 'medium', 'low'].indexOf(it.priority) !== -1 ? it.priority : 'medium',
                category: it.category || 'Email',
                status: 'todo',
              });
              state.tasks.unshift(saved);
            }
            updateChrome();
            showToast('Added ' + items.length + ' task(s) to To Do board!', 'success');
          }
        } catch (err) {
          handleDbError(err, 'Could not extract tasks.');
        } finally {
          tasksBtn.disabled = false; tasksBtn.textContent = 'Extract Tasks';
        }
      });
    }
  }

  // ------------------------------------------------------------------------
  // VIEW 5: 3-Column Kanban Tasks Board (To Do / In Progress / Completed)
  // ------------------------------------------------------------------------
  function renderTasks() {
    var total = state.tasks.length;
    var doneCount = state.tasks.filter(function (t) { return t.status === 'completed'; }).length;
    var inProgCount = state.tasks.filter(function (t) { return t.status === 'in_progress'; }).length;
    var pct = total ? Math.round((doneCount / total) * 100) : 0;

    var visible = state.tasks.filter(function (t) {
      if (ui.taskPriorityFilter !== 'all' && t.priority !== ui.taskPriorityFilter) return false;
      return matchesSearch(t.title + ' ' + t.category);
    });

    var columns = [
      { key: 'todo', label: 'To Do' },
      { key: 'in_progress', label: 'In Progress' },
      { key: 'completed', label: 'Completed' },
    ];

    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">Tasks Board</h2><p class="view-subtitle">Drag cards between To Do, In Progress, and Completed — or use quick move buttons.</p></div>' +
        '<div class="view-actions"><button type="button" class="btn btn-primary btn-sm" id="tsk-new-btn">+ Add Task</button></div></div>' +
      '<div class="panel" style="margin-bottom:18px;"><div class="progress-wrap" style="margin-bottom:0;"><div class="progress-header"><strong>Progress</strong><span>' + inProgCount + ' in progress · ' + doneCount + ' of ' + total + ' completed (' + pct + '%)</span></div><div class="progress-track"><div class="progress-fill" style="width:' + pct + '%;"></div></div></div></div>' +
      '<div class="filter-bar"><div class="pill-group">' + ['all', 'high', 'medium', 'low'].map(function (p) { return '<button type="button" class="filter-pill' + (ui.taskPriorityFilter === p ? ' active' : '') + '" data-tsk-prio="' + p + '">' + (p === 'all' ? 'All Priorities' : p.charAt(0).toUpperCase() + p.slice(1)) + '</button>'; }).join('') + '</div><span class="panel-meta">' + visible.length + ' task(s)</span></div>' +
      '<div class="kanban-board">' + columns.map(function (col) {
        var cards = visible.filter(function (t) { return (t.status || 'todo') === col.key; });
        return '<div class="kanban-col" data-kanban-col="' + col.key + '">' +
          '<div class="kanban-col-header"><span class="kanban-col-title"><span class="kanban-dot ' + col.key + '"></span>' + col.label + '</span><span class="chip chip-slate">' + cards.length + '</span></div>' +
          '<div class="kanban-list">' + (cards.length ? cards.map(function (t) {
            var pCls = t.priority === 'high' ? 'chip-red' : t.priority === 'medium' ? 'chip-amber' : 'chip-slate';
            return '<div class="kanban-card" draggable="true" data-task-id="' + esc(t.id) + '">' +
              '<div class="kanban-card-title' + (col.key === 'completed' ? ' done' : '') + '">' + esc(t.title) + '</div>' +
              '<div class="kanban-card-meta"><span class="chip ' + pCls + '">' + esc(t.priority) + '</span><span class="chip chip-slate">' + esc(t.category) + '</span><span>Due ' + formatReadableDate(t.due) + '</span></div>' +
              '<div class="kanban-card-actions">' +
                '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
                  (col.key !== 'todo' ? '<button type="button" class="mini-move-btn" data-move-task="' + esc(t.id) + '" data-to="todo">To Do</button>' : '') +
                  (col.key !== 'in_progress' ? '<button type="button" class="mini-move-btn" data-move-task="' + esc(t.id) + '" data-to="in_progress">Start</button>' : '') +
                  (col.key !== 'completed' ? '<button type="button" class="mini-move-btn" data-move-task="' + esc(t.id) + '" data-to="completed">Done</button>' : '') +
                '</div>' +
                '<div style="display:flex;gap:2px;">' +
                  '<button type="button" class="icon-btn" style="width:28px;height:28px;" data-tsk-edit="' + esc(t.id) + '" title="Edit"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg></button>' +
                  '<button type="button" class="icon-btn danger" style="width:28px;height:28px;" data-tsk-del="' + esc(t.id) + '" title="Delete"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path></svg></button>' +
                '</div>' +
              '</div></div>';
          }).join('') : '<div class="empty-state" style="padding:20px 8px;font-size:12.5px;">Drop tasks here</div>') + '</div>' +
        '</div>';
      }).join('') + '</div>';

    async function moveTask(id, nextStatus) {
      var t = state.tasks.find(function (x) { return x.id === id; });
      if (!t || t.status === nextStatus) return;
      try {
        var saved = await Store.upsertTask(state.userId, Object.assign({}, t, { status: nextStatus, completed: nextStatus === 'completed' }));
        state.tasks = state.tasks.map(function (x) { return x.id === id ? saved : x; });
        updateChrome();
        renderTasks();
        showToast('Moved to ' + (nextStatus === 'in_progress' ? 'In Progress' : nextStatus === 'completed' ? 'Completed' : 'To Do'), 'success');
      } catch (err) { handleDbError(err); }
    }

    appContent.querySelector('#tsk-new-btn').addEventListener('click', function () { openTaskModal(null, 'todo'); });
    appContent.querySelectorAll('[data-tsk-prio]').forEach(function (b) { b.addEventListener('click', function () { ui.taskPriorityFilter = b.getAttribute('data-tsk-prio'); renderTasks(); }); });
    appContent.querySelectorAll('[data-move-task]').forEach(function (b) { b.addEventListener('click', function () { moveTask(b.getAttribute('data-move-task'), b.getAttribute('data-to')); }); });
    appContent.querySelectorAll('[data-tsk-edit]').forEach(function (b) { b.addEventListener('click', function () { var f = state.tasks.find(function (t) { return t.id === b.getAttribute('data-tsk-edit'); }); if (f) openTaskModal(f); }); });
    appContent.querySelectorAll('[data-tsk-del]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var id = b.getAttribute('data-tsk-del');
        try { await Store.deleteTask(state.userId, id); state.tasks = state.tasks.filter(function (t) { return t.id !== id; }); updateChrome(); renderTasks(); showToast('Task deleted.', 'success'); } catch (err) { handleDbError(err); }
      });
    });

    // Drag & Drop between Kanban columns
    var draggedId = null;
    appContent.querySelectorAll('.kanban-card[draggable="true"]').forEach(function (card) {
      card.addEventListener('dragstart', function (e) {
        draggedId = card.getAttribute('data-task-id');
        card.classList.add('dragging');
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', draggedId);
      });
      card.addEventListener('dragend', function () { card.classList.remove('dragging'); });
    });
    appContent.querySelectorAll('.kanban-col[data-kanban-col]').forEach(function (col) {
      col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('drag-over'); });
      col.addEventListener('dragleave', function () { col.classList.remove('drag-over'); });
      col.addEventListener('drop', function (e) {
        e.preventDefault();
        col.classList.remove('drag-over');
        var id = draggedId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
        if (id) moveTask(id, col.getAttribute('data-kanban-col'));
      });
    });
  }

  // ------------------------------------------------------------------------
  // VIEW 6: Reminders (with 3-Stage Auto Meeting Alerts!)
  // ------------------------------------------------------------------------
  function renderReminders() {
    var list = state.reminders.filter(function (r) {
      if (ui.reminderFilter === 'active' && !r.active) return false;
      if (ui.reminderFilter === 'paused' && r.active) return false;
      return matchesSearch(r.title + ' ' + r.category);
    });

    var nowMs = Date.now();
    var nextMeeting = state.meetings
      .filter(function (m) {
        if (m.status === 'completed') return false;
        var ms = meetingStartMs(m);
        return !isNaN(ms) && ms > nowMs - 60000;
      })
      .sort(function (a, b) { return meetingStartMs(a) - meetingStartMs(b); })[0] || null;

    var autoCardHtml =
      '<div class="panel" style="margin-bottom:18px;">' +
        '<div class="panel-header">' +
          '<div><h3 class="panel-title">Automatic 3-Stage Meeting Alerts</h3><p class="panel-meta">When a meeting is 1 hour away, MeetFlow AI automatically notifies you 3 times: <strong>40 min before</strong> (20m mark), <strong>20 min before</strong> (40m mark), and <strong>5 min before</strong>.</p></div>' +
          '<label class="switch" title="Enable 3-stage meeting reminders"><input type="checkbox" id="rem-auto-toggle"' + (state.preferences.meetingReminders !== false ? ' checked' : '') + '><span class="switch-slider"></span></label>' +
        '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:10px 12px;margin-bottom:12px;border:1px solid var(--color-border);border-radius:var(--radius-md);background:var(--color-bg);">' +
          '<div><strong style="font-size:13px;">Also send 3-stage alerts to my Gmail</strong><div class="panel-meta">' + (hasGoogleToken() ? 'Sends reminder emails to ' + esc(state.profile.email || 'your account') : 'Click Refresh Sync to deliver reminder emails to your Gmail') + '</div></div>' +
          '<div style="display:flex;align-items:center;gap:10px;">' +
            (!hasGoogleToken() ? '<button type="button" class="btn btn-outline btn-sm" id="rem-refresh-google">Refresh Sync</button>' : '') +
            '<label class="switch" title="Email 3-stage meeting reminders to my Gmail"><input type="checkbox" id="rem-email-toggle"' + (state.preferences.emailDigest ? ' checked' : '') + '><span class="switch-slider"></span></label>' +
          '</div>' +
        '</div>' +
        (nextMeeting
          ? (function () {
              var minsLeft = Math.max(0, Math.ceil((meetingStartMs(nextMeeting) - nowMs) / 60000));
              var hrs = Math.floor(minsLeft / 60);
              var remM = minsLeft % 60;
              var countdown = hrs > 0 ? hrs + 'h ' + remM + 'm' : minsLeft + ' min';
              return '<div style="padding:12px 14px;border-radius:var(--radius-md);background:var(--color-primary-soft);border:1px solid #CCFBF1;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
                '<div><strong style="font-size:13.5px;color:var(--color-text);">Next: ' + esc(nextMeeting.title) + '</strong><div class="panel-meta">' + formatReadableDate(nextMeeting.date) + ' at ' + formatTime12(nextMeeting.start) + '</div></div>' +
                '<span class="chip chip-teal">Starts in ' + countdown + '</span>' +
              '</div>' +
              '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;">' +
                MEETING_ALERT_STAGES.map(function (st) {
                  var dedupe = 'mtg_stage_' + st.key + '_' + nextMeeting.id + '_' + nextMeeting.date + '_' + nextMeeting.start;
                  var sent = state.notifications.some(function (n) { return n.dedupeKey === dedupe; }) || Boolean(firedAlertKeys[dedupe]);
                  var diffExact = (meetingStartMs(nextMeeting) - nowMs) / 60000;
                  var badge = sent
                    ? '<span class="chip chip-emerald">Sent</span>'
                    : matchesAlertStage(diffExact, st)
                      ? '<span class="chip chip-teal">Active now</span>'
                      : diffExact <= st.minWin
                        ? '<span class="chip chip-slate">Passed</span>'
                        : '<span class="chip chip-amber">Scheduled</span>';
                  var desc = st.key === '40' ? '40 min before (20m mark)' : st.key === '20' ? '20 min before (40m mark)' : '5 min before (final)';
                  return '<div style="padding:10px 12px;border:1px solid var(--color-border);border-radius:var(--radius-md);background:var(--color-bg);display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
                    '<span style="font-size:12.5px;font-weight:500;">' + desc + '</span>' + badge +
                  '</div>';
                }).join('') +
              '</div>';
            })()
          : '<div class="panel-meta">No upcoming meetings scheduled right now. Add a meeting to activate 3-stage alerts.</div>') +
      '</div>';

    var desktopGranted = ('Notification' in window) && Notification.permission === 'granted' && state.preferences.browserNotifications;
    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">Smart Reminders</h2><p class="view-subtitle">Automatic 3-stage meeting alerts plus custom reminders.</p></div><div class="view-actions">' +
        (!desktopGranted ? '<button type="button" class="btn btn-outline btn-sm" id="rem-enable-desktop">Enable Desktop Alerts</button>' : '<span class="chip chip-emerald">Desktop Alerts On</span>') +
        '<button type="button" class="btn btn-outline btn-sm" id="rem-test-btn">Test Alert</button>' +
        '<button type="button" class="btn btn-primary btn-sm" id="rem-new-btn">+ New Reminder</button></div></div>' +
      autoCardHtml +
      '<div class="filter-bar"><div class="pill-group">' + ['all', 'active', 'paused'].map(function (f) { return '<button type="button" class="filter-pill' + (ui.reminderFilter === f ? ' active' : '') + '" data-rem-filter="' + f + '">' + (f.charAt(0).toUpperCase() + f.slice(1)) + '</button>'; }).join('') + '</div><span class="panel-meta">' + list.length + ' custom reminder(s)</span></div>' +
      '<div class="panel">' + (list.length ? '<div class="item-list">' + list.map(function (r) {
        return '<div class="item-card"><div class="item-main"><div class="item-title-row"><span class="item-title' + (!r.active ? ' done' : '') + '">' + esc(r.title) + '</span><span class="chip chip-teal">' + esc(r.category) + '</span></div><div class="item-meta">' + formatReadableDate(r.date) + ' at ' + formatTime12(r.time) + '</div></div><div class="item-actions"><button type="button" class="btn btn-outline btn-sm" data-rem-snooze="' + esc(r.id) + '">+15m</button><label class="switch"><input type="checkbox" data-rem-toggle="' + esc(r.id) + '"' + (r.active ? ' checked' : '') + '><span class="switch-slider"></span></label><button type="button" class="icon-btn danger" data-rem-del="' + esc(r.id) + '"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path></svg></button></div></div>';
      }).join('') + '</div>' : '<div class="empty-state">No reminders match this filter.</div>') + '</div>';

    var autoToggle = appContent.querySelector('#rem-auto-toggle');
    if (autoToggle) {
      autoToggle.addEventListener('change', async function () {
        state.preferences.meetingReminders = autoToggle.checked;
        try {
          await Store.saveProfile(state.userId, state.profile, state.preferences);
          showToast(autoToggle.checked ? '3-stage meeting alerts enabled!' : 'Meeting alerts paused.', 'success');
          if (autoToggle.checked) checkDueAlerts();
        } catch (err) { handleDbError(err); }
      });
    }

    var remEmailToggle = appContent.querySelector('#rem-email-toggle');
    if (remEmailToggle) {
      remEmailToggle.addEventListener('change', async function () {
        state.preferences.emailDigest = remEmailToggle.checked;
        try {
          await Store.saveProfile(state.userId, state.profile, state.preferences);
          showToast(remEmailToggle.checked ? 'Gmail meeting reminder emails enabled!' : 'Gmail reminder emails turned off.', 'success');
        } catch (err) { handleDbError(err); }
      });
    }

    var remRefreshBtn = appContent.querySelector('#rem-refresh-google');
    if (remRefreshBtn) remRefreshBtn.addEventListener('click', triggerGoogleConnect);

    var remEnableBtn = appContent.querySelector('#rem-enable-desktop');
    if (remEnableBtn) {
      remEnableBtn.addEventListener('click', async function () {
        if (!('Notification' in window)) {
          showToast('Desktop notifications are not supported in this browser.', 'error');
          return;
        }
        var perm = await Notification.requestPermission();
        if (perm === 'granted') {
          state.preferences.browserNotifications = true;
          try { await Store.saveProfile(state.userId, state.profile, state.preferences); } catch (e) { /* ignore */ }
          showToast('Desktop alerts enabled! You will now get popups on any tab.', 'success');
          renderReminders();
        } else {
          showToast('Notification permission denied — allow it in browser site settings.', 'error');
        }
      });
    }

    var remTestBtn = appContent.querySelector('#rem-test-btn');
    if (remTestBtn) {
      remTestBtn.addEventListener('click', function () {
        playAlertChime();
        pushNotification({
          title: 'Test Meeting Alert',
          body: '3-stage reminder bell, chime & desktop popup are working!',
          category: 'reminder',
          targetView: 'reminders',
          toast: true,
          desktop: true,
        });
      });
    }

    appContent.querySelector('#rem-new-btn').addEventListener('click', function () { openReminderModal(); });
    appContent.querySelectorAll('[data-rem-filter]').forEach(function (b) { b.addEventListener('click', function () { ui.reminderFilter = b.getAttribute('data-rem-filter'); renderReminders(); }); });
    appContent.querySelectorAll('[data-rem-toggle]').forEach(function (cb) { cb.addEventListener('change', async function () { var id = cb.getAttribute('data-rem-toggle'); var r = state.reminders.find(function (x) { return x.id === id; }); if (!r) return; try { var s = await Store.upsertReminder(state.userId, Object.assign({}, r, { active: cb.checked })); state.reminders = state.reminders.map(function (x) { return x.id === id ? s : x; }); updateChrome(); renderReminders(); } catch (err) { handleDbError(err); } }); });
    appContent.querySelectorAll('[data-rem-snooze]').forEach(function (b) { b.addEventListener('click', async function () { var id = b.getAttribute('data-rem-snooze'); var r = state.reminders.find(function (x) { return x.id === id; }); if (!r) return; try { var s = await Store.upsertReminder(state.userId, Object.assign({}, r, { time: fromMinutes(Math.min(23 * 60 + 45, toMinutes(r.time) + 15)), active: true })); state.reminders = state.reminders.map(function (x) { return x.id === id ? s : x; }); updateChrome(); renderReminders(); showToast('Snoozed +15 min.', 'success'); } catch (err) { handleDbError(err); } }); });
    appContent.querySelectorAll('[data-rem-del]').forEach(function (b) { b.addEventListener('click', async function () { var id = b.getAttribute('data-rem-del'); try { await Store.deleteReminder(state.userId, id); state.reminders = state.reminders.filter(function (x) { return x.id !== id; }); updateChrome(); renderReminders(); } catch (err) { handleDbError(err); } }); });
  }

  // ------------------------------------------------------------------------
  // VIEW 7: AI Assistant (Live Gemini Status + Diagnostic Banner)
  // ------------------------------------------------------------------------
  function renderAssistant() {
    var statusBadge = ui.aiStatus === 'ready'
      ? '<span class="chip chip-emerald">Gemini AI Live</span>'
      : ui.aiStatus === 'missing_secret'
        ? '<span class="chip chip-amber">GEMINI_API_KEY Missing</span>'
        : ui.aiStatus === 'checking'
          ? '<span class="chip chip-slate">Checking...</span>'
          : '<span class="chip chip-red">Smart Fallback</span>';

    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">AI Assistant</h2><p class="view-subtitle">Chat history saves in Supabase. Gemini runs securely via Edge Function.</p></div>' +
        '<div class="view-actions"><button type="button" class="btn btn-outline btn-sm" id="ai-recheck-btn">Recheck AI</button><button type="button" class="btn btn-outline btn-sm" id="ai-clear-btn">Clear Chat</button></div></div>' +
      (ui.aiStatus === 'missing_secret'
        ? '<div class="sync-banner warning"><span><strong>Action needed for Gemini AI:</strong> Add <code>GEMINI_API_KEY</code> in Supabase Edge Function Secrets. Until then, Smart Mode still handles tasks, meetings &amp; schedules!</span><a href="https://supabase.com/dashboard/project/qadvirpbfkrvqrielooo/functions/secrets" target="_blank" rel="noopener" class="btn btn-primary btn-sm">Add Secret</a></div>'
        : ui.aiStatus === 'error'
          ? '<div class="sync-banner warning"><span><strong>Edge Function Notice:</strong> ' + esc(ui.aiStatusNote) + ' — using Smart Mode meanwhile.</span></div>'
          : '') +
      '<div class="assistant-shell">' +
        '<div class="assistant-header"><div style="display:flex;align-items:center;gap:10px;"><span class="ai-badge-icon"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"></path></svg></span><div><strong style="font-size:14.5px;">MeetFlow Assistant</strong><div class="panel-meta">Server-side Edge Function · Key never exposed in browser</div></div></div>' + statusBadge + '</div>' +
        '<div class="assistant-messages" id="ai-messages">' + state.assistantHistory.map(function (msg) {
          if (ui.editingMsgId === msg.id) {
            return '<div class="ai-edit-shell' + (msg.role === 'ai' ? ' is-ai' : '') + '">' +
              '<textarea class="ai-edit-textarea" id="ai-edit-input" rows="2" placeholder="Edit message...">' + esc(msg.text) + '</textarea>' +
              '<div class="ai-edit-btns">' +
                '<button type="button" class="ai-pill-btn ai-pill-cancel" id="ai-edit-cancel">Cancel</button>' +
                (msg.role === 'user'
                  ? '<button type="button" class="ai-pill-btn ai-pill-send" data-ai-resend="' + esc(msg.id) + '">Send</button>'
                  : '<button type="button" class="ai-pill-btn ai-pill-send" data-ai-save="' + esc(msg.id) + '">Save</button>') +
              '</div>' +
            '</div>';
          }
          return '<div class="ai-msg-wrap ' + esc(msg.role) + '">' +
            '<div class="ai-msg ' + esc(msg.role) + '">' + (msg.role === 'ai' ? renderRichAiText(msg.text) : esc(msg.text)) + '</div>' +
            '<div class="ai-msg-actions">' +
              '<button type="button" class="ai-action-btn" data-ai-copy="' + esc(msg.id) + '" title="Copy" aria-label="Copy message">' +
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>' +
              '</button>' +
              '<button type="button" class="ai-action-btn" data-ai-edit="' + esc(msg.id) + '" title="Edit" aria-label="Edit message">' +
                '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>' +
              '</button>' +
            '</div>' +
          '</div>';
        }).join('') + '</div>' +
        '<div class="assistant-chips">' + [
          'What are my meetings today?',
          'Find a free slot today',
          'Summarize my tasks and In Progress items',
          'Move task Reply to Maya to in progress',
          'Add task: Send recap notes tomorrow',
          'Schedule meeting Quick Sync tomorrow at 3pm',
        ].map(function (q) { return '<button type="button" class="prompt-chip" data-ai-chip="' + esc(q) + '">' + esc(q) + '</button>'; }).join('') + '</div>' +
        '<form class="assistant-input-bar" id="ai-chat-form"><input type="text" id="ai-chat-input" placeholder="Ask MeetFlow AI or move a task..." autocomplete="off" required><button type="submit" class="btn btn-primary btn-sm" id="ai-send-btn">Send</button></form>' +
      '</div>';

    var msgs = appContent.querySelector('#ai-messages');
    if (!ui.editingMsgId) msgs.scrollTop = msgs.scrollHeight;

    // Copy message text (ChatGPT checkmark swap)
    appContent.querySelectorAll('[data-ai-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var msg = state.assistantHistory.find(function (m) { return m.id === btn.getAttribute('data-ai-copy'); });
        if (!msg) return;
        function doneCopy() {
          btn.classList.add('is-copied');
          if (btn.parentElement) btn.parentElement.classList.add('copied');
          btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
          showToast('Copied!', 'success');
          window.setTimeout(function () { if (btn.isConnected) renderAssistant(); }, 1300);
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(msg.text).then(doneCopy).catch(function () {
            var ta = document.createElement('textarea'); ta.value = msg.text; document.body.appendChild(ta); ta.select();
            try { document.execCommand('copy'); } catch (e) {} ta.remove(); doneCopy();
          });
        } else {
          var ta = document.createElement('textarea'); ta.value = msg.text; document.body.appendChild(ta); ta.select();
          try { document.execCommand('copy'); } catch (e) {} ta.remove(); doneCopy();
        }
      });
    });

    // Start ChatGPT-style inline edit with auto-resize + Enter/Escape shortcuts
    appContent.querySelectorAll('[data-ai-edit]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        ui.editingMsgId = btn.getAttribute('data-ai-edit');
        renderAssistant();
        var editEl = appContent.querySelector('#ai-edit-input');
        if (editEl) {
          editEl.style.height = 'auto';
          editEl.style.height = Math.min(240, editEl.scrollHeight) + 'px';
          editEl.focus();
          editEl.setSelectionRange(editEl.value.length, editEl.value.length);
        }
      });
    });

    var activeEditInput = appContent.querySelector('#ai-edit-input');
    if (activeEditInput) {
      activeEditInput.style.height = 'auto';
      activeEditInput.style.height = Math.min(240, activeEditInput.scrollHeight) + 'px';
      activeEditInput.addEventListener('input', function () {
        activeEditInput.style.height = 'auto';
        activeEditInput.style.height = Math.min(240, activeEditInput.scrollHeight) + 'px';
      });
      activeEditInput.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          ui.editingMsgId = null;
          renderAssistant();
        } else if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          var trigger = appContent.querySelector('[data-ai-resend], [data-ai-save]');
          if (trigger) trigger.click();
        }
      });
    }

    // Cancel edit
    var cancelEditBtn = appContent.querySelector('#ai-edit-cancel');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', function () {
        ui.editingMsgId = null;
        renderAssistant();
      });
    }

    // Save edited message in Supabase
    var saveEditBtn = appContent.querySelector('[data-ai-save]');
    if (saveEditBtn) {
      saveEditBtn.addEventListener('click', async function () {
        var id = saveEditBtn.getAttribute('data-ai-save');
        var newVal = (appContent.querySelector('#ai-edit-input').value || '').trim();
        if (!newVal) { showToast('Message cannot be empty.', 'error'); return; }
        saveEditBtn.disabled = true;
        try {
          var saved = await Store.updateAssistantMessage(state.userId, id, newVal);
          state.assistantHistory = state.assistantHistory.map(function (m) { return m.id === id ? saved : m; });
          ui.editingMsgId = null;
          renderAssistant();
          showToast('Message updated!', 'success');
        } catch (err) { handleDbError(err); saveEditBtn.disabled = false; }
      });
    }

    // ChatGPT-style Send: update prompt, drop messages after it, and regenerate reply in place
    var resendBtn = appContent.querySelector('[data-ai-resend]');
    if (resendBtn) {
      resendBtn.addEventListener('click', async function () {
        var id = resendBtn.getAttribute('data-ai-resend');
        var newVal = (appContent.querySelector('#ai-edit-input').value || '').trim();
        if (!newVal) { showToast('Message cannot be empty.', 'error'); return; }
        resendBtn.disabled = true; resendBtn.textContent = 'Sending...';
        try {
          var idx = state.assistantHistory.findIndex(function (m) { return m.id === id; });
          var trailingIds = idx >= 0 ? state.assistantHistory.slice(idx + 1).map(function (m) { return m.id; }) : [];
          var saved = await Store.updateAssistantMessage(state.userId, id, newVal);
          if (trailingIds.length) {
            await Store.deleteAssistantMessagesByIds(state.userId, trailingIds);
            state.assistantHistory = state.assistantHistory.slice(0, idx + 1);
          }
          state.assistantHistory = state.assistantHistory.map(function (m) { return m.id === id ? saved : m; });
          ui.editingMsgId = null;

          var replyText = '';
          if (ui.aiStatus === 'ready') {
            try {
              var aiData = await Store.askGeminiAssistant(
                newVal,
                buildAssistantContext(),
                state.assistantHistory.slice(0, -1).slice(-10)
              );
              replyText = (aiData && aiData.reply) ? aiData.reply : 'Done.';
              var aiActionsEdit = (aiData && Array.isArray(aiData.actions) && aiData.actions.length)
                ? aiData.actions
                : (aiData && aiData.action ? [aiData.action] : []);
              if (aiActionsEdit.length) {
                var extraNote = await executeAssistantActions(aiActionsEdit, newVal);
                if (extraNote) replyText += '\n\n' + extraNote;
              }
            } catch (edgeErr) {
              replyText = await runLocalFallbackCommand(newVal);
            }
          } else {
            replyText = await runLocalFallbackCommand(newVal);
          }

          var freshAiMsg = await Store.addAssistantMessage(state.userId, 'ai', replyText);
          state.assistantHistory.push(freshAiMsg);
          updateChrome();
          renderAssistant();
        } catch (err) { handleDbError(err); resendBtn.disabled = false; resendBtn.textContent = 'Send'; }
      });
    }
    appContent.querySelector('#ai-recheck-btn').addEventListener('click', function () { ui.aiStatus = 'checking'; renderAssistant(); refreshAiStatus(); });
    appContent.querySelector('#ai-clear-btn').addEventListener('click', async function () { try { state.assistantHistory = [await Store.clearAssistantMessages(state.userId)]; renderAssistant(); } catch (err) { handleDbError(err); } });
    function showTypingBubble() {
      if (!msgs) return;
      var wrap = document.createElement('div');
      wrap.className = 'ai-msg-wrap ai';
      wrap.id = 'ai-typing-indicator';
      wrap.innerHTML = '<div class="ai-msg ai ai-typing" aria-label="MeetFlow AI is thinking"><span></span><span></span><span></span></div>';
      msgs.appendChild(wrap);
      msgs.scrollTop = msgs.scrollHeight;
    }

    appContent.querySelectorAll('[data-ai-chip]').forEach(function (chip) {
      chip.addEventListener('click', async function () {
        chip.disabled = true;
        showTypingBubble();
        await pushAssistantExchange(chip.getAttribute('data-ai-chip'));
        renderAssistant();
      });
    });
    appContent.querySelector('#ai-chat-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var input = appContent.querySelector('#ai-chat-input');
      var sendBtn = appContent.querySelector('#ai-send-btn');
      var val = input.value;
      input.value = '';
      sendBtn.disabled = true;
      showTypingBubble();
      await pushAssistantExchange(val);
      renderAssistant();
    });
  }

  // ------------------------------------------------------------------------
  // VIEW 8: Settings & Integrations
  // ------------------------------------------------------------------------
  function renderSettings() {
    appContent.innerHTML =
      '<div class="view-header"><div><h2 class="view-title">Settings &amp; Integrations</h2><p class="view-subtitle">Manage your profile, Google Calendar, Gmail, and Gemini AI status.</p></div></div>' +
      '<div class="settings-grid">' +
        '<section class="panel"><div class="panel-header"><h3 class="panel-title">Profile</h3></div>' +
          '<form id="profile-form" class="modal-form-body">' +
            '<div class="field-group"><label class="field-label" for="pf-name">Full Name</label><input id="pf-name" class="input-control" type="text" value="' + esc(state.profile.name) + '" required></div>' +
            '<div class="field-group"><label class="field-label" for="pf-email">Email Address</label><input id="pf-email" class="input-control" type="email" value="' + esc(state.profile.email) + '" required></div>' +
            '<div class="form-grid-2"><div class="field-group"><label class="field-label" for="pf-role">Role</label><input id="pf-role" class="input-control" type="text" value="' + esc(state.profile.role) + '"></div><div class="field-group"><label class="field-label" for="pf-dur">Default Meeting Length</label><select id="pf-dur" class="input-control"><option value="15"' + (state.preferences.defaultDuration === '15' ? ' selected' : '') + '>15 min</option><option value="30"' + (state.preferences.defaultDuration === '30' ? ' selected' : '') + '>30 min</option><option value="45"' + (state.preferences.defaultDuration === '45' ? ' selected' : '') + '>45 min</option><option value="60"' + (state.preferences.defaultDuration === '60' ? ' selected' : '') + '>60 min</option></select></div></div>' +
            '<div><button type="submit" class="btn btn-primary btn-sm" id="pf-save">Save Profile</button></div>' +
          '</form></section>' +

        '<section class="panel"><div class="panel-header"><h3 class="panel-title">Connected Integrations</h3></div>' +
          '<div class="setting-row"><div><div class="setting-title">Supabase Auth &amp; Postgres</div><div class="setting-desc">Project: <code>meetflow-ai</code> · RLS enabled</div></div><span class="chip chip-emerald">Connected</span></div>' +
          (function () {
            var gs = getGoogleState();
            var calSub = gs === 'disconnected'
              ? 'Bidirectional event sync via Google OAuth'
              : formatSyncMeta(state.profile.lastCalendarSync) + ' · Google Calendar synced';
            var mailSub = gs === 'disconnected'
              ? 'Read inbox threads &amp; send replies'
              : formatSyncMeta(state.profile.lastGmailSync) + ' · Gmail inbox synced';
            var calRight = gs === 'live'
              ? '<div style="display:flex;align-items:center;gap:8px;"><span class="chip chip-emerald">Connected</span><button type="button" class="btn btn-outline btn-sm" id="set-sync-cal">Sync Now</button></div>'
              : gs === 'linked'
                ? '<div style="display:flex;align-items:center;gap:8px;"><span class="chip chip-emerald">Connected</span><button type="button" class="btn btn-outline btn-sm" id="set-conn-google">Refresh Sync</button></div>'
                : '<button type="button" class="btn btn-primary btn-sm" id="set-conn-google">Connect</button>';
            var mailRight = gs === 'live'
              ? '<div style="display:flex;align-items:center;gap:8px;"><span class="chip chip-emerald">Connected</span><button type="button" class="btn btn-outline btn-sm" id="set-sync-gmail">Sync Now</button></div>'
              : gs === 'linked'
                ? '<div style="display:flex;align-items:center;gap:8px;"><span class="chip chip-emerald">Connected</span><button type="button" class="btn btn-outline btn-sm" id="set-conn-gmail">Refresh Sync</button></div>'
                : '<button type="button" class="btn btn-outline btn-sm" id="set-conn-gmail">Connect</button>';
            var rStatus = Store.getGoogleRefreshStatus();
            var refreshBadge = (rStatus.hasRefreshToken && rStatus.secretsConfigured)
              ? '<span class="chip chip-emerald" style="margin-left:6px;">Auto-Refresh Active</span>'
              : (rStatus.hasRefreshToken && !rStatus.secretsConfigured)
                ? '<span class="chip chip-amber" style="margin-left:6px;">Add Secrets</span>'
                : '';
            var discRow = gs !== 'disconnected'
              ? '<div class="setting-row"><div><div class="setting-title">Google Account Link' + refreshBadge + '</div><div class="setting-desc">' +
                  ((rStatus.hasRefreshToken && rStatus.secretsConfigured)
                    ? 'Permanent token refresh is active — Calendar, Meet &amp; Gmail stay connected automatically.'
                    : (rStatus.hasRefreshToken && !rStatus.secretsConfigured)
                      ? 'Refresh token saved! Add GOOGLE_CLIENT_ID &amp; GOOGLE_CLIENT_SECRET in Supabase Edge Function secrets to enable forever auto-refresh.'
                      : 'Click Refresh Sync once to enable permanent automatic token refresh (no more 55-min expiry).') +
                '</div></div><button type="button" class="btn btn-outline btn-sm" id="set-disconnect-google">Disconnect</button></div>'
              : '';
            return '<div class="setting-row"><div><div class="setting-title">Google Calendar (High Priority)</div><div class="setting-desc">' + calSub + '</div></div>' + calRight + '</div>' +
                   '<div class="setting-row"><div><div class="setting-title">Gmail</div><div class="setting-desc">' + mailSub + '</div></div>' + mailRight + '</div>' +
                   discRow;
          })() +
          '<div class="setting-row"><div><div class="setting-title">Gemini AI (Edge Function)</div><div class="setting-desc">' + esc(ui.aiStatusNote || 'Server-side Edge Function') + '</div></div>' + (ui.aiStatus === 'ready' ? '<span class="chip chip-emerald">Live</span>' : '<a href="https://supabase.com/dashboard/project/qadvirpbfkrvqrielooo/functions/secrets" target="_blank" rel="noopener" class="btn btn-outline btn-sm">Add Secret</a>') + '</div>' +
        '</section>' +

        '<section class="panel"><div class="panel-header"><h3 class="panel-title">Real-Time Alerts &amp; Auto-Sync</h3><span class="chip ' + (getGoogleState() === 'live' ? 'chip-emerald' : 'chip-teal') + '">' + (getGoogleState() === 'live' ? 'Live' : 'Active') + '</span></div>' +
          '<div class="setting-row"><div><div class="setting-title">Supabase Realtime</div><div class="setting-desc">Instant live sync for meetings, tasks, emails &amp; reminders across tabs.</div></div><button type="button" class="btn btn-outline btn-sm" id="btn-test-notif">Test Alert</button></div>' +
          '<div class="setting-row"><div><div class="setting-title">Automatic Google Sync</div><div class="setting-desc">Silently syncs Google Calendar &amp; Gmail every 3 minutes when connected.</div></div>' + (getGoogleState() === 'live' ? '<button type="button" class="btn btn-primary btn-sm" id="btn-sync-all">Sync All Now</button>' : '<button type="button" class="btn btn-outline btn-sm" id="btn-sync-all">' + (getGoogleState() === 'linked' ? 'Refresh Sync' : 'Connect Google') + '</button>') + '</div>' +
        '</section>' +

        '<section class="panel"><div class="panel-header"><h3 class="panel-title">Workspace Data</h3></div>' +
          '<div class="setting-row"><div><div class="setting-title">Export Workspace JSON</div><div class="setting-desc">Download backup of all Supabase data.</div></div><button type="button" class="btn btn-outline btn-sm" id="btn-export">Export</button></div>' +
          '<div class="setting-row"><div><div class="setting-title">Reset Sample Data</div><div class="setting-desc">Reload starter meetings, Kanban tasks, emails &amp; reminders.</div></div><button type="button" class="btn btn-danger btn-sm" id="btn-reset">Reset</button></div>' +
        '</section>' +
      '</div>';

    var cg = appContent.querySelector('#set-conn-google'); if (cg) cg.addEventListener('click', triggerGoogleConnect);
    var cm = appContent.querySelector('#set-conn-gmail'); if (cm) cm.addEventListener('click', triggerGoogleConnect);
    var dg = appContent.querySelector('#set-disconnect-google');
    if (dg) {
      dg.addEventListener('click', async function () {
        try {
          await Store.disconnectGoogle(state.userId);
          state.profile.googleConnected = false;
          renderSettings();
          showToast('Google account disconnected.', 'success');
        } catch (err) { handleDbError(err); }
      });
    }
    var sc = appContent.querySelector('#set-sync-cal'); if (sc) sc.addEventListener('click', function () { runCalendarSync(sc); });
    var sm = appContent.querySelector('#set-sync-gmail'); if (sm) sm.addEventListener('click', function () { runGmailSync(sm); });
    appContent.querySelector('#profile-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      try {
        state.profile.name = appContent.querySelector('#pf-name').value.trim() || state.profile.name;
        state.profile.email = appContent.querySelector('#pf-email').value.trim() || state.profile.email;
        state.profile.role = appContent.querySelector('#pf-role').value.trim();
        state.preferences.defaultDuration = appContent.querySelector('#pf-dur').value;
        await Store.saveProfile(state.userId, state.profile, state.preferences);
        updateChrome(); showToast('Profile saved!', 'success');
      } catch (err) { handleDbError(err); }
    });
    var testNotifBtn = appContent.querySelector('#btn-test-notif');
    if (testNotifBtn) {
      testNotifBtn.addEventListener('click', function () {
        pushNotification({
          title: 'Real-Time Alert Working!',
          body: 'Live notifications and Supabase Realtime sync are active.',
          category: 'sync',
          targetView: 'overview',
          toast: true,
          desktop: true,
        });
      });
    }
    var syncAllBtn = appContent.querySelector('#btn-sync-all');
    if (syncAllBtn) {
      syncAllBtn.addEventListener('click', async function () {
        if (!hasGoogleToken()) { triggerGoogleConnect(); return; }
        syncAllBtn.disabled = true; syncAllBtn.textContent = 'Syncing...';
        await runAutoBackgroundSync();
        syncAllBtn.disabled = false; syncAllBtn.textContent = 'Sync All Now';
        showToast('Calendar & Gmail auto-sync finished!', 'success');
      });
    }
    appContent.querySelector('#btn-export').addEventListener('click', function () {
      var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob); var a = document.createElement('a'); a.href = url; a.download = 'meetflow-backup.json'; a.click(); URL.revokeObjectURL(url);
    });
    appContent.querySelector('#btn-reset').addEventListener('click', async function () {
      try { state = await Store.resetDemoData(currentUser); ui.selectedEmailId = state.emails.length ? state.emails[0].id : null; updateChrome(); renderView(); showToast('Starter data reloaded!', 'success'); } catch (err) { handleDbError(err); }
    });
  }

  function renderView() {
    switch (ui.view) {
      case 'calendar': renderCalendar(); break;
      case 'meetings': renderMeetings(); break;
      case 'history': renderMeetingHistory(); break;
      case 'inbox': renderInbox(); break;
      case 'tasks': renderTasks(); break;
      case 'reminders': renderReminders(); break;
      case 'assistant': renderAssistant(); break;
      case 'settings': renderSettings(); break;
      default: renderOverview(); break;
    }
  }

  // Chrome events
  document.querySelectorAll('.sidebar-link[data-view], .mobile-tab[data-view]').forEach(function (btn) { btn.addEventListener('click', function () { switchView(btn.getAttribute('data-view')); }); });
  document.getElementById('topbar-menu-btn').addEventListener('click', function () { setSidebarOpen(true); });
  document.getElementById('sidebar-close-btn').addEventListener('click', function () { setSidebarOpen(false); });
  sidebarBackdrop.addEventListener('click', function () { setSidebarOpen(false); });
  document.getElementById('quick-new-meeting-btn').addEventListener('click', function () { openMeetingModal(); });
  document.getElementById('app-modal-close').addEventListener('click', closeModal);
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeModal(); setSidebarOpen(false); } });
  globalSearch.addEventListener('input', function () { ui.search = globalSearch.value; if (['meetings', 'history', 'tasks', 'inbox', 'reminders'].indexOf(ui.view) !== -1) renderView(); });
    document.getElementById('signout-btn').addEventListener('click', async function () {
      if (realtimeChannel) Store.unsubscribeRealtime(realtimeChannel);
      if (alertTimer) window.clearInterval(alertTimer);
      if (autoSyncTimer) window.clearInterval(autoSyncTimer);
      try { await Store.signOut(); } catch (e) { /* ignore */ }
      window.location.href = 'index.html';
    });

    // Notification Bell dropdown events
    if (notifBellBtn && notifPanel) {
      notifBellBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = notifPanel.hidden;
        notifPanel.hidden = !open;
        notifBellBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) renderNotificationsPanel();
      });
      document.addEventListener('click', function (e) {
        if (!notifPanel.hidden && !e.target.closest('#notif-wrap')) {
          notifPanel.hidden = true;
          notifBellBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }
    var markAllBtn = document.getElementById('notif-mark-all');
    if (markAllBtn) {
      markAllBtn.addEventListener('click', async function () {
        state.notifications.forEach(function (n) { n.read = true; });
        renderNotificationsPanel();
        try { await Store.markAllNotificationsRead(state.userId); } catch (e) { /* ignore */ }
      });
    }
    var clearAllBtn = document.getElementById('notif-clear-all');
    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', async function () {
        state.notifications = [];
        renderNotificationsPanel();
        try { await Store.clearNotifications(state.userId); } catch (e) { /* ignore */ }
      });
    }
    var enableDesktopBtn = document.getElementById('notif-enable-desktop');
    if (enableDesktopBtn) {
      enableDesktopBtn.addEventListener('click', async function () {
        if (typeof window.Notification === 'undefined') {
          showToast('Desktop notifications are not supported in this browser.', 'error');
          return;
        }
        var perm = await Notification.requestPermission();
        renderNotificationsPanel();
        if (perm === 'granted') {
          fireDesktopNotification('MeetFlow AI Alerts Enabled', 'You will receive real-time meeting & reminder alerts.');
          showToast('Desktop notifications enabled!', 'success');
        }
      });
    }

  // Boot
  (async function boot() {
    appContent.innerHTML = '<div class="panel empty-state">Connecting to Supabase workspace...</div>';

    // Capture Google OAuth callback errors cleanly if returned in URL hash/query
    var urlErr = new URLSearchParams(window.location.search).get('error_description') ||
      new URLSearchParams((window.location.hash || '').replace(/^#/, '')).get('error_description');
    if (urlErr) {
      showToast('Google sign-in note: ' + decodeURIComponent(urlErr.replace(/\+/g, ' ')), 'error');
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    // Always capture provider_token on OAuth callback / token refresh
    Store.onAuthStateChange(function (event, sess) {
      if (sess && sess.provider_token) {
        Store.captureProviderToken(sess);
        if (state.userId) {
          state.profile.googleConnected = true;
          if (modal.hidden && ['overview', 'calendar', 'inbox', 'settings'].indexOf(ui.view) !== -1) renderView();
        }
      }
    });

    try {
      var session = await Store.getSession();
      if (!session || !session.user) { window.location.href = 'signin.html'; return; }
      currentUser = session.user;
      Store.captureProviderToken(session);
      // Persist any newly captured Google refresh_token & silently renew expired access_token before boot
      await Store.flushPendingRefreshToken();
      await Store.checkGoogleRefreshStatus();
      await Store.ensureGoogleToken();
      state = await Store.loadAll(currentUser);
      ui.selectedEmailId = state.emails.length ? state.emails[0].id : null;
      updateChrome();
      renderNotificationsPanel();
      renderView();
      refreshAiStatus();
      startRealtimeSync();
      startBackgroundAutomation();
    } catch (err) {
      appContent.innerHTML = '<div class="panel empty-state"><strong>Could not load workspace</strong><p style="margin:8px 0 16px;">' + esc((err && err.message) || 'Please sign in again.') + '</p><a href="signin.html" class="btn btn-primary btn-sm">Go to Sign In</a></div>';
    }
  })();
})();
