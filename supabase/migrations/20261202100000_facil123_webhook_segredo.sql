-- Fácil 123 por webhook, etapa 3: leitura do segredo do aviso.
--
-- O segredo do webhook (header X-Facil123-Webhook-Secret) fica no Vault com o nome
-- 'facil123_webhook_secret' e NUNCA no repositório. Ele é criado à parte (não por migration):
--   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'facil123_webhook_secret');
-- Rotação: vault.update_secret(<id>, <novo valor>) e avisar o suporte do Fácil 123.
-- Só a Edge Function facil123-webhook (service_role) lê o valor.
create or replace function public.crm_facil123_webhook_secret()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'facil123_webhook_secret' limit 1;
$$;
revoke all on function public.crm_facil123_webhook_secret() from public, anon, authenticated;
grant execute on function public.crm_facil123_webhook_secret() to service_role;
