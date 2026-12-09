# Nexuxappbot

The NEXSUS deal room app and its WhatsApp bot, in one repository.

| Folder | What it is | Runs on |
| --- | --- | --- |
| [`app/`](app) | Deal room web app (static site, no build step) | Vercel + Supabase |
| [`bot/`](bot) | WhatsApp bot server (Node 20+, Green API + Claude API) | Railway |

Each folder is self-contained and has its own README with the full details.

## Deploying from this repository

**App (Vercel):** import this repository, set **Root Directory** to `app`, Framework preset **Other**, no build command.
Put your Supabase project URL and public anon key in `app/config.js`, and run `app/supabase/setup-all.sql` once in the Supabase SQL Editor.

**Bot (Railway):** new service from this repository, set **Root Directory** to `bot`, add a volume mounted at `/data`,
and set the variables listed in `bot/.env.example` in Railway's Variables screen.

## Secrets

This repository is public. Never commit real keys: no `.env` file, no Supabase `service_role` key,
no Green API token, no Claude API key. They belong only in Railway's and Vercel's settings.
