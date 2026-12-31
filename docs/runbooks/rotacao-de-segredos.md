# Trocar segredos

Para quem opera o QuadraAI. Use em trocas periódicas ou quando um segredo pode ter vazado.

## Chave que assina os acessos (JWT)

Os acessos valem 10 minutos. Aceitar a chave antiga durante a troca evita derrubar quem está usando.

1. Gere a chave nova e a versão pública da **atual**:

   ```sh
   openssl genpkey -algorithm ed25519 | base64 -w0                                   # nova
   printf %s "$JWT_ATUAL_B64" | base64 -d | openssl pkey -pubout | base64 -w0        # pública da atual
   ```

2. Na API, defina de uma vez só e reinicie:
   - `QUADRAAI_JWT_PRIVATE_KEY_B64`: a chave nova;
   - `QUADRAAI_JWT_KID`: um nome novo, como `k2`;
   - `QUADRAAI_JWT_PREVIOUS_PUBLIC_KEYS`: `{"k1": "<pública da atual>"}`.
3. Depois de 15 minutos, volte `QUADRAAI_JWT_PREVIOUS_PUBLIC_KEYS` para `{}` e reinicie.

**Se a chave vazou, pule a etapa de convivência:** deixe `{}` desde o início. As pessoas não percebem, porque o painel renova o acesso com o cookie.

## Chave que cifra dados (segundo fator e links de e-mail)

`QUADRAAI_DATA_ENCRYPTION_KEYS` aceita várias chaves separadas por vírgula. A primeira cifra. Todas decifram.

1. Gere a nova: `openssl rand 32 | base64 | tr '+/' '-_'`.
2. Coloque a nova **antes** da atual e reinicie a API e o worker.
3. Mantenha a antiga. O segredo do segundo fator dos Super Admins continua cifrado com ela até ser recadastrado, e retirá-la bloquearia o acesso deles.

## Senha de um papel do banco

1. `ALTER ROLE app_api PASSWORD '…'` com o usuário administrador.
2. Atualize a URL correspondente e reinicie. Conexões abertas continuam até cair, então faça as duas etapas em seguida.

## Uma conta foi invadida

Peça à pessoa para usar "Esqueci a senha". Trocar a senha encerra todas as sessões dela.
