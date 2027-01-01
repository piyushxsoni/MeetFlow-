import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
    },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";

  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing authorization token." }, 401);
  }

  // Verify caller's Supabase JWT using anon client bound to the Authorization header
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return jsonResponse({ error: "Invalid or expired user session." }, 401);
  }
  const userId = userData.user.id;

  // Privileged client scoped strictly to public.google_oauth_tokens (RLS enabled, no public grants) for the verified userId
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  const action = String(payload?.action ?? "").trim();
  const googleClientId = Deno.env.get("GOOGLE_CLIENT_ID") ?? "";
  const googleClientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "";
  const secretsConfigured = Boolean(googleClientId && googleClientSecret);

  if (action === "status") {
    const { data: tok } = await adminClient
      .from("google_oauth_tokens")
      .select("user_id, updated_at")
      .eq("user_id", userId)
      .maybeSingle();

    return jsonResponse({
      ok: true,
      has_refresh_token: Boolean(tok?.user_id),
      secrets_configured: secretsConfigured,
      updated_at: tok?.updated_at ?? null,
    });
  }

  if (action === "save_refresh_token") {
    const refreshToken = String(payload?.refresh_token ?? "").trim();
    if (!refreshToken || refreshToken.length < 10) {
      return jsonResponse({ ok: false, error: "Invalid refresh_token." }, 400);
    }

    const { error: upErr } = await adminClient
      .from("google_oauth_tokens")
      .upsert(
        {
          user_id: userId,
          refresh_token: refreshToken,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      );

    if (upErr) {
      console.error("save_refresh_token error:", upErr.message);
      return jsonResponse({ ok: false, error: "Failed to store Google token." }, 500);
    }

    await adminClient
      .from("profiles")
      .update({ google_connected: true })
      .eq("id", userId);

    return jsonResponse({
      ok: true,
      saved: true,
      secrets_configured: secretsConfigured,
    });
  }

  if (action === "disconnect") {
    await adminClient.from("google_oauth_tokens").delete().eq("user_id", userId);
    await adminClient.from("profiles").update({ google_connected: false }).eq("id", userId);
    return jsonResponse({ ok: true, disconnected: true });
  }

  if (action === "refresh") {
    if (!secretsConfigured) {
      return jsonResponse({
        ok: false,
        code: "missing_secrets",
        message: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured in Supabase Edge Function secrets yet.",
      });
    }

    const { data: tok, error: tokErr } = await adminClient
      .from("google_oauth_tokens")
      .select("refresh_token")
      .eq("user_id", userId)
      .maybeSingle();

    if (tokErr || !tok?.refresh_token) {
      return jsonResponse({
        ok: false,
        code: "no_refresh_token",
        message: "No permanent Google refresh token saved yet. Click Connect Google once.",
      });
    }

    const form = new URLSearchParams({
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: tok.refresh_token,
      grant_type: "refresh_token",
    });

    const gRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });

    const gData = await gRes.json().catch(() => ({}));
    if (!gRes.ok || !gData?.access_token) {
      const errCode = String(gData?.error ?? "");
      console.error("Google token refresh failed:", gRes.status, errCode, gData?.error_description);
      if (errCode === "invalid_grant") {
        // Token revoked or expired — clear dead token so UI prompts reconnect cleanly
        await adminClient.from("google_oauth_tokens").delete().eq("user_id", userId);
        return jsonResponse({
          ok: false,
          code: "revoked",
          message: "Google access was revoked. Please click Connect Google once to re-authorize.",
        });
      }
      return jsonResponse({
        ok: false,
        code: "refresh_failed",
        message: String(gData?.error_description || gData?.error || "Could not refresh Google token."),
      }, 502);
    }

    // If Google rotated the refresh_token, persist the new one
    if (typeof gData.refresh_token === "string" && gData.refresh_token.length > 10) {
      await adminClient
        .from("google_oauth_tokens")
        .upsert(
          {
            user_id: userId,
            refresh_token: gData.refresh_token,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id" }
        );
    }

    return jsonResponse({
      ok: true,
      access_token: gData.access_token,
      expires_in: Number(gData.expires_in ?? 3500),
    });
  }

  return jsonResponse({ error: `Unknown action: ${action}` }, 400);
});
