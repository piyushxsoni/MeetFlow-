import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MODEL_CHAIN = [
  "gemini-2.5-flash",
  "gemini-flash-latest",
  "gemini-2.0-flash",
];

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
    },
  });
}

function extractJson(raw: string): Record<string, unknown> {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { reply: "I could not generate a response right now.", action: null };
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(unfenced);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Plain text fallback
  }
  return { reply: trimmed, action: null };
}

async function callGemini(apiKey: string, systemPrompt: string, contents: unknown[], temperature = 0.4) {
  let lastStatus = 502;
  let lastDetail = "No response from Gemini API.";

  for (const model of MODEL_CHAIN) {
    try {
      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: {
              temperature,
              responseMimeType: "application/json",
            },
          }),
        }
      );

      if (!geminiRes.ok) {
        lastStatus = geminiRes.status;
        lastDetail = (await geminiRes.text()).slice(0, 240);
        console.error(`Gemini model ${model} error:`, geminiRes.status, lastDetail);
        if (geminiRes.status === 401 || geminiRes.status === 403) {
          return {
            ok: false,
            status: 502,
            error: "Gemini API key was rejected (invalid or expired). Please rotate your GEMINI_API_KEY in Supabase secrets.",
            code: "invalid_key",
          };
        }
        continue;
      }

      const data = await geminiRes.json();
      const rawText =
        data?.candidates?.[0]?.content?.parts?.[0]?.text ??
        '{"reply":"I could not generate a response right now.","action":null}';

      return { ok: true, model, parsed: extractJson(rawText) };
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
      console.error(`Gemini fetch failed (${model}):`, lastDetail);
    }
  }

  return {
    ok: false,
    status: 502,
    error: `Gemini API failed (HTTP ${lastStatus}): ${lastDetail}`,
    code: lastStatus === 429 ? "quota_exceeded" : "upstream_error",
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  if (payload?.ping === true) {
    return jsonResponse({
      ok: Boolean(apiKey),
      hasSecret: Boolean(apiKey),
      code: apiKey ? "ready" : "missing_secret",
      models: MODEL_CHAIN,
    });
  }

  if (!apiKey) {
    return jsonResponse(
      {
        error: "GEMINI_API_KEY secret is not configured in Supabase Edge Function secrets.",
        code: "missing_secret",
      },
      503
    );
  }

  const mode = String(payload?.mode ?? "chat");
  const context = (payload?.context ?? {}) as Record<string, unknown>;

  // ------------------------------------------------------------------
  // Dedicated AI Email Intelligence Modes
  // ------------------------------------------------------------------
  if (mode.startsWith("email_")) {
    const email = (payload?.email ?? {}) as Record<string, unknown>;
    const emailText = [
      `From: ${String(email.from ?? "")} <${String(email.fromEmail ?? "")}>`,
      `Subject: ${String(email.subject ?? "")}`,
      `Date/Time: ${String(email.time ?? "")}`,
      `Body:\n${String(email.body ?? email.preview ?? "").slice(0, 6000)}`,
    ].join("\n");

    let prompt = "";
    if (mode === "email_summarize") {
      prompt = [
        "Summarize this email cleanly for a busy professional in 2 to 4 crisp bullet points.",
        "Highlight any deadlines, meeting times, links, or action requested.",
        'Respond strictly as JSON: {"summary":"markdown bullet string (use - bullets and **bold**)"}',
      ].join("\n");
    } else if (mode === "email_reply") {
      prompt = [
        "Draft a polite, concise, natural reply to this email from the user's perspective.",
        `Sign off as "${String(context.userName ?? "Best regards")}". Do not invent facts or dates not in the email.`,
        'Respond strictly as JSON: {"subject":"Re: ...","body":"plain text email reply"}',
      ].join("\n");
    } else if (mode === "email_schedule") {
      prompt = [
        "Extract the most likely meeting details from this email so the user can schedule it in one click.",
        `Today ISO date is ${String(context.today ?? "unknown")}. Default to tomorrow 10:00-10:30 if no exact date/time is mentioned.`,
        'Respond strictly as JSON: {"title":"string","date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","location":"string","participants":"email address(es)","agenda":"short 1-sentence summary"}',
      ].join("\n");
    } else if (mode === "email_tasks") {
      prompt = [
        "Extract concrete, actionable to-do tasks from this email (max 5). If there are none, return an empty array.",
        `Today ISO date is ${String(context.today ?? "unknown")}.`,
        'Respond strictly as JSON: {"tasks":[{"title":"string","due":"YYYY-MM-DD","priority":"high|medium|low","category":"Email"}]}',
      ].join("\n");
    } else {
      return jsonResponse({ error: `Unknown email mode: ${mode}` }, 400);
    }

    const res = await callGemini(apiKey, prompt, [{ role: "user", parts: [{ text: emailText }] }], 0.3);
    if (!res.ok) return jsonResponse({ error: res.error, code: res.code }, res.status);
    return jsonResponse({ ...res.parsed, model: res.model, source: "gemini" });
  }

  // ------------------------------------------------------------------
  // Default Conversational AI Assistant Mode
  // ------------------------------------------------------------------
  const message = String(payload?.message ?? "").trim();
  const history = Array.isArray(payload?.history) ? payload.history : [];

  if (!message) {
    return jsonResponse({ error: "Message is required." }, 400);
  }

  const systemPrompt = [
    "You are MeetFlow AI, a sharp, warm, executive-grade AI productivity assistant for Calendar, Meetings, Gmail, Tasks, and Reminders.",
    "",
    "COMMUNICATION STYLE (VERY IMPORTANT):",
    "- Mirror the user's language naturally: if they write in Hinglish, reply in crisp, friendly Hinglish; if Hindi, reply in Hindi; if English, reply in clear, concise English.",
    "- Be genuinely helpful, structured, and scannable — use **bold** for meeting titles, times, priorities, and key takeaways; use short bullet points (`- ...`) for lists; avoid long walls of text.",
    "- Always reason using the current date, local time, and timezone provided below (distinguish past meetings vs upcoming ones, highlight conflicts or tight back-to-back slots).",
    "- Give smart, proactive suggestions at the end when useful (e.g., offering to draft a prep task, find a backup slot, or send the meeting link via Gmail).",
    "- Never invent meetings, tasks, emails, or Meet links that are not in the snapshot. If a section is empty, say so clearly and helpfully.",
    "- For general productivity, writing, planning, email drafting, or brainstorming questions, give thoughtful, practical answers — don't sound robotic!",
    "",
    "WORKSPACE ACTIONS (return ONE action in `action` ONLY when the user clearly asks to perform it, otherwise `null`):",
    '- Add task: {"type":"add_task","title":"string","due":"YYYY-MM-DD","priority":"high|medium|low","category":"string","status":"todo|in_progress"}',
    '- Move/update task status: {"type":"update_task_status","taskTitle":"string","status":"todo|in_progress|completed"}',
    '- Schedule meeting (auto-saves to Calendar, generates Google Meet link if connected, emails confirmation to user, and invites any attendees): {"type":"schedule_meeting","title":"string","date":"YYYY-MM-DD","start":"HH:MM","end":"HH:MM","location":"string","attendees":["email@example.com"]}',
    '- Send meeting link via Gmail: {"type":"email_meeting_invite","meetingTitle":"string","to":"email@example.com"}',
    "",
    'Respond strictly as valid JSON: {"reply":"string (supports clean markdown: **bold**, *italic*, `code`, bullet lists)","action":null | <action object>}',
    "",
    `User name: ${String(context.userName ?? "User")}`,
    `Current local date: ${String(context.today ?? "unknown")} (${String(context.weekday ?? "")})`,
    `Current local time: ${String(context.nowTime ?? "")} | Timezone: ${String(context.timezone ?? "UTC")}`,
    `Workspace snapshot: ${JSON.stringify({
      meetings: Array.isArray(context.meetings) ? context.meetings.slice(0, 30) : [],
      tasks: Array.isArray(context.tasks) ? context.tasks.slice(0, 30) : [],
      unreadEmails: Array.isArray(context.unreadEmails) ? context.unreadEmails.slice(0, 15) : [],
      reminders: Array.isArray(context.reminders) ? context.reminders.slice(0, 15) : [],
    })}`,
  ].join("\n");

  const contents = [
    ...history.slice(-10).map((h: Record<string, unknown>) => ({
      role: h.role === "user" ? "user" : "model",
      parts: [{ text: String(h.text ?? "") }],
    })),
    { role: "user", parts: [{ text: message }] },
  ];

  const chatRes = await callGemini(apiKey, systemPrompt, contents, 0.45);
  if (!chatRes.ok) return jsonResponse({ error: chatRes.error, code: chatRes.code }, chatRes.status);

  return jsonResponse({
    reply: (typeof chatRes.parsed.reply === "string" && chatRes.parsed.reply) || "Done.",
    action: chatRes.parsed.action ?? null,
    model: chatRes.model,
    source: "gemini",
  });
});
