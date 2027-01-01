# MeetFlow AI — Calendar, Meeting, Email & AI Assistant

A modern, responsive productivity SaaS web application built with **HTML / CSS / Vanilla JS** on the frontend and **Supabase (PostgreSQL 17, Auth, Realtime & TypeScript/Deno Edge Functions)** on the backend.

## Project Structure

```text
MeetFlow AI Assistanent/
├── README.md
├── frontend/
│   ├── index.html                           # Landing Page (Home)
│   ├── signin.html                          # Sign In Page
│   ├── signup.html                          # Create Account Page
│   ├── dashboard.html                       # Full Workspace Dashboard
│   ├── css/
│   │   ├── styles.css                       # Design tokens & Landing Page styles
│   │   └── app.css                          # Auth, Dashboard, Kanban, AI Chat & Mobile styles
│   └── js/
│       ├── script.js                        # Landing Page interactions
│       ├── supabase-config.js               # Supabase client init & OAuth token capture
│       ├── store.js                         # Auth, Postgres CRUD, Google Calendar/Gmail & Realtime
│       ├── auth.js                          # Sign In / Sign Up validation & handlers
│       └── dashboard.js                     # All 8 workspace views, 3-stage alerts & AI Chat UI
└── backend/
    └── supabase/
        ├── schema.sql                       # PostgreSQL tables, indexes, triggers & RLS policies
        └── functions/
            └── ai-assistant/
                └── index.ts                 # Serverless Gemini AI Edge Function (TypeScript / Deno)
```

## Run Locally

Start a static server serving the `frontend/` directory:

```powershell
python -m http.server 8000 --bind 127.0.0.1 --directory frontend
```

Then open in your browser:
- Landing Page: `http://127.0.0.1:8000/index.html`
- Sign In: `http://127.0.0.1:8000/signin.html`
- Sign Up: `http://127.0.0.1:8000/signup.html`
- Dashboard: `http://127.0.0.1:8000/dashboard.html`

## Backend Stack
- **Database:** Supabase PostgreSQL 17 with Row Level Security (`RLS`) on all tables
- **Auth:** Supabase Auth (Email/Password + Google OAuth)
- **Realtime:** Supabase `postgres_changes` across `meetings`, `tasks`, `emails`, `reminders`, and `notifications`
- **AI Endpoint:** Supabase Edge Function (`ai-assistant`, TypeScript on Deno) reading `GEMINI_API_KEY` strictly server-side
- **External APIs:** Google Calendar API v3 (Meet link generation & sync) + Gmail API v1 (inbox sync, confirmations & invite links)

## Key Features
- Responsive Landing Page + Auth + Full Dashboard with **mobile bottom navigation**
- **Smart Calendar** (Month / Week view + Google Calendar sync)
- **Meeting Management** with auto Google Meet link generation & 1-click **Send Link via Gmail**
- **3-Column Kanban Tasks** (`To Do`, `In Progress`, `Completed`) with drag & drop
- **Email Inbox** with Gmail sync, compose/reply, and Create Task from Email
- **3-Stage Automatic Meeting Reminders** (`40 min`, `20 min`, and `5 min` before meeting)
- **Real-Time Notification Bell** + Browser Desktop Alerts + Live Multi-Tab Sync
- **Gemini AI Assistant** with Hinglish/Hindi/English matching, rich markdown formatting, typing indicator, ChatGPT-style inline **Edit / Copy**, and automatic meeting confirmation emails
