#!/usr/bin/env bash
# Ensaio completo, em contêineres próprios: backup, desastre, restauração até o fim, até um momento
# e entrada no ar. Apaga tudo ao terminar. Leva uns 15 minutos.
#   API_IMAGE=quadraai-api infrastructure/backup/rehearsal/run.sh
# Com KEEP=1, os contêineres e volumes ficam.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export MSYS_NO_PATHCONV=1 COMPOSE_PROGRESS=quiet

P=quadraai-backup-test
export COMPOSE_PROJECT_NAME=$P BACKUP_IMAGE=$P-db API_IMAGE=${API_IMAGE:-quadraai-api}
export DB_VOLUME=$P-db BACKUP_METRICS_VOLUME=$P-metrics RESTORE_VOLUME=$P-restore
export BACKUP_S3_ENDPOINT=storage BACKUP_S3_REGION=us-east-1 BACKUP_S3_BUCKET=backups
export BACKUP_S3_ACCESS_KEY=rehearsal DB_SHARED_BUFFERS=256MB
BACKUP_S3_SECRET_KEY=$(openssl rand -hex 24)
BACKUP_CIPHER_PASS=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_PRIVATE_KEY_B64=$(openssl genpkey -algorithm ed25519 | base64 | tr -d '\r\n')
DATA_ENCRYPTION_KEYS=$(openssl rand 32 | base64 | tr '+/' '-_' | tr -d '\r\n')
export BACKUP_S3_SECRET_KEY BACKUP_CIPHER_PASS POSTGRES_PASSWORD JWT_PRIVATE_KEY_B64 DATA_ENCRYPTION_KEYS
export MEDIA_S3_ENDPOINT_URL=https://storage MEDIA_S3_REGION=us-east-1 MEDIA_S3_BUCKET=media
export MEDIA_S3_ACCESS_KEY=$BACKUP_S3_ACCESS_KEY MEDIA_S3_SECRET_KEY=$BACKUP_S3_SECRET_KEY
export MEDIA_COPY_S3_BUCKET=media-copy MEDIA_COPY_MAX_DELETE=5

dc() { docker compose -f infrastructure/backup/compose.yml -f infrastructure/backup/rehearsal/compose.yml --profile restore "$@"; }
sql() { docker exec -i $P-db-1 psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d quadraai "$@"; }
# Consulta o volume restaurado, sem rede.
restored() {
    RESTORE_VOLUME=$1 dc up -d --wait restored-db >/dev/null 2>&1 || true
    until docker exec $P-restored-db-1 pg_isready -q -U postgres; do sleep 1; done
    docker exec $P-restored-db-1 psql -XAtq -U postgres -d quadraai -c "$2"
    dc rm -fsv restored-db >/dev/null 2>&1
}
say() { printf '\n### %s  %s\n' "$(date -u +%T)" "$*"; }
fail() { echo "FALHOU: $*"; exit 1; }
equal() {
    [ "$2" = "$3" ] || fail "$1: esperado '$3', veio '$2'"
    echo "ok: $1 ($2)"
}
clean() {
    dc down --volumes --remove-orphans >/dev/null 2>&1 || true
    docker volume ls -q | grep "^$P" | xargs -r docker volume rm >/dev/null 2>&1 || true
}
finish() {
    status=$?
    [ -n "${KEEP:-}" ] || clean
    exit $status
}
trap finish EXIT
clean

COUNTS="SELECT string_agg(t || '=' || n, ' ' ORDER BY t) FROM (SELECT 'customers' t, count(*) n FROM customers
  UNION ALL SELECT 'reservations', count(*) FROM reservations UNION ALL SELECT 'payments', count(*) FROM payments
  UNION ALL SELECT 'history', count(*) FROM reservation_status_history
  UNION ALL SELECT 'allocations', count(*) FROM court_allocations) x"
