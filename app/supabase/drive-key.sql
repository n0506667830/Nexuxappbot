-- Key for the Google Drive script: made here, kept in the vault, never shown. The Apps Script gets only its SHA-256.
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'drive_script_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'drive_script_key', 'App to Google Drive script');
  end if;
end $$;
create or replace function public.drive_cfg() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('url', max(decrypted_secret) filter (where name = 'drive_script_url'), 'key', max(decrypted_secret) filter (where name = 'drive_script_key')) from vault.decrypted_secrets
$$;
revoke all on function public.drive_cfg() from public, anon, authenticated;
grant execute on function public.drive_cfg() to service_role;
-- fingerprint for the script:  select encode(extensions.digest(public.drive_cfg()->>'key', 'sha256'), 'hex');
-- script address, once:        select vault.create_secret('https://script.google.com/macros/s/.../exec', 'drive_script_url');
