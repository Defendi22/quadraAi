#!/usr/bin/env bash
# Prova local dos alertas, com as regras de verdade: provoca três falhas e espera os e-mails em uma
# caixa de teste. Leva cerca de 15 minutos e apaga tudo no fim. Com KEEP=1, deixa de pé.
#   infrastructure/monitoring/test/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1

TEST_PASSWORD=$(openssl rand -hex 16)
TEST_JWT_KEY=$(openssl genpkey -algorithm ed25519 | base64 | tr -d '\n')
TEST_DATA_KEY=$(openssl rand 32 | base64 | tr '+/' '-_')
export TEST_PASSWORD TEST_JWT_KEY TEST_DATA_KEY
export ALERT_MAIL_TO=equipe@example.com ALERT_MAIL_FROM=alertas@example.com
export ALERT_SMTP_ADDRESS=mail:1025 ALERT_SMTP_TLS=false ALERT_SMTP_USER= ALERT_SMTP_PASSWORD=
export ALERT_ENVIRONMENT=teste ALERT_HEARTBEAT_URL=http://heartbeat:8000/vigia
export BACKUP_METRICS_VOLUME=quadraai-monitor-test-metrics

compose() { docker compose -f compose.yml -f test/compose.yml "$@"; }
sql() { compose exec -T db psql -U postgres -d quadraai -XAtc "$1"; }
# Cada trecho precisa aparecer no assunto de um e-mail.
wait_mail() {
    for _ in $(seq 1 "$2"); do
        if curl -sf http://127.0.0.1:8325/api/v1/messages | grep -qF "$1"; then
            echo "$(date +%T) chegou: $1"
            return
        fi
        sleep 10
    done
    echo "ERRO: não chegou: $1" >&2
    exit 1
}
fail() {
    echo "ERRO: $*" >&2
    exit 1
}
finish() {
    [ -n "${KEEP:-}" ] || {
        compose down --volumes --remove-orphans
        docker image rm quadraai-monitor-test-api
    }
}
trap finish EXIT

promtool() {
    docker run --rm --entrypoint promtool -v "$(pwd -W 2>/dev/null || pwd)/prometheus:/etc/prometheus:ro" \
        prom/prometheus:v3.13.7 "$@"
}
promtool check config /etc/prometheus/prometheus.yml
promtool test rules /etc/prometheus/tests/alerts.yml

# Um e-mail de uma prova anterior passaria por novo.
compose down --volumes --remove-orphans
compose up --build --detach --quiet-pull
echo "$(date +%T) no ar. Esperando a API"
until curl -sf http://127.0.0.1:8300/api/health/ready >/dev/null; do sleep 2; done
compose exec -T alertmanager amtool check-config /etc/alertmanager/alertmanager.yml

echo "== As métricas existem por dentro e não saem pelo Nginx"
inside=$(compose exec -T prometheus wget -qO- http://api:9464/metrics)
grep -q quadraai_http_request_duration_seconds_count <<<"$inside" || fail "a API não mostra as métricas"
for host in app.localhost media.localhost arena.localhost qualquer.example.com; do
    for path in /metrics /api/metrics /api/internal/metrics /api/public/metrics /api/public/../../metrics \
        //api:9464/metrics /quadraai-media/../metrics; do
        # A página pública não sobe neste teste: 502 é ela, e não a porta das métricas.
        body=$(curl -s --path-as-is -H "Host: $host" "http://127.0.0.1:8301$path")
        ! grep -q quadraai_ <<<"$body" || fail "$host$path mostra as métricas"
    done
done
curl -sf -H "Host: app.localhost" http://127.0.0.1:8301/api/health/ready >/dev/null || fail "o Nginx não chega à API"
echo "nenhum endereço mostra"

echo "== Dois processos somam os números, e qualquer um responde"
for _ in $(seq 20); do curl -s http://127.0.0.1:8300/api/health/live >/dev/null; done
for _ in 1 2 3 4 5 6; do
    compose exec -T prometheus wget -qO- http://api:9464/metrics |
        grep 'route="/api/health/live"' | grep _count | grep -q ' 20.0' || fail "contagem errada"
done
echo "seis leituras iguais"

echo "== Falhas: tarefa abandonada, API parada e backup sem notícia"
sql "INSERT INTO outbox_events (type, payload, status, attempts, last_error) VALUES ('email.invitation', '{}', 'dead', 8, 'SendError')"
wait_mail "teste] Tarefa abandonada" 30
compose stop api
wait_mail "teste] API fora do ar" 40
wait_mail "teste] Backup atrasado ou ausente" 100
compose logs heartbeat | grep -q "sinal recebido" || fail "o sinal de vida não chegou"

echo "== Resolvido"
compose start api
wait_mail "teste] Resolvido: API fora do ar" 60
curl -s http://127.0.0.1:8325/api/v1/messages | grep -o '"Subject":"[^"]*"'
echo "Prova concluída."
