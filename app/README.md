# Nexsus Business World (deal room) on Vercel + Supabase

Static site. No build step on Vercel (Framework preset: Other, output: repository root).

- `index.html` is generated from the Claude artifact source by `build.py` (run it in the project folder, then copy here).
- `shim.js` provides the app's data, sign-in, file and download functions on Supabase. `sw.js` serves uploaded files at `/_blob/<id>`.
- `config.js` holds the Supabase project URL and the public anon key. Never put the service_role key in this repository.
- `supabase/setup-all.sql`: run once in the Supabase SQL Editor (tables, permissions, storage bucket, realtime).

First person to sign up becomes the owner. Everyone else joins with an invite link from the owner's "משתמשים" panel.
