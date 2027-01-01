#!/usr/bin/env bash
# Teste de carga. Guia em infrastructure/load/README.md. A pasta guarda segredos descartáveis e os
# resultados, e fica fora do repositório.
#   run.sh prepare <pasta>                      cria as imagens, liga tudo e gera os dados
#   run.sh test <pasta> <cenário> <título> [VAR=valor ...]   mede e acrescenta em results.md
#   run.sh speed <pasta>                        conta fixa, para comparar máquinas
#   run.sh distance <pasta> <ms>                atraso simulado entre a API e o banco
#   run.sh sql <pasta> <comando>                consulta no banco do teste
#   run.sh compose <pasta> <...>                docker compose do projeto de teste
#   run.sh clean <pasta>                        apaga contêineres, volumes e imagens do teste
set -euo pipefail
# No Windows, o Docker precisa do caminho com a unidade.
here=$(cd "$(dirname "$0")" && { pwd -W 2>/dev/null || pwd; })
action=${1:-}
dir=${2:?informe a pasta}
shift 2
mkdir -p "$dir"
dir=$(cd "$dir" && { pwd -W 2>/dev/null || pwd; })
export ENV_FILE=$dir/.env DNS_ENV_FILE=$dir/.env.dns STATE_DIR=$dir CERT_DIR=$dir/certificates
export CA_DIR=$dir/ca IMAGE_TAG=local
# Sem isto, o Git Bash reescreveria caminhos de dentro dos contêineres.
export MSYS_NO_PATHCONV=1
PROJECT=quadraai-load-test
ALPINE=alpine:3.22
# Os scripts recusam qualquer alvo que não repita este nome.
export CARGA_ALVO=quadraai-carga.test
cd "$here/../production"

compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f compose.yml -f ../load/compose.yml "$@"; }
container() { compose ps --quiet "$1"; }
sql() { compose exec -T postgres psql -U postgres -d quadraai -v ON_ERROR_STOP=1 "$@"; }

secrets() {
    [ ! -f "$ENV_FILE" ] || return 0
    mkdir -p "$CA_DIR" "$CERT_DIR"
    (
        cd "$CA_DIR"
        openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout ca.key -out bundle.pem \
            -subj "/CN=Autoridade da carga" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
        openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr \
            -subj "/CN=$CARGA_ALVO" 2>/dev/null
        printf 'subjectAltName=DNS:*.%s' "$CARGA_ALVO" >san.ext
        openssl x509 -req -in server.csr -CA bundle.pem -CAkey ca.key -CAcreateserial -days 30 \
            -extfile san.ext -out server.pem 2>/dev/null
        # Curva elíptica, como os certificados que o lego emite.
        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 \
            -keyout edge.key -out edge.pem -subj "/CN=$CARGA_ALVO" \
            -addext "subjectAltName=DNS:*.$CARGA_ALVO" 2>/dev/null
        cat edge.pem edge.key >"$CERT_DIR/_plataforma.pem"
        chmod 644 "$CERT_DIR/_plataforma.pem"
    )
    echo "CARGA=sem-credencial" >"$DNS_ENV_FILE"
    cat >"$ENV_FILE" <<ENV
REGISTRY=$PROJECT
BASE_DOMAIN=$CARGA_ALVO
CUSTOM_DOMAIN_IP=198.19.0.10
ACME_EMAIL=carga@example.com
ACME_DNS_PROVIDER=nenhum
DB_HOST=banco.$CARGA_ALVO
DB_SSLROOTCERT=/run/ca/bundle.pem
DB_ADMIN_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DB_API_PASSWORD=$(openssl rand -hex 24)
DB_WORKER_PASSWORD=$(openssl rand -hex 24)
DB_PLATFORM_PASSWORD=$(openssl rand -hex 24)
S3_ENDPOINT_URL=https://arquivos.$CARGA_ALVO
S3_REGION=us-east-1
S3_ACCESS_KEY=$(openssl rand -hex 10)
S3_SECRET_KEY=$(openssl rand -hex 24)
S3_UPLOADS_BUCKET=carga-envios
S3_MEDIA_BUCKET=carga-midia
SMTP_HOST=correio.$CARGA_ALVO
SMTP_PORT=1025
SMTP_USER=carga
SMTP_PASSWORD=$(openssl rand -hex 12)
MAIL_FROM="QuadraAI <nao-responda@$CARGA_ALVO>"
JWT_PRIVATE_KEY_B64=$(openssl genpkey -algorithm ed25519 | base64 -w0)
JWT_PREVIOUS_PUBLIC_KEYS={}
DATA_ENCRYPTION_KEYS=$(openssl rand 32 | base64 | tr '+/' '-_')
CARGA_SENHA=$(openssl rand -hex 16)
ENV
    chmod 600 "$ENV_FILE"
}

build() {
    local name
    for name in api web nginx; do
        docker build --quiet --file "$here/../docker/$name.Dockerfile" \
            --tag "$PROJECT/quadraai-$name:local" "$here/../.."
    done
}

prepare() {
    secrets
    build
    compose up --detach --wait postgres mail
    compose run --rm bootstrap
    compose run --rm migrate
    sql -q -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
    compose up --detach --wait api worker web nginx
    compose run --rm -T migrate python /load/seed.py data
}