# O que a anonimização deixa: o cadastro, as sobras nas reservas e nos pagamentos.
person() {
    echo "SELECT name, phone, email, notes, is_blocked, anonymized_at, version,
      (SELECT count(*) FROM reservations r WHERE r.customer_id = c.id
        AND num_nonnulls(customer_notes, internal_notes, cancel_reason, contact_email) > 0),
      (SELECT count(*) FROM reservation_status_history h JOIN reservations r ON r.id = h.reservation_id
        WHERE r.customer_id = c.id AND h.reason IS NOT NULL),
      (SELECT count(*) FROM payments p JOIN reservations r ON r.id = p.reservation_id
        WHERE r.customer_id = c.id AND p.void_reason IS NOT NULL),
      (SELECT count(*) FROM recurring_reservations f WHERE f.customer_id = c.id AND f.ended_at IS NULL) FROM customers c WHERE id = '$1'"
}
marker() { sql -c "INSERT INTO customers (tenant_id, name) SELECT id, '$1' FROM tenants WHERE slug = 'arenaalpha'"; }

say "Preparando"
dc build db 2>&1 | tail -n 1
dc up -d storage
for bucket in backups media media-copy; do
    until dc run --rm -T --no-deps -e RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=false --entrypoint rclone restore mkdir "backup:$bucket" 2>/dev/null; do sleep 1; done
done
dc up -d --wait db db-backup
dc run --rm -T api sh -c "python -m quadraai.cli bootstrap-db && alembic upgrade head && python -m quadraai.cli seed-demo >/dev/null" 2>&1 | tail -n 3
time sql <infrastructure/backup/rehearsal/volume.sql >/dev/null
SCHEMA=$(sql -c "SELECT version_num FROM alembic_version")
echo "esquema $SCHEMA, $(sql -c "SELECT pg_size_pretty(pg_database_size('quadraai'))")"

say "Backup completo"
until ! docker exec $P-db-backup-1 pgrep -x pgbackrest >/dev/null; do sleep 1; done
time docker exec $P-db-backup-1 backup now full | grep -E 'size|completed|terminou|ERRO'
docker exec $P-db-backup-1 backup status

say "Mudanças depois do backup"
ALPHA=$(sql -c "SELECT id FROM tenants WHERE slug = 'arenaalpha'")
GONE=$(sql -c "SELECT customer_id FROM reservations WHERE tenant_id = '$ALPHA' AND starts_at > now() LIMIT 1")
# Com horário fixo e um pagamento cancelado, que a anonimização também trata.
sql -c "INSERT INTO recurring_reservations (tenant_id, court_id, modality_id, customer_id, starts_on, start_minute,
    duration_minutes, price_cents, price_breakdown, generated_until)
  SELECT tenant_id, court_id, modality_id, customer_id, current_date, 1380, 60, 12000, '[]', current_date
  FROM reservations WHERE customer_id = '$GONE' LIMIT 1;
  UPDATE payments SET voided_at = now(), voided_by = recorded_by, void_reason = 'Motivo fictício'
  WHERE reservation_id IN (SELECT id FROM reservations WHERE customer_id = '$GONE')"
marker "Antes do ponto"
sleep 3
POINT=$(sql -c "SELECT now()")
POINT_COUNTS=$(sql -c "$COUNTS")
sleep 3
marker "Depois do ponto"
echo "antes de anonimizar: $(sql -c "$(person "$GONE")")"
sql -c "UPDATE recurring_reservations SET ended_at = now() WHERE customer_id = '$GONE'"
dc run --rm -T api python - "$ALPHA" "$GONE" <infrastructure/backup/rehearsal/anonymize.py
PERSON=$(sql -c "$(person "$GONE")")
echo "anonimizado pela API: $PERSON"
sql -c "DELETE FROM payments WHERE tenant_id = '$ALPHA'"
LATEST_COUNTS=$(sql -c "$COUNTS")
echo "ponto: $POINT"
echo "contagem no ponto: $POINT_COUNTS"
echo "contagem no fim:   $LATEST_COUNTS"

# Sete minutos passam de um archive_timeout inteiro. Com menos de 70 segundos, a lista ainda não saiu.
say "Servidor perdido: as gravações seguem e o banco morre sem aviso"
end=$((SECONDS + ${WRITE_SECONDS:-420}))
while [ $SECONDS -lt $end ]; do
    sql -c "INSERT INTO customers (tenant_id, name) VALUES ('$ALPHA', 'Batida ' || now())"
    sleep 2
