import { writeFile } from "node:fs/promises";

const supabaseUrl = process.env.SUPABASE_URL ?? "";
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ?? "";

if (Boolean(supabaseUrl) !== Boolean(supabaseAnonKey)) {
  throw new Error("Set both SUPABASE_URL and SUPABASE_ANON_KEY, or leave both unset.");
}

if (supabaseUrl && !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(supabaseUrl)) {
  throw new Error("SUPABASE_URL must be a Supabase HTTPS project URL.");
}

const config = {
  supabaseUrl: supabaseUrl.replace(/\/$/, ""),
  supabaseAnonKey
};

await writeFile(
  new URL("../config.js", import.meta.url),
  `window.APP_CONFIG = ${JSON.stringify(config)};\n`
);
