-- Identidades externas removidas pelo administrador; impede reimportação da mesma pesagem.
CREATE TABLE IF NOT EXISTS public.avn_pesagens_excluidas (
 usuario_id BIGINT NOT NULL REFERENCES public.avn_usuario(id) ON DELETE CASCADE,
 metrica_id BIGINT NOT NULL REFERENCES public.avn_metricas(id),
 origem VARCHAR(40) NOT NULL,
 aplicativo_origem VARCHAR(160) NOT NULL,
 registro_externo_id VARCHAR(240) NOT NULL,
 excluido_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY (usuario_id,metrica_id,origem,aplicativo_origem,registro_externo_id)
);
