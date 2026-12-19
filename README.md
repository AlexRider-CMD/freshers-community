# Orbit — Freshers Community

A mobile-friendly community app for freshers to share opportunities, projects, and ideas. The frontend is a static site; Supabase provides authentication, Postgres, storage, and realtime.

## Run locally

1. Create a Supabase project and run [`supabase.sql`](./supabase.sql) in its SQL editor.
2. Copy `config.js.example` to `config.js`, then set the Supabase project URL and **publishable/anon key**. Never use a service-role key in the browser.
3. Serve this directory with any static web server and open its local URL. Google sign-in also requires the local URL in Supabase Auth's allowed redirect URLs.

## Deploy to Vercel

Import this public GitHub repository into Vercel. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` as project environment variables, use `npm run build` as the build command, and `.` as the output directory. Set the same values for each deployment environment. The build writes the public browser config; the anon key is designed for browser use and database access is restricted by RLS.

In Supabase Auth, configure the site URL and redirect URLs for the Vercel domain, and add Google OAuth credentials in the Supabase dashboard. To designate an admin, update that user's role in `public.profiles` using the Supabase SQL editor. Never expose a database password or service-role key.

## Security notes

- Every application table has row-level security enabled. The SQL migration creates owner/admin policies and a private admin-message inbox.
- The initial admin is assigned only through the Supabase dashboard/SQL editor. Authenticated users cannot grant themselves a role.
- Storage buckets enforce owner-folder writes. Profile photos are resized, converted to WebP/JPEG, and capped at 400×400 and 100 KB in the browser.
- Configure Supabase Auth's email confirmation, Google OAuth, allowed redirects, and any production-specific rate limits before launch.
A community app for freshers to share opportunities, projects, and discussions.
