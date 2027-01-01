#!/usr/bin/env bash
# Implantação em produção. Guia em docs/runbooks/producao.md.
#   ./deploy.sh install <commit>     primeira vez: cria o banco e os papéis, e implanta
#   ./deploy.sh deploy <commit>      troca a versão
#   ./deploy.sh rollback             volta à última versão que funcionou
#   ./deploy.sh status               versão no ar e situação dos contêineres
#   ./deploy.sh create-admin --email <e-mail> --name <nome>
#   ./deploy.sh compose <...>        docker compose com a versão no ar, como "compose logs api"
#   ./deploy.sh remote               só para a chave SSH do GitHub Actions
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=${ENV_FILE:-.env}
state=${STATE_DIR:-state}
WAIT_SECONDS=${WAIT_SECONDS:-180}
# Hash completo de um commit. "latest" pode mudar de conteúdo, um commit não.
commit_pattern='^[0-9a-f]{40}$'

step() { echo "==> $*"; }
die() {
    echo "ERRO: $*" >&2
    exit 1
}
read_state() { cat "$state/$1" 2>/dev/null || true; }
compose() { docker compose --env-file "$ENV_FILE" "$@"; }
use_version() {
    [[ $1 =~ $commit_pattern ]] || die "a versão precisa ser o hash completo de um commit (40 caracteres)."
    export IMAGE_TAG=$1
}
use_current() {
    IMAGE_TAG=$(read_state current)
    [ -n "$IMAGE_TAG" ] || die "ainda não há versão implantada."
    export IMAGE_TAG
}

lock() {
    mkdir -p "$state"
    mkdir "$state/lock" 2>/dev/null ||
        die "outro deploy está em andamento. Se não está, apague a pasta $state/lock."
    trap 'rmdir "$state/lock"' EXIT
}

check() {
    step "Conferindo a configuração"
    ENV_FILE=$ENV_FILE bash check-env.sh || exit 1
    compose config --quiet || die "o Compose recusou a configuração."
}

pull() {
    step "Baixando as imagens de $IMAGE_TAG"
    compose --profile jobs pull --quiet --ignore-buildable ||
        die "não consegui baixar as imagens. O commit foi publicado? O servidor tem acesso ao registro? Nada mudou."
}

# Só existe quando o banco fica neste servidor (infrastructure/backup/compose.yml).
start_database() {
    local services
    services=$(compose config --services)
    [[ $'\n'$services$'\n' == *$'\n'db$'\n'* ]] || return 0
    step "Ligando o banco deste servidor"
    compose up --detach --wait db || die "o banco não ficou pronto. As aplicações não foram trocadas."
}

migrate() {
    step "Atualizando o banco"
    compose run --rm migrate ||
        die "a atualização do banco falhou. As aplicações não foram trocadas e seguem na versão anterior."
}

# Mostra o que aconteceu e como sair dali. Nada é desfeito sem uma pessoa decidir.
unhealthy() {
    compose ps --all || true
    compose logs --tail 30 "$@" || true
    if [ -n "$(read_state current)" ]; then
        die "a versão $IMAGE_TAG não funcionou e pode estar no ar. Volte agora com ./deploy.sh rollback"
    fi
    die "a versão $IMAGE_TAG não funcionou. Corrija a causa acima e rode de novo."
}

start() {
    echo "$IMAGE_TAG" >"$state/attempt"
    step "Trocando as aplicações"
    compose up --detach --wait --wait-timeout "$WAIT_SECONDS" api worker web || unhealthy api worker web

    # Sem o curinga, HTTPS não responde. Precisa existir antes de o Nginx abrir as portas.
    if ! compose run --rm --entrypoint test certificates -f /certificates/_plataforma.pem; then
        step "Emitindo o certificado da plataforma"
        compose run --rm certificates once || true
        compose run --rm --entrypoint test certificates -f /certificates/_plataforma.pem ||
            die "o certificado não saiu. Leia a mensagem acima e docs/runbooks/certificados.md."
    fi
    compose up --detach --wait --wait-timeout "$WAIT_SECONDS" nginx certificates || unhealthy nginx certificates
    # O que os arquivos extras acrescentam, como backup, não decide se a versão é boa.
    compose up --detach || unhealthy

    step "Conferindo o que está no ar"
    # O worker não tem verificação de saúde: basta não ter caído nos primeiros segundos.
    sleep 10
    local id
    id=$(compose ps --quiet worker)
    [ "$(docker inspect --format '{{.State.Running}} {{.RestartCount}}' "$id")" = "true 0" ] || unhealthy worker
    # O mesmo teste que o worker faz: nome, autoridade e validade, pela porta HTTPS do Nginx.
    if ! compose exec -T worker python -c "
import sys
from urllib.parse import urlsplit
from quadraai.core.config import get_settings
from quadraai.modules.domains.lookup import served_certificate
sys.exit(served_certificate(urlsplit(get_settings().dashboard_url).hostname) is None)"; then
        grep -qE '^ACME_SERVER=.' "$ENV_FILE" || unhealthy nginx certificates
        echo "AVISO: o certificado de ensaio está no ar. Troque pelo definitivo." >&2
    fi
}

