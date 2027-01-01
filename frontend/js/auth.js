/* ==========================================================================
   MeetFlow AI — Sign In & Sign Up Controller (Real Supabase Auth)
   ========================================================================== */

(function () {
  'use strict';

  var Store = window.MeetFlowStore;
  var banner = document.getElementById('auth-banner');

  function showBanner(type, message) {
    if (!banner) return;
    banner.className = 'auth-banner' + (type === 'error' ? ' banner-error' : type === 'success' ? ' banner-success' : '');
    banner.textContent = message;
    banner.hidden = false;
  }

  function clearBanner() {
    if (banner) banner.hidden = true;
  }

  function setError(input, errorId, message) {
    var el = document.getElementById(errorId);
    if (input) input.classList.add('is-invalid');
    if (el) {
      el.textContent = message;
      el.hidden = false;
    }
  }

  function clearError(input, errorId) {
    var el = document.getElementById(errorId);
    if (input) input.classList.remove('is-invalid');
    if (el) {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }

  function friendlyAuthError(err) {
    var msg = (err && err.message) ? err.message : String(err || 'Authentication failed.');
    if (/invalid login credentials/i.test(msg)) {
      return 'Incorrect email or password. If you are new, please create an account first.';
    }
    if (/email not confirmed/i.test(msg)) {
      return 'Please confirm your email address from your inbox before signing in.';
    }
    if (/user already registered/i.test(msg)) {
      return 'An account with this email already exists. Please sign in instead.';
    }
    if (/provider is not enabled/i.test(msg)) {
      return 'Google OAuth is not enabled yet in your Supabase Auth settings. Use email/password for now.';
    }
    return msg;
  }

  // Redirect already signed-in users directly to the Dashboard
  (async function checkExistingSession() {
    try {
      var session = await Store.getSession();
      if (session && session.user) {
        window.location.href = 'dashboard.html';
      }
    } catch (e) { /* ignore on auth screens */ }
  })();

  // Password visibility toggles
  document.querySelectorAll('[data-toggle-password]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.getElementById(btn.getAttribute('data-toggle-password'));
      if (!target) return;
      var show = target.type === 'password';
      target.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      var openIcon = btn.querySelector('.eye-open');
      var closedIcon = btn.querySelector('.eye-closed');
      if (openIcon) openIcon.hidden = show;
      if (closedIcon) closedIcon.hidden = !show;
    });
  });

  // Google OAuth Sign In / Sign Up (fast basic login — avoids consent loop!)
  var googleBtn = document.getElementById('google-auth-btn');
  if (googleBtn) {
    googleBtn.addEventListener('click', async function () {
      clearBanner();
      try {
        await Store.signInWithGoogle(false);
      } catch (err) {
        showBanner('error', friendlyAuthError(err));
      }
    });
  }

  // ------------------------------------------------------------------------
  // Sign In Form (Supabase Auth signInWithPassword)
  // ------------------------------------------------------------------------
  var signinForm = document.getElementById('signin-form');
  if (signinForm) {
    var siEmail = document.getElementById('signin-email');
    var siPassword = document.getElementById('signin-password');
    var siBtn = document.getElementById('signin-submit');
    var siSpinner = document.getElementById('signin-spinner');
    var siText = document.getElementById('signin-btn-text');

    siEmail.addEventListener('input', function () { clearError(siEmail, 'signin-email-error'); });
    siPassword.addEventListener('input', function () { clearError(siPassword, 'signin-password-error'); });

    signinForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearBanner();
      var valid = true;
      var emailVal = siEmail.value.trim();
      var passVal = siPassword.value;

      if (!emailVal) {
        setError(siEmail, 'signin-email-error', 'Please enter your email address.');
        valid = false;
      } else if (!isValidEmail(emailVal)) {
        setError(siEmail, 'signin-email-error', 'Please enter a valid email address.');
        valid = false;
      }

      if (!passVal) {
        setError(siPassword, 'signin-password-error', 'Please enter your password.');
        valid = false;
      }

      if (!valid) {
        showBanner('error', 'Please fix the highlighted fields and try again.');
        return;
      }

      siBtn.disabled = true;
      siSpinner.hidden = false;
      siText.textContent = 'Signing in...';

      try {
        var data = await Store.signIn({ email: emailVal, password: passVal });
        if (data && data.session) {
          showBanner('success', 'Signed in! Redirecting to your workspace...');
          window.location.href = 'dashboard.html';
        } else {
          showBanner('error', 'Could not establish session. Please try again.');
        }
      } catch (err) {
        showBanner('error', friendlyAuthError(err));
      } finally {
        siBtn.disabled = false;
        siSpinner.hidden = true;
        siText.textContent = 'Sign In';
      }
    });

    // Forgot Password Modal (Supabase resetPasswordForEmail)
    var forgotBtn = document.getElementById('forgot-password-btn');
    var forgotModal = document.getElementById('forgot-modal');
    var forgotClose = document.getElementById('forgot-close');
    var forgotCancel = document.getElementById('forgot-cancel');
    var forgotForm = document.getElementById('forgot-form');
    var resetEmail = document.getElementById('reset-email');

    function closeForgot() {
      if (forgotModal) forgotModal.hidden = true;
    }

    if (forgotBtn && forgotModal) {
      forgotBtn.addEventListener('click', function () {
        if (resetEmail && siEmail.value) resetEmail.value = siEmail.value;
        forgotModal.hidden = false;
      });
    }
    if (forgotClose) forgotClose.addEventListener('click', closeForgot);
    if (forgotCancel) forgotCancel.addEventListener('click', closeForgot);
    if (forgotModal) {
      forgotModal.addEventListener('click', function (e) {
        if (e.target === forgotModal) closeForgot();
      });
    }
    if (forgotForm) {
      forgotForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var emailToReset = (resetEmail.value || '').trim();
        if (!isValidEmail(emailToReset)) {
          showBanner('error', 'Please enter a valid email address to reset your password.');
          closeForgot();
          return;
        }
        try {
          await Store.resetPassword(emailToReset);
          closeForgot();
          showBanner('success', 'Password reset email sent to ' + emailToReset + '. Check your inbox.');
        } catch (err) {
          closeForgot();
          showBanner('error', friendlyAuthError(err));
        }
      });
    }
  }

  // ------------------------------------------------------------------------
  // Sign Up Form (Supabase Auth signUp)
  // ------------------------------------------------------------------------
  var signupForm = document.getElementById('signup-form');
  if (signupForm) {
    var suName = document.getElementById('signup-name');
    var suEmail = document.getElementById('signup-email');
    var suPass = document.getElementById('signup-password');
    var suConfirm = document.getElementById('signup-confirm');
    var suTerms = document.getElementById('signup-terms');
    var suBtn = document.getElementById('signup-submit');
    var suSpinner = document.getElementById('signup-spinner');
    var suText = document.getElementById('signup-btn-text');

    var strengthMeter = document.getElementById('strength-meter');
    var strengthLabel = document.getElementById('strength-label');
    var strengthBars = strengthMeter ? Array.prototype.slice.call(strengthMeter.querySelectorAll('.strength-bar')) : [];

    suName.addEventListener('input', function () { clearError(suName, 'signup-name-error'); });
    suEmail.addEventListener('input', function () { clearError(suEmail, 'signup-email-error'); });
    suConfirm.addEventListener('input', function () { clearError(suConfirm, 'signup-confirm-error'); });
    suTerms.addEventListener('change', function () { clearError(null, 'signup-terms-error'); });

    suPass.addEventListener('input', function () {
      clearError(suPass, 'signup-password-error');
      var val = suPass.value;
      if (!strengthMeter) return;
      if (!val) {
        strengthMeter.hidden = true;
        return;
      }
      strengthMeter.hidden = false;
      var score = 0;
      if (val.length >= 6) score += 1;
      if (val.length >= 10) score += 1;
      if (/[A-Z]/.test(val) && /[0-9]/.test(val)) score += 1;
      if (/[^A-Za-z0-9]/.test(val)) score += 1;

      var cls = score <= 1 ? 's-weak' : score === 2 ? 's-fair' : score === 3 ? 's-good' : 's-strong';
      var lbl = score <= 1 ? 'Weak password' : score === 2 ? 'Fair password' : score === 3 ? 'Good password' : 'Strong password';

      strengthBars.forEach(function (bar, idx) {
        bar.className = 'strength-bar' + (idx < score ? ' ' + cls : '');
      });
      strengthLabel.textContent = lbl;
    });

    signupForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      clearBanner();
      var valid = true;

      var nameVal = suName.value.trim();
      var emailVal = suEmail.value.trim();
      var passVal = suPass.value;
      var confirmVal = suConfirm.value;

      if (nameVal.length < 2) {
        setError(suName, 'signup-name-error', 'Please enter your full name.');
        valid = false;
      }

      if (!emailVal || !isValidEmail(emailVal)) {
        setError(suEmail, 'signup-email-error', 'Please enter a valid work email.');
        valid = false;
      }

      if (passVal.length < 6) {
        setError(suPass, 'signup-password-error', 'Password must be at least 6 characters.');
        valid = false;
      }

      if (confirmVal !== passVal) {
        setError(suConfirm, 'signup-confirm-error', 'Passwords do not match.');
        valid = false;
      }

      if (!suTerms.checked) {
        setError(null, 'signup-terms-error', 'Please accept the terms to continue.');
        valid = false;
      }

      if (!valid) {
        showBanner('error', 'Please check the highlighted fields and try again.');
        return;
      }

      suBtn.disabled = true;
      suSpinner.hidden = false;
      suText.textContent = 'Creating account...';

      try {
        var data = await Store.signUp({ name: nameVal, email: emailVal, password: passVal });
        if (data && data.session) {
          showBanner('success', 'Account created! Redirecting to your workspace...');
          window.location.href = 'dashboard.html';
        } else {
          showBanner(
            'success',
            'Account created! Please check your email inbox to confirm your account, then sign in.'
          );
          signupForm.reset();
          if (strengthMeter) strengthMeter.hidden = true;
        }
      } catch (err) {
        showBanner('error', friendlyAuthError(err));
      } finally {
        suBtn.disabled = false;
        suSpinner.hidden = true;
        suText.textContent = 'Create Account';
      }
    });
  }
})();