done
docker exec $P-db-backup-1 cat /var/lib/quadraai-backup/quadraai_backup.prom
LAST=$(sql -c "SELECT max(created_at) FROM customers WHERE name LIKE 'Batida%'")
WRITTEN=$(sql -c "SELECT count(*) FROM customers WHERE name LIKE 'Batida%'")
docker kill $P-db-1 $P-db-backup-1 >/dev/null
echo "última gravação aceita: $LAST"

say "Restauração até o fim"
time dc run --rm -T restore --schema "$SCHEMA"
equal "clientes de antes e de depois" "$(restored $RESTORE_VOLUME "SELECT string_agg(name, ', ' ORDER BY id) FROM customers WHERE name LIKE '% do ponto'")" "Antes do ponto, Depois do ponto"
equal "pagamentos apagados seguem apagados" "$(restored $RESTORE_VOLUME "SELECT count(*) FROM payments WHERE tenant_id = '$ALPHA'")" 0
equal "anonimizado" "$(restored $RESTORE_VOLUME "$(person "$GONE")")" "$PERSON"
echo "perda medida: $(restored $RESTORE_VOLUME "SELECT timestamptz '$LAST' - max(created_at) FROM customers WHERE name LIKE 'Batida%'")"

echo "gravações: $WRITTEN aceitas, $(restored $RESTORE_VOLUME "SELECT count(*) FROM customers WHERE name LIKE 'Batida%'") recuperadas"

say "Restauração até $POINT, para entrar no ar"
export RESTORE_VOLUME=$P-live
time dc run --rm -T restore --live --target "$POINT" --schema "$SCHEMA"
equal "só o cliente de antes" "$(restored $P-live "SELECT string_agg(name, ', ') FROM customers WHERE name LIKE '% do ponto' OR name LIKE 'Batida%'")" "Antes do ponto"
equal "contagem do ponto" "$(restored $P-live "$COUNTS")" "$POINT_COUNTS"
equal "anonimizado de novo" "$(restored $P-live "$(person "$GONE")")" "$PERSON"

say "Troca: o volume restaurado vira o banco em uso"
export DB_VOLUME=$P-live RESTORE_VOLUME=$P-again
dc up -d --wait db db-backup
dc run --rm -T api sh -c 'uvicorn --factory quadraai.main:create_app --port 8000 --log-level error >/dev/null 2>&1 &
    for _ in $(seq 30); do sleep 1; python -c "
import urllib.request as u
print(\"API sobre o banco restaurado:\", u.urlopen(\"http://127.0.0.1:8000/api/health/ready\").status)" 2>/dev/null && exit 0; done; exit 1'
marker "Depois da troca"
docker exec $P-db-backup-1 backup now full | grep -E 'terminou|ERRO'
marker "Depois do novo backup"
sql -c "SELECT pg_switch_wal()" >/dev/null
sleep 5

say "Nova restauração, a partir do banco que entrou no ar"
time dc run --rm -T restore --schema "$SCHEMA" | grep -E '^(==|OK|FALHA|ERRO)'
equal "história nova" "$(restored $P-again "SELECT string_agg(name, ', ' ORDER BY id) FROM customers WHERE name LIKE 'Depois %'")" "Depois da troca, Depois do novo backup"

say "Mídia"
rc() { dc exec -T db-backup rclone "$@"; }
for bucket in media media-copy; do rc backend versioning "backup:$bucket" Enabled; done
for n in 1 2 3; do head -c 200000 /dev/urandom | rc rcat "backup:media/tenants/$ALPHA/$n/foto.webp" 2>/dev/null; done
dc exec -T db-backup media check || echo "(esperado: ainda não há cópia)"
dc exec -T db-backup media copy
dc exec -T db-backup media check
rc deletefile "backup:media/tenants/$ALPHA/1/foto.webp"
equal "apagado volta pela versão antiga" "$(rc --s3-versions lsf -R "backup:media/tenants/$ALPHA/1" | grep -c foto)" 1

say "Repositório cifrado"
equal "lista legível sem a senha" "$(rc cat backup:backups/anonymizations | grep -ac "$ALPHA" || true)" 0
rc size backup:backups
say "Ensaio concluído"