finish() {
    local before
    before=$(read_state current)
    if [ "$before" != "$IMAGE_TAG" ]; then
        [ -z "$before" ] || echo "$before" >"$state/previous"
        echo "$IMAGE_TAG" >"$state/current"
    fi
    rm -f "$state/attempt"
    echo "$(date -u +%FT%TZ) $1 $IMAGE_TAG" >>"$state/history"
    # Ficam a versão no ar e a anterior. As outras encheriam o disco.
    docker image ls --format '{{.Repository}}:{{.Tag}}' |
        grep -E "^$(sed -n 's/^REGISTRY=//p' "$ENV_FILE" | tr -d '"\r')/quadraai-(api|web|nginx|certificates):[0-9a-f]{40}$" |
        grep -vE ":($IMAGE_TAG|$(read_state previous))$" | xargs -r docker image rm >/dev/null || true
    step "No ar: $IMAGE_TAG"
}

deploy() {
    use_version "${1:-}"
    lock
    check
    pull
    start_database
    if [ "${2:-}" = first ]; then
        grep -qE '^(DB_ADMIN|POSTGRES)_PASSWORD=.' "$ENV_FILE" || die "preencha DB_ADMIN_PASSWORD para a primeira instalação."
        # Uma vez só: depois disto a senha do administrador sai do servidor.
        if [ ! -f "$state/database-ready" ]; then
            step "Criando o banco e os papéis"
            compose run --rm bootstrap || die "não consegui preparar o banco. Nada foi implantado."
            touch "$state/database-ready"
        fi
    fi
    migrate
    start
    finish deploy
    if [ "${2:-}" = first ]; then
        echo "Agora apague o valor de DB_ADMIN_PASSWORD do .env e crie o Super Admin com ./deploy.sh create-admin"
    fi
}

rollback() {
    lock
    local target
    # Depois de um deploy que falhou, a última boa é a que consta como atual.
    if [ -f "$state/attempt" ]; then target=$(read_state current); else target=$(read_state previous); fi
    [ -n "$target" ] || die "não há versão anterior registrada."
    use_version "$target"
    check
    step "Voltando para $IMAGE_TAG. O banco fica como está"
    start
    finish rollback
}

command=${1:-}
[ $# -eq 0 ] || shift
case $command in
install) deploy "${1:-}" first ;;
deploy) deploy "${1:-}" ;;
rollback) rollback ;;
status)
    use_current
    if [ -f "$state/attempt" ]; then
        echo "ATENÇÃO: o deploy de $(read_state attempt) não terminou e ele pode estar no ar."
        echo "Última versão boa: $IMAGE_TAG"
    else
        echo "No ar: $IMAGE_TAG"
        echo "Anterior: $(read_state previous)"
    fi
    compose ps
    ;;
create-admin)
    use_current
    compose run --rm migrate python -m quadraai.cli create-platform-admin "$@"
    ;;
compose)
    use_current
    compose "$@"
    ;;
remote)
    # A chave do GitHub só chega aqui, com "deploy <commit>" ou "rollback". Nada mais é aceito.
    read -r action commit extra <<<"${SSH_ORIGINAL_COMMAND:-}"
    [ -z "${extra:-}" ] || die "comando recusado."
    case $action in
    deploy)
        [[ ${commit:-} =~ $commit_pattern ]] || die "comando recusado."
        # A configuração e as imagens saem do mesmo commit.
        git fetch --quiet origin && git checkout --quiet --detach "$commit" || die "não consegui trocar os arquivos para $commit."
        exec bash deploy.sh deploy "$commit"
        ;;
    rollback) exec bash deploy.sh rollback ;;
    *) die "comando recusado." ;;
    esac
    ;;
*)
    sed -n '2,10s/^# \{0,1\}//p' "$0"
    exit 2
    ;;
esac
