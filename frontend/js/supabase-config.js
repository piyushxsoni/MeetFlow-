/* ==========================================================================
   MeetFlow AI — Supabase Client Configuration
   Uses the project's PUBLIC publishable key (safe for browser apps).
   All table access is enforced by Postgres Row Level Security (RLS).
   ========================================================================== */

(function () {
  'use strict';

  var SUPABASE_URL = 'https://qadvirpbfkrvqrielooo.supabase.co';
  var SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_kFeJREAqL-6KeHys3ialYQ_i7sPa02x';

  window.MEETFLOW_SUPABASE_CONFIG = {
    url: SUPABASE_URL,
    publishableKey: SUPABASE_PUBLISHABLE_KEY,
    projectRef: 'qadvirpbfkrvqrielooo',
  };

  // Capture Google OAuth provider_token & provider_refresh_token from URL hash BEFORE Supabase strips it
  try {
    var hash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
    if (hash) {
      var hp = new URLSearchParams(hash);
      var pToken = hp.get('provider_token');
      if (pToken) {
        localStorage.setItem('meetflow_google_provider_token_v1', pToken);
        localStorage.setItem('meetflow_google_provider_token_exp_v1', String(Date.now() + 55 * 60 * 1000));
      }
      var pRefresh = hp.get('provider_refresh_token');
      if (pRefresh) {
        // Staged briefly in sessionStorage until store.js uploads it securely to the server & deletes it
        sessionStorage.setItem('meetflow_pending_google_refresh_v1', pRefresh);
      }
    }
  } catch (e) { /* ignore storage errors */ }

  if (window.supabase && typeof window.supabase.createClient === 'function') {
    window.meetflowSupabase = window.supabase.createClient(
      SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY,
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      }
    );
  } else {
    window.meetflowSupabase = null;
  }
})();