# Uma conta fixa, em ms. Um processador que esquenta ou economiza energia muda de velocidade, e só dá
# para comparar dois testes, ou duas máquinas, com este número parecido.
speed() {
    compose exec -T api python -c "
import time
def once():
    start, total = time.perf_counter(), 0
    for i in range(3_000_000): total += i * i
    return time.perf_counter() - start
print(round(sorted(once() for _ in range(5))[2] * 1000))"
}

run_test() {
    local scenario=$1 title=$2 before pace ids=() name settings=()
    shift 2
    [ -f "$here/k6/$scenario.js" ] || { echo "ERRO: não existe o cenário $scenario." >&2; exit 1; }
    for name in "$@"; do settings+=(-e "$name"); done
    compose run --rm -T migrate python /load/seed.py target >"$dir/target.json"
    sql -qAt -c "SELECT pg_stat_statements_reset()" >/dev/null
    pace=$(speed)
    before=$(docker logs "$(container api)" 2>/dev/null | wc -l)
    docker rm --force "$PROJECT-sampler" "$PROJECT-k6" "$PROJECT-neighbor" >/dev/null 2>&1 || true
    settings+=(-e CARGA_ALVO -e ALVO_ENDERECO=198.19.0.10:8443)
    compose run --detach --no-deps --name "$PROJECT-k6" "${settings[@]}" k6 "/k6/$scenario.js" >/dev/null
    # VIZINHO=neighbor ou VIZINHO=logins: outro gerador, com poucos endereços, ao mesmo tempo.
    for name in "$@"; do
        [[ $name == VIZINHO=* ]] || continue
        compose run --detach --no-deps --name "$PROJECT-neighbor" "${settings[@]}" -e RESUMO=/state/neighbor.json \
            -e REDE=198.19.96.0/20 -e IPS="198.19.96.1-198.19.96.$(printf '%s\n' VIZINHO_IPS=1 "$@" | sed -n 's/^VIZINHO_IPS=//p' | tail -n 1)" \
            k6 "/k6/${name#VIZINHO=}.js" >/dev/null
    done
    for name in api web nginx worker postgres; do ids+=("$name=$(container $name)"); done
    docker run --detach --name "$PROJECT-sampler" --cgroupns host --network "${PROJECT}_default" \
        --volume /sys/fs/cgroup:/cgroup:ro --volume "$here/sampler.sh:/sampler.sh:ro" \
        "$ALPINE" sh /sampler.sh "${ids[@]}" "gerador=$(docker inspect --format '{{.Id}}' "$PROJECT-k6")" >/dev/null
    docker wait "$PROJECT-k6" >/dev/null
    docker logs "$PROJECT-k6" >"$dir/k6.log" 2>&1
    if docker wait "$PROJECT-neighbor" >/dev/null 2>&1; then
        docker logs "$PROJECT-neighbor" >"$dir/neighbor.log" 2>&1
        docker rm --force "$PROJECT-neighbor" >/dev/null
    fi
    docker logs "$PROJECT-sampler" >"$dir/samples.txt" 2>/dev/null
    docker rm --force "$PROJECT-sampler" "$PROJECT-k6" >/dev/null
    grep -v "Insecure\|^$" "$dir/k6.log" | tail -n 5 || true
    docker logs "$(container api)" 2>/dev/null | tail -n "+$((before + 1))" | node "$here/report.mjs" "$dir" "$title"
    # Depois de cada teste: nenhuma reserva sem quadra ocupada, nem o contrário.
    sql -qAt -F ' ' -c "SELECT 'Diferenças entre reservas e alocações:', count_allocation_mismatches()" \
        -c "SELECT 'Impasses no banco desde o início:', deadlocks FROM pg_stat_database WHERE datname = 'quadraai'" \
        -c "SELECT 'E-mails e avisos na fila:', count(*) FROM outbox_events WHERE status = 'pending'" |
        tee -a "$dir/results.md"
    echo "Conta fixa na CPU da API: $pace ms antes, $(speed) ms depois" | tee -a "$dir/results.md"
}

distance() {
    docker run --rm --network "container:$(container postgres)" --cap-add NET_ADMIN "$ALPINE" sh -c \
        "apk add --quiet iproute2-tc && { tc qdisc del dev eth0 root 2>/dev/null; [ $1 = 0 ] || tc qdisc add dev eth0 root netem delay ${1}ms; }"
}

clean() {
    docker rm --force "$PROJECT-sampler" "$PROJECT-k6" "$PROJECT-neighbor" >/dev/null 2>&1 || true
    compose --profile jobs --profile nunca down --volumes --remove-orphans
    docker image rm "$PROJECT"/quadraai-{api,web,nginx}:local
}

case $action in
prepare) prepare ;;
build) build ;;
test) run_test "$@" ;;
speed) speed ;;
distance) distance "$@" ;;
sql) sql -c "$1" ;;
compose) compose "$@" ;;
clean) clean ;;
*) sed -n '2,11s/^# \{0,1\}//p' "$here/run.sh" && exit 2 ;;
esac
