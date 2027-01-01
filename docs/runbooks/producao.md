# Produção

Para quem opera o QuadraAI. Use esta página para instalar o servidor, trocar a versão, voltar atrás e resolver problemas.

Os arquivos ficam em `infrastructure/production`. Os comandos desta página rodam nessa pasta.

## Como funciona

- Um servidor roda tudo em contêineres: Nginx, página pública, API, worker e certificados.
- As imagens são feitas pelo GitHub e têm o **hash do commit** como nome. Voltar uma versão é usar a imagem anterior.
- O banco, os arquivos (S3) e o e-mail são serviços de fora. O banco também pode ficar no servidor: veja [Backup](backup.md).
- Só as portas 80 e 443 ficam abertas. Todo HTTP vira HTTPS.
- A senha do dono das tabelas só entra no trabalho de atualização do banco. A API e o worker nunca a recebem.

## O que contratar

| Serviço        | O que precisa aceitar                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Servidor       | Linux de 64 bits (amd64), 4 GB de memória ou mais, 2 IPs públicos IPv4. De preferência no Brasil                          |
| PostgreSQL 18  | TLS, criação de papéis, extensões `btree_gist` e `unaccent`, conexão direta (sem pooler) e 100 conexões                  |
| Armazenamento  | API do S3, endereço no formato `https://servidor/bucket`, CORS por bucket, leitura pública pelo mesmo endereço da API S3 e `Content-Length` na assinatura |
| E-mail         | SMTP com STARTTLS na porta 587, com usuário e senha                                                                      |
| DNS do domínio | Um provedor com API, da [lista do lego](https://go-acme.github.io/lego/dns/)                                             |

O Cloudflare R2 não serve hoje: a API S3 dele não permite leitura pública.

## Registros de DNS

Troque os valores entre `< >`.

| Nome                              | Tipo        | Valor                                       | Para quê                          |
| --------------------------------- | ----------- | ------------------------------------------- | --------------------------------- |
| `quadraai.com.br`                 | A           | `<IP do servidor>`                          | Domínio principal                 |
| `*.quadraai.com.br`               | A           | `<IP do servidor>`                          | Páginas das arenas                |
| `app.quadraai.com.br`             | A           | `<IP do servidor>`                          | Painel                            |
| `media.quadraai.com.br`           | A           | `<IP do servidor>`                          | Imagens                           |
| `dominios.quadraai.com.br`        | A           | `<IP reservado>`                            | Domínios próprios das arenas      |
| `quadraai.com.br`                 | CAA         | `0 issue "letsencrypt.org"`                 | Só a Let's Encrypt emite          |
| `quadraai.com.br`                 | TXT (SPF)   | `v=spf1 <include do provedor de e-mail> -all` | Quem pode enviar e-mail         |
| `<seletor>._domainkey.quadraai.com.br` | TXT ou CNAME (DKIM) | `<valor do provedor de e-mail>` | Assinatura dos e-mails            |
| `_dmarc.quadraai.com.br`          | TXT (DMARC) | `v=DMARC1; p=none; rua=mailto:<seu e-mail>` | O que fazer com e-mail falso      |

- **Não crie registros AAAA (IPv6).** Por IPv6, o Docker esconde o endereço do visitante, e todos dividiriam o mesmo limite de acessos. A conferência dos domínios próprios também recusa IPv6.
- O IP reservado vai para o DNS de cada arena. **Não troque depois.** Contrate um que possa mudar de servidor.
- Só pode existir um registro SPF. Se já houver um, junte os dois.
- Depois de duas semanas sem falhas nos relatórios, troque o DMARC para `p=quarantine`, e depois para `p=reject`.

Confira com `dig +short app.quadraai.com.br`.

## Instalar em um servidor vazio

### 1. Servidor

1. Instale o Docker pelo [guia oficial](https://docs.docker.com/engine/install/). Instale também `git` e `openssl`.
2. Ligue as atualizações automáticas de segurança do sistema.
3. No firewall do provedor, abra só as portas 22, 80 e 443. Não confie só no `ufw`: o Docker passa por cima dele.
4. Ligue o IP reservado ao servidor, pelo painel do provedor.
5. Crie o usuário `deploy`, sem senha, e coloque-o no grupo `docker`. Esse grupo equivale a administrador.
6. Com esse usuário, baixe o projeto:

   ```sh
   git clone https://github.com/Defendi22/quadraAi /srv/quadraai
   cd /srv/quadraai/infrastructure/production
   ```

7. Crie no GitHub um token só com `read:packages` e entre no registro: `docker login ghcr.io -u <usuário>`.

### 2. Armazenamento

Crie os dois buckets no painel do provedor.

- **Envios:** privado. Precisa desta regra de CORS:

  ```json
  [
    {
      "AllowedOrigins": ["https://app.quadraai.com.br"],
      "AllowedMethods": ["PUT"],
      "AllowedHeaders": ["content-type"],
      "MaxAgeSeconds": 600
    }
  ]
  ```

- **Mídia:** qualquer pessoa pode ler um arquivo (`s3:GetObject`), mas não listar. Ligue o versionamento.

Crie uma chave de acesso que só leia, grave e apague nesses dois buckets.

### 3. Configuração

```sh
cp .env.example .env && touch .env.dns && chmod 600 .env .env.dns
```

1. Preencha o `.env`. Cada variável tem uma explicação no próprio arquivo.
2. Em `.env.dns`, ponha só a credencial do provedor de DNS, com os nomes da página dele na lista do lego.
3. O banco usa uma autoridade própria? Salve o certificado dela em `ca/banco.pem`. No `.env`, use `DB_SSLROOTCERT=/run/ca/banco.pem`.
4. Confira: `./check-env.sh`. Ele diz o nome do que está errado e nunca mostra valores.
5. **Guarde uma cópia do `.env` em um cofre de senhas.** Sem `DATA_ENCRYPTION_KEYS`, os Super Admins perdem o segundo fator.

### 4. Primeira versão

1. Publique as imagens: no GitHub, **Actions > Publicar e implantar > Run workflow**, com a opção `publicar`. O resumo mostra o hash.
2. Para ensaiar o certificado sem gastar o limite semanal, preencha `ACME_SERVER` com o endereço de ensaio que está no `.env.example`.
3. Instale:

   ```sh
   ./deploy.sh install <hash do commit>
   ```

4. Ensaiou? Apague o valor de `ACME_SERVER` e troque pelo certificado definitivo:

   ```sh
   ./deploy.sh compose run --rm --entrypoint sh certificates -c 'rm -f /certificates/_plataforma.pem /state/certificates/_plataforma.*'
   ./deploy.sh compose run --rm certificates once
   ./deploy.sh compose up --detach certificates
   ```

5. Apague o valor de `DB_ADMIN_PASSWORD` do `.env`. Ele só serve para a instalação.

### 5. Primeiro Super Admin

```sh
./deploy.sh create-admin --email <seu e-mail> --name "<seu nome>"
```

1. Digite a senha. Ela não aparece na tela.
2. O comando mostra um endereço `otpauth://`. No aplicativo autenticador, escolha digitar a chave e copie o que vem depois de `secret=`.
3. Limpe a tela com `clear`. Quem tem esse endereço tem o seu segundo fator.
4. Entre em `https://app.quadraai.com.br`.

Perdeu o celular? Rode o mesmo comando com o mesmo e-mail. Ele troca a senha e o segundo fator.

### 6. Conferir

- [ ] `http://app.quadraai.com.br` vai para HTTPS, sem aviso do navegador.
- [ ] Uma arena de teste abre no subdomínio dela.
- [ ] `https://nao-existe.quadraai.com.br` mostra página não encontrada.
- [ ] O convite da arena de teste chega por e-mail e não cai no spam.
- [ ] Uma imagem enviada pelo painel aparece na página.
- [ ] O [backup](backup.md) rodou e foi restaurado uma vez.
- [ ] O [monitoramento](monitoramento.md) está ligado, um alerta de teste chegou por e-mail e a verificação externa avisa quando o servidor some.

## Implantar pelo GitHub

Faça uma vez:

1. Em **Settings > Environments**, crie `production`. Marque **Required reviewers** e escolha quem aprova. Em **Deployment branches**, permita só a `main`.
2. No servidor, crie uma chave só para isso: `ssh-keygen -t ed25519 -N '' -f deploy-github`.
3. Em `~/.ssh/authorized_keys` do usuário `deploy`, ponha a parte pública com este começo. Assim a chave só consegue implantar ou voltar uma versão:

   ```
   restrict,command="bash /srv/quadraai/infrastructure/production/deploy.sh remote" ssh-ed25519 AAAA…
   ```

4. No ambiente `production`, crie os segredos abaixo. Depois apague os arquivos da chave.

   | Segredo              | Valor                                                       |
   | -------------------- | ----------------------------------------------------------- |
   | `DEPLOY_HOST`        | IP do servidor                                              |
   | `DEPLOY_USER`        | `deploy`                                                    |
   | `DEPLOY_SSH_KEY`     | A chave privada                                             |
   | `DEPLOY_KNOWN_HOSTS` | Saída de `ssh-keyscan <IP>`, conferida com a do servidor    |

A cada versão:

1. Espere o CI passar na `main`.
2. **Actions > Publicar e implantar > Run workflow**, com `publicar e implantar`.
3. Aprove quando o GitHub pedir.

Nada é publicado ou implantado sozinho.

## Implantar pelo servidor

```sh
git fetch origin && git checkout --detach <hash>
./deploy.sh deploy <hash>
```

O script segue esta ordem e para no primeiro erro:

1. Confere a configuração.
2. Baixa as imagens.
3. Atualiza o banco, com a versão anterior ainda no ar.
4. Troca as aplicações. O site fica fora por uns 20 segundos.
5. Espera tudo responder e confere o certificado.

**A versão anterior roda por alguns instantes com o banco já atualizado.** Por isso, uma versão nunca apaga nem renomeia uma coluna que a anterior usa. Faça isso em duas versões.

## Voltar uma versão

```sh
./deploy.sh rollback
```

Pelo GitHub, use a opção `voltar a versão anterior`.

- Depois de um deploy que falhou, volta à que estava no ar. Depois de um que deu certo, volta à anterior a ele.
- **O banco não volta.** A versão antiga funciona com o banco novo, desde que a regra acima tenha sido seguida.
- Para desfazer uma mudança nos dados, só restaurando o [backup](backup.md).

## Quando dá errado

Comece por `./deploy.sh status` e `./deploy.sh compose logs --tail 100 api`. Troque `api` por `worker`, `web`, `nginx` ou `certificates`.

| Mensagem ou sintoma                     | O que houve                                                   | O que fazer                                                                        |
| --------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `problema(s) em .env`                   | Falta uma variável ou o valor não serve. Nada mudou           | Corrija as que aparecem na lista                                                   |
| `não consegui baixar as imagens`        | O commit não foi publicado, ou o acesso ao registro venceu    | Publique o commit. Refaça o `docker login ghcr.io`                                 |
| `a atualização do banco falhou`         | A versão anterior continua no ar                              | Leia o erro acima da mensagem. Não repita antes de entender                         |
| `Can't locate revision`                 | Você pediu `deploy` de uma versão mais antiga que o banco      | Use `rollback`                                                                     |
| `a versão … não funcionou`              | A versão nova pode estar no ar com defeito                    | `./deploy.sh rollback`. Investigue depois                                          |
| `o certificado não saiu`                | Quase sempre é a credencial de DNS                            | Leia a linha acima e [Certificados](certificados.md)                               |
| `outro deploy está em andamento`        | Há outro rodando, ou um foi interrompido                      | Espere. Se não há nenhum, apague a pasta `state/lock`                              |
| O painel abre, mas o envio de imagem falha | CORS do bucket de envios                                   | Confira a regra da instalação e o endereço do painel                               |
| E-mails não chegam                      | `outbox_retry` no log do worker                               | Confira usuário, senha e porta. O sistema tenta de novo por quase um dia           |
| Erro de conexões no banco               | O limite do plano foi atingido                                | Diminua `DB_POOL_SIZE` no `.env` e implante de novo a mesma versão                 |
| O servidor foi perdido                  |                                                               | Instale em outro com o `.env` do cofre e mova o IP reservado. Use `deploy`, e não `install`, se o banco é externo |

Mudou o `.env`? Implante de novo a versão que está no ar: `./deploy.sh deploy <hash do status>`.

## Testar no seu computador

`infrastructure/production/test` prova tudo isso sem servidor, com serviços de mentira e segredos descartáveis. As instruções estão no começo de `test/run.sh`.
