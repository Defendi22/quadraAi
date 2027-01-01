# Backup e restauração

Para quem opera o QuadraAI. Use para ligar o backup, no ensaio de cada trimestre e quando o banco se perder.

**O banco caiu agora?** Vá para [Restaurar e voltar ao ar](#restaurar-e-voltar-ao-ar).

Este roteiro vale para o banco no próprio servidor (`infrastructure/backup/`). Para um serviço contratado, veja [Banco gerenciado](#banco-gerenciado).

## O que é salvo e onde

| O quê                     | Como                                                         | Onde                                       | Por quanto tempo |
| ------------------------- | ------------------------------------------------------------ | ------------------------------------------ | ---------------- |
| Banco inteiro             | Backup completo por dia, às 3h de Brasília                   | Bucket de backup, pasta `pgbackrest`       | 35 dias          |
| Mudanças desde o backup   | WAL, enviado a cada 5 minutos ou a cada 16 MB                | O mesmo                                    | 35 dias          |
| Lista de anonimizações    | Conferida a cada minuto. Só ids e datas                      | O mesmo bucket, pasta `anonymizations`     | 45 dias          |
| Imagens das arenas        | Versionamento no bucket e cópia diária, se estiver ligada    | Bucket de mídia e bucket de cópia          | Ver [Mídia](#mídia) |

- O backup e a lista são cifrados antes de sair do servidor.
- O bucket de backup fica em **um provedor diferente** do servidor e da mídia.
- O arquivo mais antigo pode passar um dia dos 35, porque um backup só sai quando o seguinte completa o prazo.

**Estes segredos não estão no backup.** Guarde uma cópia no cofre de senhas, fora do servidor:

- `BACKUP_CIPHER_PASS`. Sem ela, nenhum backup abre.
- A credencial do bucket de backup.
- `DATA_ENCRYPTION_KEYS`. Sem ela, os Super Admins perdem o segundo fator, e os links de reserva não abrem nos e-mails.
- O resto do `.env` de produção e o `.env.dns`.

## Ligar

1. Crie o bucket de backup, privado, em outro provedor. Crie uma credencial que só acesse esse bucket e não possa mudar as regras dele.
2. Ligue o versionamento do bucket, com exclusão das versões antigas em 7 dias. Assim, quem invadir o servidor não consegue apagar os backups de vez.
3. Copie as variáveis de `infrastructure/backup/.env.example` para o `.env` de produção e preencha.
4. No mesmo `.env`: `COMPOSE_FILE=compose.yml:../backup/compose.yml`, `DB_HOST=db` e `DB_SSLMODE=disable`. O banco não abre porta para fora do servidor.
5. Implante como sempre, pelo `deploy.sh`. O primeiro backup começa sozinho.
6. Confira:

   ```sh
   ./deploy.sh compose exec db-backup backup status
   ```

   Precisa aparecer `status: ok` e um `full backup`.

Para fazer um backup fora de hora, como antes de uma mudança grande: `./deploy.sh compose exec db-backup backup now`.

O PostgreSQL recebe correções a cada três meses. Para atualizar, com poucos segundos fora do ar: `./deploy.sh compose build --pull db` e `./deploy.sh compose up -d --wait db db-backup`. Trocar de versão principal (18 para 19) é outro trabalho e pede um roteiro próprio.

## Monitorar

O serviço `db-backup` escreve um arquivo no formato de texto do Prometheus a cada minuto: `quadraai_backup.prom`, no volume `quadraai-backup-metrics`. Dentro do contêiner, ele está em `/var/lib/quadraai-backup/`.

| Métrica                                                       | O que é                                             | Alerta                         |
| ------------------------------------------------------------- | --------------------------------------------------- | ------------------------------ |
| `quadraai_backup_last_success_timestamp_seconds`              | Fim do último backup bom, lido do repositório       | Mais de 26 h, ou métrica ausente |
| `quadraai_wal_last_archived_timestamp_seconds`                | Último WAL entregue                                 | Mais de 15 min, ou métrica ausente |
| `quadraai_anonymizations_last_export_timestamp_seconds`       | Última conferência da lista de anonimizações        | Mais de 1 h                    |
| `quadraai_media_copy_last_success_timestamp_seconds`          | Última cópia da mídia. Só existe se ela estiver ligada | Mais de 50 h                |

Zero quer dizer "nunca aconteceu". Se o repositório não responde, a métrica para no último valor e envelhece até o alerta.

**Chegou um alerta?** Leia `./deploy.sh compose logs --tail 50 db db-backup`.

- `ERRO: o backup … falhou`: a linha anterior traz o motivo. O serviço tenta de novo em meia hora.
- Falha ao arquivar o WAL: quase sempre é a credencial ou o provedor do bucket. **Resolva no mesmo dia.** O WAL se acumula no servidor até o disco encher, e aí o banco para.

## Restaurar e voltar ao ar

A restauração vai para um **volume novo**. O banco antigo fica intacto até você apagar.

Os comandos abaixo rodam em `infrastructure/backup`. Encurte com:

```sh
cd infrastructure/backup
bkp() { docker compose -p quadraai --env-file ../production/.env -f compose.yml "$@"; }
```

1. **O servidor se perdeu?** Prepare outro com Docker, baixe o repositório no mesmo commit que estava no ar e recupere o `.env` e o `.env.dns` do cofre. Depois siga.
2. **O servidor está de pé?** Pare tudo que grava. Anote a hora.

   ```sh
   (cd ../production && ./deploy.sh compose stop nginx api worker web)
   bkp exec db-backup anonymizations export
   bkp stop db db-backup
   ```

3. Escolha até onde voltar.
   - **Perda do servidor ou do disco:** até o fim. Não use `--target`.
   - **Dados apagados ou alterados por engano:** até pouco antes do erro. Procure a hora no histórico do painel e nos logs. Tudo que foi gravado depois dela se perde.

4. Restaure. Troque a data no nome do volume.

   ```sh
   export RESTORE_VOLUME=quadraai-db-20270131
   bkp run --rm --build restore --live                                       # até o fim
   bkp run --rm --build restore --live --target "2027-01-31 14:00:00-03"     # até um momento
   ```

   O comando baixa o backup, relê o WAL, anonimiza de novo quem pediu para sair e confere o resultado. Ele mostra o tempo de cada etapa.

5. Leia o final. Todas as linhas precisam ser `OK`. Com alguma `FALHA`, não siga: escolha outro momento, com outro nome de volume.
6. Coloque no ar. No `.env` de produção, mude `DB_VOLUME` para o nome do volume novo.
   - Mesmo servidor: `unset RESTORE_VOLUME` e `./deploy.sh deploy <commit no ar>`.
   - Servidor novo: `./deploy.sh install <commit>`. Ele também atualiza as senhas dos papéis para as do `.env`.
7. Faça um backup: `bkp exec db-backup backup now`.
8. Confira no painel: a agenda de hoje, a última reserva e um login.
9. Registre o tempo total na tabela do fim desta página.
10. Apague o volume antigo só depois de alguns dias: `docker volume rm <nome antigo>`.

**Voltou a um momento antigo? Trate também o que foi desfeito:**

- **Sessões e acessos.** Uma sessão encerrada ou um funcionário desligado depois daquele momento volta a valer. Encerre todas as sessões, com o banco no ar, e avise as arenas para conferir a equipe:

  ```sh
  bkp exec db psql -U postgres -d quadraai -c "UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL"
  ```

- **E-mails.** Avisos que já tinham saído podem sair de novo.
- **Imagens.** As que foram apagadas depois daquele momento voltam pelo versionamento do bucket.
- **Arenas.** Avise quais horas se perderam. Elas precisam refazer as reservas e os pagamentos desse período.

**A mensagem foi outra?**

| Mensagem                                          | O que fazer                                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `o volume já tem dados`                           | Use outro nome em `RESTORE_VOLUME`                                                                |
| `o banco não abriu`                               | O momento pedido está depois do último WAL. Peça um mais cedo, ou restaure até o fim              |
| `nenhuma lista de anonimizações`                  | A lista se perdeu. Veja abaixo                                                                     |
| `password authentication failed for user "postgres"` | O backup traz a senha antiga. Troque com `bkp exec db psql -U postgres -c "ALTER ROLE postgres PASSWORD '…'"` |

Houve duas restaurações seguidas e você quer um momento da primeira história? Acrescente `--timeline N`, com o número que aparece nos 8 primeiros dígitos do WAL em `backup status`.

## Anonimizações

Quem pediu para apagar os dados não pode voltar com um backup antigo (PLAN.md, seção 16.4).

- O `restore` faz isso sozinho, antes de o banco abrir para a aplicação.
- Ele repete o que a API faz: limpa cadastro, anotações, motivos e e-mails das reservas, e encerra o horário fixo da pessoa.
- No final, ele diz quantos jogos futuros são dessas pessoas. Esses jogos continuam na agenda, sem o nome. Avise a arena.

**A lista se perdeu?** O banco antigo ainda abre? Tire a lista dele. Senão, restaure com `--skip-anonymizations` e peça às arenas a relação de quem saiu desde a data do backup. Registre o ocorrido: pode ser um incidente de dados pessoais.

## Restaurar uma só arena

> Procedimento documentado. O `tenant-dump` foi testado uma vez com dados fictícios. O ensaio completo está previsto para a Fase 8.

Use quando uma arena perdeu dados e as outras estão bem. Ela volta ao momento escolhido. **O que ela gravou depois se perde**, menos o histórico de alterações.

1. Combine com a arena o momento e uma hora para parar. Suspenda a arena no console, para ninguém reservar.
2. Restaure em um banco temporário. **Sem `--live`.**

   ```sh
   export RESTORE_VOLUME=quadraai-db-arena
   bkp run --rm --build restore --target "2027-01-31 14:00:00-03"
   bkp up -d restored-db
   ```

3. Confira se os dados que faltam estão lá: `bkp exec restored-db psql -U postgres -d quadraai`.
4. Gere os dois arquivos: o que entra e o que está lá hoje, para poder desfazer.

   ```sh
   umask 077
   ARENA=<id da arena>
   bkp exec -T -u postgres -e PGDATABASE=quadraai restored-db tenant-dump $ARENA >arena.sql
   bkp exec -T db-backup tenant-dump $ARENA >arena-antes.sql
   ```

5. Os dois bancos precisam ter a mesma versão do esquema. Compare com `SELECT version_num FROM alembic_version`. Se forem diferentes, aplique as migrations no banco temporário antes do passo 4.
6. Troque as linhas. É uma transação só: se algo falhar, nada muda.

   ```sh
   bkp exec -T db psql -q -v ON_ERROR_STOP=1 -U postgres -d quadraai <arena.sql
   ```

   `linhas de … citam algo que não existe em users`: uma pessoa da equipe foi apagada. Recrie a linha dela em `users` a partir do banco temporário e repita.

7. Confira: `bkp exec db-backup verify`.
8. Reative a arena e peça para ela conferir a agenda.
9. Apague os arquivos e o banco temporário. Eles têm dados pessoais.

   ```sh
   rm arena.sql arena-antes.sql
   bkp rm -fsv restored-db && docker volume rm quadraai-db-arena
   ```

Ficam como estão: histórico de alterações, fila de envio, convites, domínios e contrato. Se foi um deles que se perdeu, copie a mão.

## Mídia

O banco guarda só o endereço das imagens. Os arquivos ficam no S3.

1. **Ligue o versionamento** no bucket de mídia, com exclusão das versões antigas em 35 dias. Uma imagem apagada por engano volta. Nem todo serviço compatível com S3 tem versionamento: confira antes de contratar.
2. **Crie o bucket de cópia** no provedor do backup, privado, com o mesmo versionamento e a mesma regra.
3. Preencha `MEDIA_S3_*` e `MEDIA_COPY_S3_BUCKET` no `.env`. A cópia roda uma vez por dia, depois do backup. A credencial da mídia aqui só precisa ler.
4. Confira quando quiser:

   ```sh
   bkp exec db-backup media check
   ```

A cópia também apaga o que foi apagado na origem, para uma imagem removida sumir dos dois lados. Se forem mais de 200 de uma vez, ela para e o alerta chega. Foi de propósito? Aumente `MEDIA_COPY_MAX_DELETE` e rode `bkp exec db-backup media copy`.

O bucket de envios não precisa de cópia: guarda só arquivos de passagem.

**O bucket de mídia se perdeu?** Crie outro, copie de volta com `rclone copy backup:<cópia> media:<novo>` dentro do `db-backup` e rode `bootstrap-storage` para liberar a leitura.

## Banco gerenciado

O provedor cuida do backup, mas a conferência continua sendo nossa. `infrastructure/backup/` não é usado.

**Exija antes de contratar:**

- [ ] PostgreSQL 18, com as extensões `btree_gist` e `unaccent`.
- [ ] Um administrador que possa criar os quatro papéis, sem `BYPASSRLS` para nenhum deles.
- [ ] Voltar a qualquer momento dos últimos 35 dias, com perda máxima de 15 minutos. Muitos planos param em 7 dias.
- [ ] Restauração em um banco **novo**, sem tocar no atual.
- [ ] Tempo de restauração informado para o nosso tamanho de banco.
- [ ] Cifra em repouso, TLS obrigatório e dados no Brasil, inclusive os backups.
- [ ] Hora do último backup e do último WAL por API ou métrica, para o alerta de 26 h.
- [ ] O que acontece com os backups se a conta for encerrada ou bloqueada. Em geral, **somem junto**.

**Ainda precisa ser feito, quando o provedor for escolhido:**

- Uma cópia diária, cifrada, em **outro provedor** (`pg_dump` com o papel `app_owner`). É a exigência da seção 16.5, e o backup do próprio provedor não a cumpre.
- Exportar a lista de anonimizações a partir dele. O comando `anonymizations export` funciona em qualquer PostgreSQL, mas precisa ser agendado.
- Ligar as duas métricas à API do provedor.
- O ensaio abaixo, com o banco restaurado por ele. `verify` e `anonymizations apply` são os mesmos.

## Ensaio de cada trimestre

Faça em uma máquina que não seja o servidor de produção, com o backup real. Use uma credencial que só lê o bucket.

1. Anote a hora de início. Baixe o repositório e recupere do **cofre** os segredos. Não copie do servidor: o ensaio também prova que o cofre está completo.
2. Restaure até o fim, **sem `--live`**. Assim nada é escrito no repositório de produção.

   ```sh
   RESTORE_VOLUME=quadraai-db-ensaio bkp run --rm --build restore
   ```

3. Repita em outro volume, com `--target` em uma hora da véspera.
4. Compare com a produção: a contagem por tabela e a última reserva criada.
5. Anote na tabela o tempo total, do passo 1 até o fim do passo 2.
6. **Apague os volumes.** Eles têm dados reais: `docker volume rm quadraai-db-ensaio …`.

Passou de 4 horas, ou alguma linha deu `FALHA`? O ensaio reprovou. Abra uma tarefa e repita depois de corrigir.

Para testar só os comandos, com dados fictícios, rode `infrastructure/backup/rehearsal/run.sh`. Leva uns 15 minutos e apaga tudo no fim.

### Resultados

| Data       | Quem     | Banco    | Backup usado | Restauração até o fim | Até um momento | Perda medida | Conferência | Observações |
| ---------- | -------- | -------- | ------------ | --------------------- | -------------- | ------------ | ----------- | ----------- |
| 01/01/2027 | Claude, ensaio local com `run.sh` | 270 MB, fictício. 54 MB no repositório | Completo, feito em 4 s | 6 s | 5 s | 75 s: das 178 gravações seguidas, as 32 últimas | Tudo `OK` | Repositório S3 na mesma máquina. Banco morto sem aviso. A perda pode chegar aos 5 min do envio do WAL |

**O que o ensaio local não prova:** o RTO de 4 horas em produção. O banco era pequeno, e o repositório estava na mesma máquina, sem internet no meio. O primeiro ensaio com o servidor e o provedor reais é o que vale para a CA-26.
