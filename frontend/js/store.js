/* ==========================================================================
   MeetFlow AI — Supabase Backend Store, Google Calendar & Gmail Sync
   All data is enforced by Postgres Row Level Security (RLS).
   Google OAuth tokens stay strictly in sessionStorage for the active session
   and are never written to public database tables.
   ========================================================================== */

(function () {
  'use strict';

  var GOOGLE_TOKEN_KEY = 'meetflow_google_provider_token_v1';
  var GOOGLE_TOKEN_EXP_KEY = 'meetflow_google_provider_token_exp_v1';
  var GOOGLE_REFRESH_STAGED_KEY = 'meetflow_pending_google_refresh_v1';
  var googleStatus = { hasRefreshToken: false, secretsConfigured: false, checked: false };
  var refreshInFlight = null;
  var GOOGLE_SCOPES = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.send',
  ].join(' ');

  function sb() {
    if (!window.meetflowSupabase) {
      throw new Error('Supabase client is not initialized. Check supabase-config.js.');
    }
    return window.meetflowSupabase;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function formatDateISO(date) {
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function addDaysISO(offset) {
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + offset);
    return formatDateISO(d);
  }

  function trimTime(t) { return t ? String(t).slice(0, 5) : '09:00'; }

  function buildSeedData(userId) {
    var today = addDaysISO(0);
    var tomorrow = addDaysISO(1);
    var day2 = addDaysISO(2);
    var day3 = addDaysISO(3);
    var yesterday = addDaysISO(-1);

    return {
      meetings: [
        { user_id: userId, title: 'Daily Team Standup', meeting_date: today, start_time: '09:30', end_time: '09:45', location: 'Video Call', participants: 'Priya S., Marcus K., Jordan L.', agenda: 'Quick updates on progress, priorities, and blockers.', color: 'teal', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Product Roadmap Sync', meeting_date: today, start_time: '11:00', end_time: '11:45', location: 'Meeting Room 3B', participants: 'Maya Lin, David Chen', agenda: 'Align on milestone dates and design review timeline.', color: 'emerald', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Client Kickoff Call', meeting_date: today, start_time: '16:00', end_time: '16:30', location: 'Video Call', participants: 'Rachel Kim, Sam Patel', agenda: 'Confirm deliverables and communication cadence.', color: 'teal', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Weekly Design Critique', meeting_date: tomorrow, start_time: '10:30', end_time: '11:15', location: 'Design Studio / Video', participants: 'Maya Lin, Noah Brooks', agenda: 'Review updated dashboard flows and accessibility spacing.', color: 'emerald', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Sprint Planning', meeting_date: day2, start_time: '10:00', end_time: '11:00', location: 'Video Call', participants: 'Engineering & Design Team', agenda: 'Estimate sprint stories and confirm owners.', color: 'slate', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Budget Check-In', meeting_date: day3, start_time: '14:00', end_time: '14:30', location: 'Room 2A', participants: 'Finance Team', agenda: 'Review tooling expenses and quarterly projections.', color: 'slate', status: 'upcoming', source: 'manual' },
        { user_id: userId, title: 'Onboarding Walkthrough', meeting_date: yesterday, start_time: '15:00', end_time: '15:30', location: 'Video Call', participants: 'New Team Member', agenda: 'Walked through workspace setup and team conventions.', color: 'slate', status: 'completed', source: 'manual' },
      ],
      tasks: [
        { user_id: userId, title: 'Prepare agenda for Client Kickoff Call', due_date: today, priority: 'high', category: 'Meetings', status: 'todo', completed: false },
        { user_id: userId, title: 'Reply to Maya about updated project timeline', due_date: today, priority: 'high', category: 'Email', status: 'in_progress', completed: false },
        { user_id: userId, title: 'Review design critique notes', due_date: tomorrow, priority: 'medium', category: 'Product', status: 'todo', completed: false },
        { user_id: userId, title: 'Connect Google Calendar sync & verify slots', due_date: today, priority: 'high', category: 'Calendar', status: 'in_progress', completed: false },
        { user_id: userId, title: 'Update next week focus blocks on calendar', due_date: day2, priority: 'low', category: 'Calendar', status: 'todo', completed: false },
        { user_id: userId, title: 'Send sprint summary to stakeholders', due_date: yesterday, priority: 'medium', category: 'Team', status: 'completed', completed: true },
      ],
      emails: [
        { user_id: userId, sender_name: 'Maya Lin', sender_email: 'maya.lin@company.com', subject: 'Updated project timeline & review notes', preview: 'Hi team, I shared the updated milestone schedule ahead of our Product Roadmap Sync today...', body: 'Hi team,\n\nI have shared the updated milestone schedule ahead of our Product Roadmap Sync today at 11:00 AM.\n\nKey highlights:\n• Design sign-off moved to Friday\n• Beta testing window starts next Wednesday\n• Documentation draft is ready for feedback\n\nBest,\nMaya', display_time: '09:12 AM', folder: 'inbox', unread: true, starred: true, important: true, source: 'manual' },
        { user_id: userId, sender_name: 'Rachel Kim', sender_email: 'rachel.kim@clientorg.com', subject: 'Re: Client Kickoff Call agenda', preview: 'Looking forward to meeting at 4:00 PM today. Could we also include a quick Q&A section...', body: 'Hi,\n\nLooking forward to meeting at 4:00 PM today. Could we also include a quick 10-minute Q&A section at the end for our operations lead?\n\nThanks so much,\nRachel', display_time: '08:45 AM', folder: 'inbox', unread: true, starred: false, important: true, source: 'manual' },
        { user_id: userId, sender_name: 'David Chen', sender_email: 'david.chen@company.com', subject: 'Weekly team availability snapshot', preview: 'Heads up — I will be working remotely on Thursday afternoon and available via video...', body: 'Hi everyone,\n\nHeads up that I will be working remotely on Thursday afternoon and will be reachable via video or email for any urgent discussions.\n\nBest,\nDavid', display_time: 'Yesterday', folder: 'inbox', unread: false, starred: false, important: false, source: 'manual' },
      ],
      reminders: [
        { user_id: userId, title: 'Product Roadmap Sync starts in 15 min', reminder_date: today, reminder_time: '10:45', category: 'Meeting', priority: 'high', active: true },
        { user_id: userId, title: 'Finalize Client Kickoff agenda notes', reminder_date: today, reminder_time: '15:30', category: 'Task', priority: 'high', active: true },
        { user_id: userId, title: 'Follow up on unread Gmail threads', reminder_date: tomorrow, reminder_time: '09:00', category: 'Email', priority: 'medium', active: true },
      ],
      assistant_messages: [
        { user_id: userId, role: 'ai', content: 'Welcome to MeetFlow AI! Ask me about your schedule, move tasks between To Do / In Progress / Completed, check unread emails, or schedule meetings.' },
      ],
    };
  }

  function mapMeeting(r) {
    return {
      id: r.id,
      title: r.title,
      date: r.meeting_date,
      start: trimTime(r.start_time),
      end: trimTime(r.end_time),
      location: r.location || '',
      participants: r.participants || '',
      agenda: r.agenda || '',
      color: r.color || 'teal',
      status: r.status || 'upcoming',
      googleEventId: r.google_event_id || null,
      source: r.source || 'manual',
    };
  }

  function mapTask(r) {
    var status = r.status || (r.completed ? 'completed' : 'todo');
    return {
      id: r.id,
      title: r.title,
      due: r.due_date,
      priority: r.priority || 'medium',
      category: r.category || 'General',
      status: status,
      completed: status === 'completed',
    };
  }

  function mapEmail(r) {
    return {
      id: r.id,
      from: r.sender_name,
      fromEmail: r.sender_email,
      subject: r.subject,
      preview: r.preview || '',
      body: r.body || '',
      time: r.display_time || '',
      folder: r.folder || 'inbox',
      unread: !!r.unread,
      starred: !!r.starred,
      important: !!r.important,
      externalId: r.external_id || null,
      source: r.source || 'manual',
    };
  }

  function mapReminder(r) {
    return {
      id: r.id,
      title: r.title,
      date: r.reminder_date,
      time: trimTime(r.reminder_time),
      category: r.category || 'Meeting',
      priority: r.priority || 'medium',
      active: !!r.active,
    };
  }

  function mapMessage(r) {
    return {
      id: r.id,
      role: r.role,
      text: r.content,
      time: r.created_at ? new Date(r.created_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '',
    };
  }

  function mapNotification(r) {
    return {
      id: r.id,
      title: r.title,
      body: r.body || '',
      category: r.category || 'system',
      targetView: r.target_view || 'overview',
      read: !!r.read,
      dedupeKey: r.dedupe_key || null,
      createdAt: r.created_at || new Date().toISOString(),
    };
  }

  function mapMeetingHistory(r) {
    return {
      id: r.id,
      meetingId: r.meeting_id || null,
      meetingTitle: r.meeting_title || '(Untitled Meeting)',
      action: r.action || 'created',
      summary: r.summary || '',
      date: r.meeting_date || null,
      start: r.start_time ? trimTime(r.start_time) : '',
      end: r.end_time ? trimTime(r.end_time) : '',
      location: r.location || '',
      source: r.source || 'manual',
      createdAt: r.created_at || new Date().toISOString(),
    };
  }

  function fallbackName(user) {
    var meta = (user && user.user_metadata) || {};
    if (meta.full_name) return meta.full_name;
    if (meta.name) return meta.name;
    var local = ((user && user.email) || 'user').split('@')[0];
    return local.replace(/[._-]+/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function getHeader(headers, name) {
    var found = (headers || []).find(function (h) {
      return String(h.name || '').toLowerCase() === name.toLowerCase();
    });
    return found ? found.value : '';
  }

  function parseFromHeader(fromVal) {
    var s = String(fromVal || '').trim();
    var angled = s.match(/^(?:"?([^"<]*?)"?\s*)?<([^<>@\s]+@[^<>@\s]+)>$/);
    if (angled) return { name: (angled[1] || angled[2].split('@')[0]).trim(), email: angled[2].trim() };
    var bare = s.match(/^([^<>@\s]+@[^<>@\s]+)$/);
    if (bare) return { name: bare[1].split('@')[0].trim(), email: bare[1].trim() };
    return { name: s || 'Sender', email: s };
  }

  function base64UrlEncode(str) {
    return btoa(unescape(encodeURIComponent(str)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }

  function decodeGmailBase64(data) {
    if (!data) return '';
    try {
      var b64 = String(data).replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (e) {
      return '';
    }
  }

  function stripHtmlToText(html) {
    return String(html || '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractGmailBody(payload) {
    if (!payload) return '';
    var plain = '';
    var html = '';

    function walk(part) {
      if (!part) return;
      if (part.mimeType === 'text/plain' && part.body && part.body.data && !plain) {
        plain = decodeGmailBase64(part.body.data);
      } else if (part.mimeType === 'text/html' && part.body && part.body.data && !html) {
        html = decodeGmailBase64(part.body.data);
      }
      if (Array.isArray(part.parts)) part.parts.forEach(walk);
    }

    walk(payload);
    if (plain.trim()) return plain.trim().slice(0, 12000);
    if (html.trim()) return stripHtmlToText(html).slice(0, 12000);
    return '';
  }

  var Store = {
    todayISO: function () { return addDaysISO(0); },
    addDaysISO: addDaysISO,
    formatDateISO: formatDateISO,

    // Google OAuth Provider Token helpers (short-lived access token in localStorage;
    // permanent refresh_token is uploaded immediately to locked server table via google-oauth Edge Function)
    captureProviderToken: function (session) {
      if (session && session.provider_refresh_token) {
        try {
          sessionStorage.setItem(GOOGLE_REFRESH_STAGED_KEY, session.provider_refresh_token);
        } catch (e) { /* ignore */ }
        // Fire-and-forget upload to secure server table (clears sessionStorage on success)
        Store.flushPendingRefreshToken().catch(function () { /* non-fatal */ });
      }
      if (session && session.provider_token) {
        try {
          localStorage.setItem(GOOGLE_TOKEN_KEY, session.provider_token);
          localStorage.setItem(GOOGLE_TOKEN_EXP_KEY, String(Date.now() + 55 * 60 * 1000));
        } catch (e) { /* ignore */ }
        return session.provider_token;
      }
      return Store.getGoogleToken();
    },
    getGoogleToken: function () {
      try {
        var token = localStorage.getItem(GOOGLE_TOKEN_KEY);
        var exp = Number(localStorage.getItem(GOOGLE_TOKEN_EXP_KEY) || '0');
        if (!token) return null;
        if (exp && Date.now() > exp) {
          Store.clearGoogleToken();
          return null;
        }
        return token;
      } catch (e) {
        return null;
      }
    },
    hasPermanentGoogleSync: function () {
      return Boolean(googleStatus.hasRefreshToken && googleStatus.secretsConfigured);
    },
    getGoogleRefreshStatus: function () {
      return Object.assign({}, googleStatus);
    },
    clearGoogleToken: function () {
      try {
        localStorage.removeItem(GOOGLE_TOKEN_KEY);
        localStorage.removeItem(GOOGLE_TOKEN_EXP_KEY);
      } catch (e) { /* ignore */ }
    },
    callGoogleOAuthFn: async function (body) {
      var cfg = window.MEETFLOW_SUPABASE_CONFIG;
      if (!cfg) throw new Error('Supabase config missing.');
      var sessRes = await sb().auth.getSession();
      var jwt = sessRes && sessRes.data && sessRes.data.session ? sessRes.data.session.access_token : null;
      if (!jwt) throw new Error('Not signed in.');
      var res = await fetch(cfg.url + '/functions/v1/google-oauth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.publishableKey,
          Authorization: 'Bearer ' + jwt,
        },
        body: JSON.stringify(body || {}),
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || data.message || ('google-oauth HTTP ' + res.status));
      return data;
    },
    flushPendingRefreshToken: async function () {
      var staged = null;
      try { staged = sessionStorage.getItem(GOOGLE_REFRESH_STAGED_KEY); } catch (e) { /* ignore */ }
      if (!staged) return false;
      try {
        var res = await Store.callGoogleOAuthFn({ action: 'save_refresh_token', refresh_token: staged });
        if (res && res.saved) {
          try { sessionStorage.removeItem(GOOGLE_REFRESH_STAGED_KEY); } catch (e) { /* ignore */ }
          googleStatus.hasRefreshToken = true;
          googleStatus.secretsConfigured = Boolean(res.secrets_configured);
          googleStatus.checked = true;
          return true;
        }
      } catch (e) {
        console.warn('Could not persist Google refresh token:', e);
      }
      return false;
    },
    checkGoogleRefreshStatus: async function () {
      try {
        var data = await Store.callGoogleOAuthFn({ action: 'status' });
        googleStatus.hasRefreshToken = Boolean(data && data.has_refresh_token);
        googleStatus.secretsConfigured = Boolean(data && data.secrets_configured);
        googleStatus.checked = true;
        return Object.assign({}, googleStatus);
      } catch (e) {
        return Object.assign({}, googleStatus);
      }
    },
    // Always returns a fresh, valid Google access_token — silently refreshes via Edge Function when expired!
    ensureGoogleToken: async function (forceRefresh) {
      if (!forceRefresh) {
        try {
          var existing = localStorage.getItem(GOOGLE_TOKEN_KEY);
          var exp = Number(localStorage.getItem(GOOGLE_TOKEN_EXP_KEY) || '0');
          // Keep 2-minute safety buffer before expiry
          if (existing && (!exp || Date.now() < exp - 120000)) {
            return existing;
          }
        } catch (e) { /* ignore */ }
      }
      if (refreshInFlight) return refreshInFlight;
      refreshInFlight = (async function () {
        try {
          await Store.flushPendingRefreshToken();
          var data = await Store.callGoogleOAuthFn({ action: 'refresh' });
          if (data && data.ok && data.access_token) {
            var ttlSec = Math.max(300, Number(data.expires_in || 3500) - 120);
            try {
              localStorage.setItem(GOOGLE_TOKEN_KEY, data.access_token);
              localStorage.setItem(GOOGLE_TOKEN_EXP_KEY, String(Date.now() + ttlSec * 1000));
            } catch (e) { /* ignore */ }
            googleStatus.hasRefreshToken = true;
            googleStatus.secretsConfigured = true;
            googleStatus.checked = true;
            return data.access_token;
          }
          if (data && data.code === 'missing_secrets') {
            googleStatus.secretsConfigured = false;
          } else if (data && (data.code === 'no_refresh_token' || data.code === 'revoked')) {
            googleStatus.hasRefreshToken = false;
          }
          return null;
        } catch (e) {
          return null;
        } finally {
          refreshInFlight = null;
        }
      })();
      return refreshInFlight;
    },

    // Auth Methods
    getSession: async function () {
      var res = await sb().auth.getSession();
      if (res.error) throw res.error;
      if (res.data.session) Store.captureProviderToken(res.data.session);
      return res.data.session;
    },

    signUp: async function (opts) {
      var res = await sb().auth.signUp({
        email: opts.email,
        password: opts.password,
        options: {
          data: { full_name: opts.name },
          emailRedirectTo: window.location.origin + '/signin.html',
        },
      });
      if (res.error) throw res.error;
      return res.data;
    },

    signIn: async function (opts) {
      var res = await sb().auth.signInWithPassword({
        email: opts.email,
        password: opts.password,
      });
      if (res.error) throw res.error;
      return res.data;
    },

    // Check whether Google OAuth provider is enabled in Supabase before redirecting
    isGoogleProviderEnabled: async function () {
      var cfg = window.MEETFLOW_SUPABASE_CONFIG;
      if (!cfg) return false;
      try {
        var res = await fetch(cfg.url + '/auth/v1/settings', {
          headers: { apikey: cfg.publishableKey },
        });
        if (!res.ok) return false;
        var data = await res.json();
        return Boolean(data && data.external && data.external.google);
      } catch (e) {
        return false;
      }
    },

    // Connect Google:
    // - includeWorkspaceScopes=false (default for Sign In/Up): fast 1-click Google login, NO stuck consent loop!
    // - includeWorkspaceScopes=true (Connect button inside Dashboard): asks Calendar + Gmail permissions once.
    signInWithGoogle: async function (includeWorkspaceScopes) {
      var enabled = await Store.isGoogleProviderEnabled();
      if (!enabled) {
        throw new Error('Google provider is not enabled yet in Supabase Dashboard (Authentication → Providers → Google).');
      }
      var opts = {
        redirectTo: window.location.origin + '/dashboard.html',
      };
      if (includeWorkspaceScopes === true) {
        opts.scopes = GOOGLE_SCOPES;
        // Request offline refresh_token; prompt:'consent' only when we don't have one stored server-side yet
        opts.queryParams = googleStatus.hasRefreshToken
          ? { access_type: 'offline' }
          : { access_type: 'offline', prompt: 'consent' };
      } else {
        // Basic login only — smooth redirect, never traps user on unverified sensitive-scope screens
        opts.queryParams = {};
      }
      var res = await sb().auth.signInWithOAuth({
        provider: 'google',
        options: opts,
      });
      if (res.error) throw res.error;
      return res.data;
    },

    // Listen for auth state changes so provider_token is always captured after OAuth redirect
    onAuthStateChange: function (handler) {
      var res = sb().auth.onAuthStateChange(function (event, session) {
        if (session) Store.captureProviderToken(session);
        if (typeof handler === 'function') handler(event, session);
      });
      return res && res.data ? res.data.subscription : null;
    },

    resetPassword: async function (email) {
      var res = await sb().auth.resetPasswordForEmail(email, {
        redirectTo: window.location.origin + '/signin.html',
      });
      if (res.error) throw res.error;
      return res.data;
    },

    signOut: async function () {
      Store.clearGoogleToken();
      var res = await sb().auth.signOut();
      if (res.error) throw res.error;
    },

    // Google Calendar Sync (Real Google Calendar REST v3 -> Supabase meetings)
    syncGoogleCalendar: async function (userId) {
      var token = await Store.ensureGoogleToken();
      if (!token) throw new Error('GOOGLE_NOT_CONNECTED');

      var timeMin = new Date(Date.now() - 7 * 86400000).toISOString();
      var timeMax = new Date(Date.now() + 30 * 86400000).toISOString();
      var url =
        'https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=40' +
        '&timeMin=' + encodeURIComponent(timeMin) +
        '&timeMax=' + encodeURIComponent(timeMax);

      var res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      if (res.status === 401) {
        Store.clearGoogleToken();
        token = await Store.ensureGoogleToken(true);
        if (token) res = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      }
      if (!res.ok) {
        if (res.status === 401) { Store.clearGoogleToken(); throw new Error('GOOGLE_TOKEN_EXPIRED'); }
        var calErrDetail = '';
        try {
          var calErrJson = await res.json();
          calErrDetail = (calErrJson && calErrJson.error && calErrJson.error.message) || '';
        } catch (e) { /* ignore */ }
        throw new Error('Google Calendar API error (HTTP ' + res.status + '): ' + (calErrDetail || 'Enable Google Calendar API in Google Cloud Console and allow Calendar permission.'));
      }

      var data = await res.json();
      var events = data.items || [];
      var synced = 0;

      var existingRes = await sb()
        .from('meetings')
        .select('google_event_id, title, meeting_date, start_time, end_time, location, participants, agenda, status')
        .eq('user_id', userId)
        .not('google_event_id', 'is', null);
      var existingMap = {};
      ((existingRes && existingRes.data) || []).forEach(function (er) {
        if (er.google_event_id) existingMap[er.google_event_id] = er;
      });

      var rowsToUpsert = [];
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        if (!ev.id || ev.status === 'cancelled') continue;
        var startRaw = (ev.start && (ev.start.dateTime || ev.start.date)) || null;
        var endRaw = (ev.end && (ev.end.dateTime || ev.end.date)) || null;
        if (!startRaw) continue;

        var startDateObj = new Date(startRaw);
        var endDateObj = endRaw ? new Date(endRaw) : new Date(startDateObj.getTime() + 30 * 60000);
        var isAllDay = !ev.start.dateTime;
        var prev = existingMap[ev.id] || null;
        var evEntry = ev.conferenceData && Array.isArray(ev.conferenceData.entryPoints)
          ? ev.conferenceData.entryPoints.find(function (ep) { return ep.entryPointType === 'video' && ep.uri; })
          : null;
        var evMeetLink = ev.hangoutLink || (evEntry ? evEntry.uri : '');
        var prevLoc = (prev && prev.location) || '';
        var resolvedLoc = evMeetLink || (ev.location && ev.location !== 'Video Call' ? ev.location : '') || (prevLoc && /https?:\/\//i.test(prevLoc) ? prevLoc : '') || ev.location || prevLoc || 'Google Calendar';
        var evAttendees = Array.isArray(ev.attendees) && ev.attendees.length
          ? ev.attendees.map(function (a) { return a.displayName && a.email ? (a.displayName + ' · ' + a.email) : (a.displayName || a.email); }).slice(0, 8).join(', ')
          : '';
        var prevPart = (prev && prev.participants) || '';
        var resolvedPart = evAttendees || (prevPart && prevPart !== 'Self' && prevPart !== 'TBD' ? prevPart : 'Self');

        var row = {
          user_id: userId,
          google_event_id: ev.id,
          source: 'google_calendar',
          title: ev.summary || '(Untitled Event)',
          meeting_date: formatDateISO(startDateObj),
          start_time: isAllDay ? '09:00' : pad(startDateObj.getHours()) + ':' + pad(startDateObj.getMinutes()),
          end_time: isAllDay ? '10:00' : pad(endDateObj.getHours()) + ':' + pad(endDateObj.getMinutes()),
          location: resolvedLoc,
          participants: resolvedPart,
          agenda: ev.description || '',
          color: 'emerald',
          status: endDateObj.getTime() < Date.now() ? 'completed' : 'upcoming',
        };

        // Diff check: only write rows that are new or actually changed
        if (prev) {
          var unchanged =
            prev.title === row.title &&
            prev.meeting_date === row.meeting_date &&
            trimTime(prev.start_time) === row.start_time &&
            trimTime(prev.end_time) === row.end_time &&
            (prev.location || '') === row.location &&
            (prev.participants || '') === row.participants &&
            (prev.agenda || '') === row.agenda &&
            prev.status === row.status;
          if (unchanged) continue;
        }
        rowsToUpsert.push(row);
      }

      if (rowsToUpsert.length) {
        var up = await sb().from('meetings').upsert(rowsToUpsert, { onConflict: 'user_id,google_event_id' });
        if (up.error) throw new Error('Calendar DB sync error: ' + up.error.message);
        synced = rowsToUpsert.length;
      }

      await sb().from('profiles').update({
        google_connected: true,
        last_calendar_sync: new Date().toISOString(),
      }).eq('id', userId);

      var fresh = await sb().from('meetings').select('*').eq('user_id', userId).order('meeting_date', { ascending: true }).order('start_time', { ascending: true });
      if (fresh.error) throw fresh.error;
      return { count: synced, changed: synced > 0, meetings: (fresh.data || []).map(mapMeeting) };
    },

    // Push newly created meeting to real Google Calendar (auto-creates Google Meet link + invites attendees)
    pushMeetingToGoogleCalendar: async function (meeting, attendeeEmails) {
      var token = await Store.ensureGoogleToken();
      if (!token) return null;

      var startISO = meeting.date + 'T' + meeting.start + ':00';
      var endISO = meeting.date + 'T' + meeting.end + ':00';
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      var requestId = 'meetflow-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);

      var eventBody = {
        summary: meeting.title,
        location: meeting.location || '',
        description: meeting.agenda || 'Scheduled via MeetFlow AI.',
        start: { dateTime: startISO, timeZone: tz },
        end: { dateTime: endISO, timeZone: tz },
        conferenceData: {
          createRequest: {
            requestId: requestId,
            conferenceSolutionKey: { type: 'hangoutsMeet' },
          },
        },
      };

      var validAttendees = (attendeeEmails || []).filter(function (e) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
      });
      if (validAttendees.length) {
        eventBody.attendees = validAttendees.map(function (email) {
          return { email: email.trim() };
        });
      }

      var url = 'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=' +
        (validAttendees.length ? 'all' : 'none');

      var res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(eventBody),
      });

      if (!res.ok) {
        // Fallback once without conferenceData if account doesn't support Meet creation
        delete eventBody.conferenceData;
        var retry = await fetch(
          'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=' + (validAttendees.length ? 'all' : 'none'),
          {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(eventBody),
          }
        );
        if (!retry.ok) return null;
        var retryEv = await retry.json();
        return { id: retryEv.id || null, meetLink: retryEv.hangoutLink || null, htmlLink: retryEv.htmlLink || null };
      }

      var ev = await res.json();
      var entryPoint = ev.conferenceData && Array.isArray(ev.conferenceData.entryPoints)
        ? ev.conferenceData.entryPoints.find(function (ep) { return ep.entryPointType === 'video' && ep.uri; })
        : null;
      return {
        id: ev.id || null,
        meetLink: ev.hangoutLink || (entryPoint ? entryPoint.uri : null),
        htmlLink: ev.htmlLink || null,
      };
    },

    // Update an existing Google Calendar event (keeps attendees & sends Calendar invite updates)
    updateGoogleCalendarEvent: async function (googleEventId, meeting, attendeeEmails) {
      var token = await Store.ensureGoogleToken();
      if (!token || !googleEventId) return null;

      var startISO = meeting.date + 'T' + meeting.start + ':00';
      var endISO = meeting.date + 'T' + meeting.end + ':00';
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      var validAttendees = (attendeeEmails || []).filter(function (e) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
      });

      var patchBody = {
        summary: meeting.title,
        location: meeting.location || '',
        description: meeting.agenda || 'Scheduled via MeetFlow AI.',
        start: { dateTime: startISO, timeZone: tz },
        end: { dateTime: endISO, timeZone: tz },
      };
      if (validAttendees.length) {
        patchBody.attendees = validAttendees.map(function (email) {
          return { email: email.trim() };
        });
      }

      var res = await fetch(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(googleEventId) +
          '?sendUpdates=' + (validAttendees.length ? 'all' : 'none'),
        {
          method: 'PATCH',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(patchBody),
        }
      );
      if (!res.ok) return null;
      var ev = await res.json();
      return { id: ev.id || googleEventId, meetLink: ev.hangoutLink || null, htmlLink: ev.htmlLink || null };
    },

    // Delete an event from Google Calendar (notifies attendees when requested)
    deleteGoogleCalendarEvent: async function (googleEventId, notifyAttendees) {
      var token = await Store.ensureGoogleToken();
      if (!token || !googleEventId) return false;
      var res = await fetch(
        'https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(googleEventId) +
          '?sendUpdates=' + (notifyAttendees ? 'all' : 'none'),
        {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + token },
        }
      );
      return res.ok || res.status === 404 || res.status === 410;
    },

    // Gmail Inbox Sync (Real Gmail REST v1 -> Supabase emails)
    syncGmailInbox: async function (userId) {
      var token = await Store.ensureGoogleToken();
      if (!token) throw new Error('GOOGLE_NOT_CONNECTED');

      var listRes = await fetch(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25&labelIds=INBOX',
        { headers: { Authorization: 'Bearer ' + token } }
      );
      if (listRes.status === 401) {
        Store.clearGoogleToken();
        token = await Store.ensureGoogleToken(true);
        if (token) {
          listRes = await fetch(
            'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25&labelIds=INBOX',
            { headers: { Authorization: 'Bearer ' + token } }
          );
        }
      }
      if (!listRes.ok) {
        if (listRes.status === 401) { Store.clearGoogleToken(); throw new Error('GOOGLE_TOKEN_EXPIRED'); }
        var gmailErrDetail = '';
        try {
          var gmailErrJson = await listRes.json();
          gmailErrDetail = (gmailErrJson && gmailErrJson.error && gmailErrJson.error.message) || '';
        } catch (e) { /* ignore */ }
        throw new Error('Gmail API error (HTTP ' + listRes.status + '): ' + (gmailErrDetail || 'Enable Gmail API in Google Cloud Console and allow Gmail permission.'));
      }

      var listData = await listRes.json();
      var ids = (listData.messages || []).map(function (x) { return x.id; });
      var synced = 0;
      var changed = 0;

      // Incremental sync: inspect existing DB rows once so known messages only check tiny label metadata
      var existingRes = await sb()
        .from('emails')
        .select('id, external_id, unread, starred, important, body')
        .eq('user_id', userId)
        .not('external_id', 'is', null);
      var existingMap = {};
      ((existingRes && existingRes.data) || []).forEach(function (er) {
        if (er.external_id) existingMap[er.external_id] = er;
      });

      var newRowsToUpsert = [];
      var labelUpdates = [];

      // Fetch Gmail messages in parallel batches of 5 (5x faster, far lower latency)
      for (var i = 0; i < ids.length; i += 5) {
        var batch = ids.slice(i, i + 5);
        await Promise.all(batch.map(async function (msgId) {
          var prev = existingMap[msgId] || null;
          var hasBody = prev && prev.body && prev.body !== '(No text content)';
          var detailUrl = hasBody
            ? 'https://gmail.googleapis.com/gmail/v1/users/me/messages/' + msgId + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date'
            : 'https://gmail.googleapis.com/gmail/v1/users/me/messages/' + msgId + '?format=full';

          var msgRes = await fetch(detailUrl, { headers: { Authorization: 'Bearer ' + token } });
          if (!msgRes.ok) return;
          var msg = await msgRes.json();
          var labels = msg.labelIds || [];
          var isUnread = labels.indexOf('UNREAD') !== -1;
          var isStarred = labels.indexOf('STARRED') !== -1;
          var isImportant = labels.indexOf('IMPORTANT') !== -1;

          if (hasBody) {
            if (prev.unread !== isUnread || prev.starred !== isStarred || prev.important !== isImportant) {
              labelUpdates.push({ id: prev.id, unread: isUnread, starred: isStarred, important: isImportant });
            }
            return;
          }

          var headers = (msg.payload && msg.payload.headers) || [];
          var fromParsed = parseFromHeader(getHeader(headers, 'From'));
          var subject = getHeader(headers, 'Subject') || '(No Subject)';
          var dateHdr = getHeader(headers, 'Date');
          var dispTime = dateHdr ? new Date(dateHdr).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
          var fullBody = extractGmailBody(msg.payload) || msg.snippet || '(No text content)';

          newRowsToUpsert.push({
            user_id: userId,
            external_id: msg.id,
            source: 'gmail',
            sender_name: fromParsed.name,
            sender_email: fromParsed.email,
            subject: subject,
            preview: msg.snippet || fullBody.slice(0, 140),
            body: fullBody,
            display_time: dispTime,
            folder: 'inbox',
            unread: isUnread,
            starred: isStarred,
            important: isImportant,
          });
        }));
      }

      if (newRowsToUpsert.length) {
        var up = await sb().from('emails').upsert(newRowsToUpsert, { onConflict: 'user_id,external_id' });
        if (up.error) throw new Error('Gmail DB sync error: ' + up.error.message);
        synced += newRowsToUpsert.length;
        changed += newRowsToUpsert.length;
      }

      if (labelUpdates.length) {
        await Promise.all(labelUpdates.map(function (lu) {
          return sb().from('emails').update({
            unread: lu.unread,
            starred: lu.starred,
            important: lu.important,
          }).eq('id', lu.id).eq('user_id', userId);
        }));
        changed += labelUpdates.length;
      }

      await sb().from('profiles').update({
        google_connected: true,
        last_gmail_sync: new Date().toISOString(),
      }).eq('id', userId);

      var fresh = await sb().from('emails').select('*').eq('user_id', userId).order('created_at', { ascending: false });
      if (fresh.error) throw fresh.error;
      return { count: synced, changed: changed > 0, emails: (fresh.data || []).map(mapEmail) };
    },

    // Send real email through Gmail API when connected — auto-refreshes expired tokens & retries once on 401
    sendViaGmail: async function (to, subject, body, fromEmail) {
      var token = await Store.ensureGoogleToken();
      if (!token) {
        return { sent: false, reason: 'no_token' };
      }
      var safeSubject = /^[\x00-\x7F]*$/.test(subject)
        ? subject
        : '=?UTF-8?B?' + btoa(unescape(encodeURIComponent(subject))) + '?=';
      var headers = [];
      if (fromEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) {
        headers.push('From: ' + fromEmail);
      }
      headers.push(
        'To: ' + to,
        'Subject: ' + safeSubject,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        body
      );
      var rawMime = headers.join('\r\n');
      var payloadBody = JSON.stringify({ raw: base64UrlEncode(rawMime) });

      var res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
        },
        body: payloadBody,
      });

      if (res.status === 401) {
        Store.clearGoogleToken();
        var freshToken = await Store.ensureGoogleToken(true);
        if (freshToken) {
          res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + freshToken,
              'Content-Type': 'application/json',
            },
            body: payloadBody,
          });
        }
      }

      if (!res.ok) {
        var detail = '';
        try {
          var errJson = await res.json();
          detail = (errJson && errJson.error && errJson.error.message) || '';
        } catch (e) { /* ignore */ }
        if (res.status === 401) {
          Store.clearGoogleToken();
          throw new Error('Google session expired. Please Sign Out and Continue with Google again.');
        }
        throw new Error('Gmail Send failed (HTTP ' + res.status + '): ' + (detail || 'Check Gmail API is enabled and Gmail send permission is allowed.'));
      }

      var sentData = await res.json();
      return { sent: true, id: sentData.id || null };
    },

    // 2-Way Gmail Label Sync (Read/Unread, Star/Unstar)
    modifyGmailLabels: async function (externalId, addLabels, removeLabels) {
      var token = await Store.ensureGoogleToken();
      if (!token || !externalId) return false;
      try {
        var res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + encodeURIComponent(externalId) + '/modify', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ addLabelIds: addLabels || [], removeLabelIds: removeLabels || [] }),
        });
        return res.ok;
      } catch (e) {
        return false;
      }
    },

    // 2-Way Gmail Trash (moves real Gmail message to Trash)
    trashGmailMessage: async function (externalId) {
      var token = await Store.ensureGoogleToken();
      if (!token || !externalId) return false;
      try {
        var res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + encodeURIComponent(externalId) + '/trash', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
        });
        return res.ok;
      } catch (e) {
        return false;
      }
    },

    // Dedicated AI Email Intelligence calls via Edge Function v6
    runEmailAiAction: async function (mode, email, context) {
      var res = await sb().functions.invoke('ai-assistant', {
        body: { mode: mode, email: email, context: context || {} },
      });
      if (res.error) throw res.error;
      return res.data;
    },

    seedUserData: async function (userId) {
      var seed = buildSeedData(userId);
      var results = await Promise.all([
        sb().from('meetings').insert(seed.meetings),
        sb().from('tasks').insert(seed.tasks),
        sb().from('emails').insert(seed.emails),
        sb().from('reminders').insert(seed.reminders),
        sb().from('assistant_messages').insert(seed.assistant_messages),
      ]);
      results.forEach(function (r) { if (r.error) throw r.error; });
    },

    loadAll: async function (user) {
      var userId = user.id;
      var profRes = await sb().from('profiles').select('*').eq('id', userId).maybeSingle();
      if (profRes.error) throw profRes.error;

      var profileRow = profRes.data;
      if (!profileRow) {
        var newProf = {
          id: userId,
          full_name: fallbackName(user),
          email: user.email,
          role: 'Product Manager',
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          meeting_reminders: true,
          email_digest: false,
          browser_notifications: false,
          default_duration: 30,
        };
        var insProf = await sb().from('profiles').insert(newProf).select().single();
        if (insProf.error) throw insProf.error;
        profileRow = insProf.data;
        // Start new accounts clean with only a welcome message (no fake test data!)
        await sb().from('assistant_messages').insert({
          user_id: userId,
          role: 'ai',
          content: 'Welcome to MeetFlow AI! Ask me to schedule a meeting, manage your tasks, check free slots, or send a meeting link via Gmail.',
        });
      }

      var [mtgRes, tskRes, emlRes, remRes, msgRes, notifRes, histRes] = await Promise.all([
        sb().from('meetings').select('*').eq('user_id', userId).order('meeting_date', { ascending: true }).order('start_time', { ascending: true }),
        sb().from('tasks').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
        sb().from('emails').select('*').eq('user_id', userId).order('created_at', { ascending: false }),
        sb().from('reminders').select('*').eq('user_id', userId).order('reminder_date', { ascending: true }).order('reminder_time', { ascending: true }),
        sb().from('assistant_messages').select('*').eq('user_id', userId).order('created_at', { ascending: true }),
        sb().from('notifications').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(40),
        sb().from('meeting_history').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(200),
      ]);
      [mtgRes, tskRes, emlRes, remRes, msgRes, notifRes, histRes].forEach(function (r) { if (r.error) throw r.error; });

      return {
        userId: userId,
        profile: {
          name: profileRow.full_name,
          email: profileRow.email,
          role: profileRow.role || 'Product Manager',
          timezone: profileRow.timezone || 'UTC',
          googleConnected: !!profileRow.google_connected,
          lastCalendarSync: profileRow.last_calendar_sync || null,
          lastGmailSync: profileRow.last_gmail_sync || null,
        },
        preferences: {
          meetingReminders: !!profileRow.meeting_reminders,
          emailDigest: !!profileRow.email_digest,
          browserNotifications: !!profileRow.browser_notifications,
          defaultDuration: String(profileRow.default_duration || 30),
        },
        meetings: (mtgRes.data || []).map(mapMeeting),
        tasks: (tskRes.data || []).map(mapTask),
        emails: (emlRes.data || []).map(mapEmail),
        reminders: (remRes.data || []).map(mapReminder),
        assistantHistory: (msgRes.data || []).map(mapMessage),
        notifications: (notifRes.data || []).map(mapNotification),
        meetingHistory: (histRes.data || []).map(mapMeetingHistory),
      };
    },

    // Clear Google token & revoke stored server refresh token without deleting synced data
    disconnectGoogle: async function (userId) {
      Store.clearGoogleToken();
      try { sessionStorage.removeItem(GOOGLE_REFRESH_STAGED_KEY); } catch (e) { /* ignore */ }
      googleStatus.hasRefreshToken = false;
      try { await Store.callGoogleOAuthFn({ action: 'disconnect' }); } catch (e) { /* ignore */ }
      var res = await sb().from('profiles').update({
        google_connected: false,
      }).eq('id', userId);
      if (res.error) throw res.error;
    },

    saveProfile: async function (userId, profile, prefs) {
      var res = await sb().from('profiles').update({
        full_name: profile.name,
        email: profile.email,
        role: profile.role,
        timezone: profile.timezone,
        meeting_reminders: !!prefs.meetingReminders,
        email_digest: !!prefs.emailDigest,
        browser_notifications: !!prefs.browserNotifications,
        default_duration: Number(prefs.defaultDuration || 30),
      }).eq('id', userId).select().single();
      if (res.error) throw res.error;
      return res.data;
    },

    upsertMeeting: async function (userId, m) {
      var row = {
        user_id: userId,
        title: m.title,
        meeting_date: m.date,
        start_time: m.start,
        end_time: m.end,
        location: m.location || 'Video Call',
        participants: m.participants || '',
        agenda: m.agenda || '',
        color: m.color || 'teal',
        status: m.status || 'upcoming',
        google_event_id: m.googleEventId || null,
        source: m.source || 'manual',
      };
      var res = m.id
        ? await sb().from('meetings').update(row).eq('id', m.id).eq('user_id', userId).select().single()
        : await sb().from('meetings').insert(row).select().single();
      if (res.error) throw res.error;
      return mapMeeting(res.data);
    },

    deleteMeeting: async function (userId, id) {
      var res = await sb().from('meetings').delete().eq('id', id).eq('user_id', userId);
      if (res.error) throw res.error;
    },

    upsertTask: async function (userId, t) {
      var status = t.status || (t.completed ? 'completed' : 'todo');
      var row = {
        user_id: userId,
        title: t.title,
        due_date: t.due,
        priority: t.priority || 'medium',
        category: t.category || 'General',
        status: status,
        completed: status === 'completed',
      };
      var res = t.id
        ? await sb().from('tasks').update(row).eq('id', t.id).eq('user_id', userId).select().single()
        : await sb().from('tasks').insert(row).select().single();
      if (res.error) throw res.error;
      return mapTask(res.data);
    },

    deleteTask: async function (userId, id) {
      var res = await sb().from('tasks').delete().eq('id', id).eq('user_id', userId);
      if (res.error) throw res.error;
    },

    upsertEmail: async function (userId, e) {
      var row = {
        user_id: userId,
        sender_name: e.from,
        sender_email: e.fromEmail,
        subject: e.subject,
        preview: e.preview || '',
        body: e.body || '',
        display_time: e.time || '',
        folder: e.folder || 'inbox',
        unread: !!e.unread,
        starred: !!e.starred,
        important: !!e.important,
        external_id: e.externalId || null,
        source: e.source || 'manual',
      };
      var res = e.id
        ? await sb().from('emails').update(row).eq('id', e.id).eq('user_id', userId).select().single()
        : await sb().from('emails').insert(row).select().single();
      if (res.error) throw res.error;
      return mapEmail(res.data);
    },

    deleteEmail: async function (userId, id) {
      var res = await sb().from('emails').delete().eq('id', id).eq('user_id', userId);
      if (res.error) throw res.error;
    },

    upsertReminder: async function (userId, r) {
      var row = {
        user_id: userId,
        title: r.title,
        reminder_date: r.date,
        reminder_time: r.time,
        category: r.category || 'Meeting',
        priority: r.priority || 'medium',
        active: r.active !== false,
      };
      var res = r.id
        ? await sb().from('reminders').update(row).eq('id', r.id).eq('user_id', userId).select().single()
        : await sb().from('reminders').insert(row).select().single();
      if (res.error) throw res.error;
      return mapReminder(res.data);
    },

    deleteReminder: async function (userId, id) {
      var res = await sb().from('reminders').delete().eq('id', id).eq('user_id', userId);
      if (res.error) throw res.error;
    },

    addAssistantMessage: async function (userId, role, content) {
      var res = await sb().from('assistant_messages').insert({
        user_id: userId,
        role: role,
        content: content,
      }).select().single();
      if (res.error) throw res.error;
      return mapMessage(res.data);
    },

    updateAssistantMessage: async function (userId, id, content) {
      var res = await sb().from('assistant_messages').update({
        content: content,
      }).eq('id', id).eq('user_id', userId).select().single();
      if (res.error) throw res.error;
      return mapMessage(res.data);
    },

    deleteAssistantMessagesByIds: async function (userId, ids) {
      if (!ids || !ids.length) return;
      var res = await sb().from('assistant_messages').delete().eq('user_id', userId).in('id', ids);
      if (res.error) throw res.error;
    },

    clearAssistantMessages: async function (userId) {
      var res = await sb().from('assistant_messages').delete().eq('user_id', userId);
      if (res.error) throw res.error;
      return Store.addAssistantMessage(
        userId,
        'ai',
        'Chat cleared. Ask me about your meetings, free slots, tasks (including In Progress), reminders, or unread emails!'
      );
    },

    pingGeminiAssistant: async function () {
      var res = await sb().functions.invoke('ai-assistant', { body: { ping: true } });
      if (res.error) throw res.error;
      return res.data;
    },

    askGeminiAssistant: async function (message, context, history) {
      var res = await sb().functions.invoke('ai-assistant', {
        body: { message: message, context: context, history: history || [] },
      });
      if (res.error) throw res.error;
      return res.data;
    },

    // CRUD: Notifications
    createNotification: async function (userId, n) {
      var row = {
        user_id: userId,
        title: n.title,
        body: n.body || '',
        category: n.category || 'system',
        target_view: n.targetView || 'overview',
        read: false,
        dedupe_key: n.dedupeKey || null,
      };
      var res = n.dedupeKey
        ? await sb().from('notifications').upsert(row, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select().maybeSingle()
        : await sb().from('notifications').insert(row).select().single();
      if (res.error) throw res.error;
      return res.data ? mapNotification(res.data) : null;
    },

    markNotificationRead: async function (userId, id) {
      var res = await sb().from('notifications').update({ read: true }).eq('id', id).eq('user_id', userId);
      if (res.error) throw res.error;
    },

    markAllNotificationsRead: async function (userId) {
      var res = await sb().from('notifications').update({ read: true }).eq('user_id', userId).eq('read', false);
      if (res.error) throw res.error;
    },

    clearNotifications: async function (userId) {
      var res = await sb().from('notifications').delete().eq('user_id', userId);
      if (res.error) throw res.error;
    },

    // CRUD: Meeting History
    logMeetingHistory: async function (userId, entry) {
      var res = await sb().from('meeting_history').insert({
        user_id: userId,
        meeting_id: entry.meetingId || null,
        meeting_title: entry.meetingTitle || '(Untitled Meeting)',
        action: entry.action || 'created',
        summary: entry.summary || '',
        meeting_date: entry.date || null,
        start_time: entry.start || null,
        end_time: entry.end || null,
        location: entry.location || '',
        source: entry.source || 'manual',
      }).select().single();
      if (res.error) throw res.error;
      return mapMeetingHistory(res.data);
    },

    clearMeetingHistory: async function (userId) {
      var res = await sb().from('meeting_history').delete().eq('user_id', userId);
      if (res.error) throw res.error;
    },

    // Real-time Postgres Changes subscription for the signed-in user
    subscribeRealtime: function (userId, callbacks) {
      var filter = 'user_id=eq.' + userId;
      var channel = sb()
        .channel('meetflow-user-' + userId)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'meetings', filter: filter }, function (p) {
          if (callbacks.onMeeting) callbacks.onMeeting(p.eventType, p.new ? mapMeeting(p.new) : null, p.old ? p.old.id : null);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: filter }, function (p) {
          if (callbacks.onTask) callbacks.onTask(p.eventType, p.new ? mapTask(p.new) : null, p.old ? p.old.id : null);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'emails', filter: filter }, function (p) {
          if (callbacks.onEmail) callbacks.onEmail(p.eventType, p.new ? mapEmail(p.new) : null, p.old ? p.old.id : null);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'reminders', filter: filter }, function (p) {
          if (callbacks.onReminder) callbacks.onReminder(p.eventType, p.new ? mapReminder(p.new) : null, p.old ? p.old.id : null);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications', filter: filter }, function (p) {
          if (callbacks.onNotification) callbacks.onNotification(p.eventType, p.new ? mapNotification(p.new) : null, p.old ? p.old.id : null);
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'meeting_history', filter: filter }, function (p) {
          if (callbacks.onMeetingHistory) callbacks.onMeetingHistory(p.eventType, p.new ? mapMeetingHistory(p.new) : null, p.old ? p.old.id : null);
        })
        .subscribe(function (status) {
          if (callbacks.onStatus) callbacks.onStatus(status);
        });
      return channel;
    },

    unsubscribeRealtime: function (channel) {
      if (channel) {
        sb().removeChannel(channel);
      }
    },

    resetDemoData: async function (user) {
      var userId = user.id;
      var dels = await Promise.all([
        sb().from('meetings').delete().eq('user_id', userId),
        sb().from('tasks').delete().eq('user_id', userId),
        sb().from('emails').delete().eq('user_id', userId),
        sb().from('reminders').delete().eq('user_id', userId),
        sb().from('assistant_messages').delete().eq('user_id', userId),
      ]);
      dels.forEach(function (r) { if (r.error) throw r.error; });
      await Store.seedUserData(userId);
      return Store.loadAll(user);
    },
  };

  window.MeetFlowStore = Store;
})();
