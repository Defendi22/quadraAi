# Monitoramento e alertas

Para quem opera o QuadraAI. Chegou um e-mail com `[QuadraAI produção]` no assunto? Procure o título dele em [Alertas](#alertas).

Os comandos com `./deploy.sh` rodam no servidor, na pasta `infrastructure/production`.

## Como funciona

- A cada 30 segundos, o **Prometheus** lê os números da API, do worker, do servidor e do backup.
- As regras de alerta estão em `infrastructure/monitoring/prometheus/rules/alerts.yml`.
- O **Alertmanager** envia os e-mails. Um alerta crítico repete a cada 4 horas, e um aviso, uma vez por dia. Quando o problema acaba, chega um "Resolvido".
- Um **serviço externo** vigia de fora. Sem ele, ninguém é avisado se o servidor inteiro cair.

As métricas são só totais. Não têm nome de arena, pessoa nem endereço. Para saber qual arena foi afetada, use os [logs](#qual-arena-foi-afetada).

## Ligar

1. Copie as variáveis de `infrastructure/monitoring/.env.example` para o `.env` de produção e preencha.
2. No mesmo `.env`, acrescente `:../monitoring/compose.yml` ao fim de `COMPOSE_FILE`.
3. Implante como sempre, pelo `deploy.sh`.
4. Envie um alerta de teste e confira se ele chegou, inclusive na caixa de spam:

   ```sh
   ./deploy.sh compose exec alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 \
     alert add alertname=Teste severity=aviso --annotation='titulo="Teste dos alertas"'
   ```

5. Configure a [verificação externa](#verificação-externa). **Sem ela, o monitoramento não está pronto.**

## Ver os números

Nenhuma tela é aberta na internet. Não publique as portas 9090, 9093 e 9464, nem as ligue ao Nginx. O acesso é por um túnel SSH, do seu computador:

```sh
ssh servidor 'docker inspect -f "{{.Name}} {{with index .NetworkSettings.Networks \"quadraai_monitoring\"}}{{.IPAddress}}{{end}}" quadraai-prometheus-1 quadraai-alertmanager-1'
ssh -N -L 9090:<IP do prometheus>:9090 -L 9093:<IP do alertmanager>:9093 servidor
```

Abra `http://localhost:9090/alerts` e `http://localhost:9093`. O IP pode mudar depois de um deploy.

Consultas úteis, em `http://localhost:9090/query`:

| Pergunta | Consulta |
| --- | --- |
| Quais rotas estão lentas? (meta: 300 ms em leituras, 500 ms ao reservar) | `topk(10, histogram_quantile(0.95, sum by (le, route, method) (rate(quadraai_http_request_duration_seconds_bucket[30m]))))` |
| Quais rotas dão erro? | `topk(10, sum by (route, status) (increase(quadraai_http_request_duration_seconds_count{status=~"5.."}[1h])))` |
| Quantas reservas por dia? | `sum by (source) (increase(quadraai_reservations_created_total[1d]))` |
| Quantos conflitos de horário? | `sum(increase(quadraai_conflicts_total{code="slot_unavailable"}[1d]))` |
| Quantos pedidos venceram sem resposta? | `sum(increase(quadraai_reservations_expired_total[1d]))` |
| Quantos e-mails saíram ou falharam? | `sum by (result) (increase(quadraai_emails_total[1d]))` |
| As conexões com o banco estão acabando? | `quadraai_db_connections_in_use / quadraai_db_connections_limit` |
| Há comandos lentos no banco? | `sum by (role) (increase(quadraai_db_slow_statements_total[1h]))` |

## Calar um alerta durante uma manutenção

```sh
./deploy.sh compose exec alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 \
  silence add alertname=ApiForaDoAr --duration=1h --author=equipe --comment='"troca de servidor"'
```

Use sempre um prazo curto. Ele volta a avisar sozinho.

## Qual arena foi afetada

Os logs têm o identificador da arena. Este comando conta os erros da última hora por arena:

```sh
./deploy.sh compose logs --since 1h --no-log-prefix api | grep '^{' \
  | jq -r 'select(.event == "request" and .status >= 500) | "\(.tenant_id) \(.route)"' | sort | uniq -c
```

Quem reclamou tem o código do erro na tela? Procure por ele: `./deploy.sh compose logs api | grep <código>`. O erro completo está na linha `unhandled_error`, com o mesmo `request_id`.

## Alertas

Para abrir o banco, quando ele fica neste servidor: `./deploy.sh compose exec db psql -U postgres -d quadraai`. Com banco gerenciado, use o acesso de administrador do provedor.

### API fora do ar

**O que é.** A API não respondeu por 2 minutos, ou responde mas não alcança o banco. Ninguém reserva e o painel não abre.

**Confirme.** `./deploy.sh status` mostra o que está parado.

**O que fazer.**

1. Começou logo depois de um deploy? `./deploy.sh rollback`.
2. Um contêiner está parado? Leia `./deploy.sh compose logs --tail 50 api` e religue com `./deploy.sh compose up -d`.
3. A API está de pé, mas sem saúde? O problema é o banco. Confira `./deploy.sh compose logs --tail 50 db` ou a página do provedor.
4. O disco encheu? Veja [Disco acima de 80%](#disco-acima-de-80).

### Muitos erros na API

**O que é.** Mais de 2% das requisições falharam por 5 minutos. Erros de quem digitou algo errado não contam, só falhas nossas.

**Confirme.** Veja as rotas com a consulta da tabela acima.

**O que fazer.**

1. `./deploy.sh compose logs --since 15m --no-log-prefix api | grep unhandled_error` mostra a linha do código que falhou.
2. Começou depois de um deploy? `./deploy.sh rollback`.
3. O erro fala em `QueuePool` ou `57014` (tempo limite)? O banco está lento. Confira conexões e comandos lentos.

### Worker parado

**O que é.** O processo de tarefas não termina uma volta há mais de 5 minutos. A parte que confere domínios tem 20 minutos, porque um DNS lento a atrasa. E-mails, lembretes e vencimento de pedidos param. Reservas continuam.

**Confirme.** `./deploy.sh compose logs --tail 100 worker`. Procure `worker_error`.

**O que fazer.**

1. Sem mensagem nenhuma? Ele travou: `./deploy.sh compose restart worker`. Nada se perde, porque a fila fica no banco.
2. O mesmo `worker_error` se repete? Uma rotina falha sempre e segura as outras. Corrija a causa ou volte a versão.
3. A API também está fora? Resolva a API primeiro. A causa deve ser o banco.

### Fila de tarefas atrasada

**O que é.** Uma tarefa pronta espera há mais de 5 minutos. Quem aguarda a hora de tentar de novo não conta.

**Confirme.** `quadraai_outbox_pending` diz quantas esperam, e se o número sobe ou desce.

**O que fazer.**

1. Está descendo? O worker está recuperando um acúmulo. Acompanhe.
2. Está subindo? Leia os logs do worker. Um servidor de e-mail lento segura cada envio por até 15 segundos.

### Tarefa abandonada

**O que é.** Uma tarefa falhou em todas as tentativas. Ela não será refeita sozinha, e o alerta continua até alguém resolver.

**Confirme.**

```sql
SELECT id, type, attempts, last_error, created_at FROM outbox_events WHERE status = 'dead' ORDER BY id;
```

Não copie a coluna `payload`: ela tem dados pessoais.

**O que fazer.** Depende do tipo:

| Tipo | Ação |
| --- | --- |
| `notification.email` | Não adianta repetir: a reserva já mostra que o e-mail não saiu, e a arena pode avisar pelo WhatsApp. Apague |
| `email.invitation`, `email.password_reset` | O link pode ter vencido. Peça um convite ou uma troca de senha nova e apague |
| `reservation.changed`, `recurring.changed` | Corrija a causa e repita |
| `media.*` | Corrija a causa e repita. Se o arquivo está corrompido, peça outro envio e apague |

```sql
-- Repetir
UPDATE outbox_events SET status = 'pending', attempts = 0, available_at = now(), locked_until = NULL
WHERE id = '…' AND status = 'dead';
-- Apagar
DELETE FROM outbox_events WHERE id = '…' AND status = 'dead';
```

### E-mails não estão saindo

**O que é.** Em 15 minutos, pelo menos 3 envios falharam e nenhum deu certo. Quase sempre é o provedor.

**Confirme.** `./deploy.sh compose logs --since 30m worker | grep SendError` mostra o código de resposta. `535` é senha recusada, e `421` ou `451` é limite de envio.

**O que fazer.**

1. Confira a página de situação do provedor, o limite e o pagamento da conta.
2. A senha mudou? Atualize o `.env` e implante de novo.
3. Nada precisa ser reenviado. E-mails de reserva tentam por quase um dia, e os outros, por cerca de uma hora.

### Reservas e agenda não batem

**O que é.** Há uma reserva que não segura a quadra, ou uma quadra presa sem reserva. É um defeito do programa, e o primeiro caso permite vender o mesmo horário duas vezes. A conferência roda de hora em hora.

**Confirme.** Guarde o resultado desta consulta antes de mexer em qualquer coisa:

```sql
WITH expected AS (
  SELECT 'reserva' AS kind, r.tenant_id, r.id, r.court_id,
    tstzrange(r.starts_at, r.ends_at + make_interval(mins => r.buffer_minutes)) AS period
  FROM reservations r
  WHERE r.ends_at > now() AND r.status NOT IN ('rejected', 'expired', 'cancelled')
  UNION ALL
  SELECT 'bloqueio', b.tenant_id, b.id, b.court_id, tstzrange(b.starts_at, b.ends_at)
  FROM blocked_periods b WHERE b.ends_at > now() AND b.removed_at IS NULL
), found AS (
  SELECT a.tenant_id, COALESCE(a.reservation_id, a.blocked_period_id) AS id, a.court_id, a.period
  FROM court_allocations a
  LEFT JOIN reservations r ON r.id = a.reservation_id
  LEFT JOIN blocked_periods b ON b.id = a.blocked_period_id
  WHERE COALESCE(r.ends_at, b.ends_at) > now()
)
SELECT CASE WHEN f.id IS NULL THEN 'falta ocupar a quadra' ELSE 'quadra ocupada à toa' END AS problema,
  e.kind AS tipo, COALESCE(e.tenant_id, f.tenant_id) AS arena, id, court_id AS quadra, period AS periodo
FROM expected e FULL JOIN found f USING (id, court_id, period)
WHERE e.id IS NULL OR f.id IS NULL;
```

**O que fazer.**

1. `falta ocupar a quadra`: peça à arena para criar um **bloqueio** naquele horário. Isso impede outra venda. O bloqueio foi recusado? O horário já foi vendido de novo, e a arena precisa falar com os dois clientes.
2. `quadra ocupada à toa`: ninguém perde reserva, mas o horário não vende. Pode esperar a correção.
3. Procure a causa no código com os casos anotados. Só depois corrija as linhas.
4. Para conferir sem esperar uma hora: `./deploy.sh compose restart worker`.

### Backup atrasado ou ausente

**O que é.** O último backup bom tem mais de 26 horas, ou o arquivo com essa informação não existe.

**O que fazer.** Siga [Backup e restauração](backup.md#monitorar) e faça um backup agora: `./deploy.sh compose exec db-backup backup now`.

Usa banco gerenciado? O alerta fica aberto até alguém ligar a métrica à API do provedor. É de propósito: sem ela, ninguém sabe se o backup existe.

### Cópia contínua do banco parada

**O que é.** O banco envia as mudanças ao outro provedor a cada 5 minutos. Há mais de 15 minutos nada chega. Uma perda agora passaria do limite aceito.

**Confirme.** `./deploy.sh compose logs --tail 100 db` mostra a falha do envio.

**O que fazer. Resolva no mesmo dia:** enquanto isso, as mudanças se acumulam e o disco enche. Quase sempre é a credencial ou o provedor do bucket. Detalhes em [Backup e restauração](backup.md#monitorar).

### Cópia complementar atrasada

**O que é.** Uma de duas cópias atrasou: a lista de dados anonimizados (limite de 1 hora) ou a das imagens (limite de 50 horas).

**O que fazer.** Leia `./deploy.sh compose logs --tail 100 db-backup`. A cópia das imagens para de propósito quando muitas somem de uma vez: veja [Mídia](backup.md#mídia).

### Disco acima de 80%

**O que é.** Com o disco cheio, o banco para de gravar e nenhuma reserva entra.

**Confirme.** `df -h` e `docker system df`.

**O que fazer.**

1. Imagens antigas: `docker image prune`. **Nunca use `docker system prune --volumes`**, que apaga dados.
2. A cópia contínua está parada? É ela que enche o disco. Resolva esse alerta primeiro.
3. Nada a apagar? Aumente o disco no provedor.

### Certificado da plataforma perto do vencimento

**O que é.** O certificado está ausente, vencido ou com menos de 1/4 da validade. A renovação automática já devia ter acontecido. **Afeta o painel e todas as arenas.**

**O que fazer.** `./deploy.sh compose run --rm certificates once` e leia a mensagem. Causas em [Certificados](certificados.md#alertas-no-log). O alerta sai em até 20 minutos depois da troca.

### Certificado de domínio próprio perto do vencimento

**O que é.** O domínio de pelo menos uma arena está sem certificado ou sem renovação. O endereço do QuadraAI dela continua abrindo.

**Confirme.** `./deploy.sh compose logs --since 24h certificates | grep ERRO` diz qual é o endereço e o motivo.

**O que fazer.** Quase sempre é o DNS da arena: um registro CAA que não aceita a Let's Encrypt, ou um IPv6 que não é nosso. O painel dela mostra o que corrigir em **Configurações > Domínio**.

### Monitoramento incompleto

**O que é.** Uma parte dos números não chega. Outros alertas podem estar calados.

**Confirme.** Abra `http://localhost:9090/targets` pelo túnel. O que está em vermelho não responde.

**O que fazer.**

1. Um contêiner parado: `./deploy.sh compose up -d`.
2. A parte é `api`, mas a API funciona? Procure `metrics_unavailable` nos logs dela.
3. A parte é `worker`? Procure `metrics_totals_failed`. Ele não consegue ler os totais do banco, ou a conferência da agenda parou há 3 horas.

### Sinal de vida do monitoramento

Não chega por e-mail. É o sinal enviado ao serviço externo a cada 5 minutos. **O serviço externo avisou que o sinal parou?** São três causas possíveis:

1. O servidor caiu. Tente abrir o painel e entrar por SSH.
2. O Prometheus ou o Alertmanager parou. Veja `./deploy.sh status`.
3. Os e-mails de alerta estão falhando. O sinal é cortado de propósito, porque ninguém saberia de outro jeito. Leia `./deploy.sh compose logs --tail 50 alertmanager`.

## Verificação externa

O que roda no servidor não avisa que o servidor caiu. Contrate um serviço de outra empresa, em outra rede, com duas funções. Qualquer um que atenda a esta lista serve.

**Visitas a cada minuto:**

| Endereço | O que esperar |
| --- | --- |
| `https://<arena de demonstração>.<domínio>/` | 200 e o nome da arena no texto |
| `https://app.<domínio>/` | 200 |
| `https://app.<domínio>/api/health/ready` | 200 e `"status":"ok"` |

- Avise depois de 2 falhas seguidas, para um soluço da rede não acordar ninguém.
- Confira de pelo menos dois lugares, um deles no Brasil.
- Ligue o aviso de certificado vencido.
- Use a arena de demonstração, e não a de um cliente.
- Essas visitas medem a disponibilidade do mês. A meta é 99,5%, ou até 3 horas e 39 minutos fora do ar.

**Sinal de vida.** O serviço cria um endereço secreto e avisa quando ninguém o chama. Ele precisa aceitar um `POST` com corpo JSON.

1. Crie o sinal com intervalo de 5 minutos e tolerância de 10.
2. Coloque o endereço em `ALERT_HEARTBEAT_URL` no `.env` e implante.
3. Espere o serviço mostrar o primeiro sinal.
4. Teste de verdade: `./deploy.sh compose stop alertmanager`. O aviso precisa chegar em 15 minutos. Depois, `./deploy.sh compose start alertmanager`.

**Os avisos desse serviço devem chegar por outro caminho**, como SMS ou aplicativo no celular. Por e-mail, a mesma falha calaria os dois.

O sinal leva só o nome do alerta. Nenhum dado de arena sai do servidor.

## Rastreamento de erros

No MVP, não há um serviço à parte. Os logs e os alertas bastam:

- Todo erro inesperado vira uma linha `unhandled_error` com a linha do código, o `request_id` e o tipo do erro. O alerta de 2% avisa.
- A **mensagem** do erro não é gravada, porque o banco repete nela o que a pessoa digitou. Ficam o código do erro e o nome da regra violada.
- Um serviço externo receberia dados das arenas e seria mais um contrato de LGPD. Um próprio precisaria de mais memória que toda a aplicação.

Vale rever quando mais de uma pessoa cuidar de erros, ou quando for difícil saber se um erro é novo.

## Mudar uma regra

1. Altere `prometheus/rules/alerts.yml` e o teste dela em `prometheus/tests/alerts.yml`. Título novo pede uma seção aqui.
2. Rode, a partir de `infrastructure/monitoring`:

   ```sh
   docker run --rm --entrypoint promtool -v "$PWD/prometheus:/etc/prometheus:ro" \
     prom/prometheus:v3.13.7 test rules /etc/prometheus/tests/alerts.yml
   ```

3. Implante. O Prometheus lê a regra nova em 30 segundos. Mudou o texto do e-mail, em `alertmanager/`? Reinicie o `alertmanager`.

Para ver os alertas chegando de verdade em uma caixa de teste, rode `infrastructure/monitoring/test/run.sh`. Leva cerca de 15 minutos.
