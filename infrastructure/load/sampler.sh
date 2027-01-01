#!/bin/sh
# Uso de CPU e memória de cada contêiner e conexões da API, a cada 2 segundos. Quem chama é o run.sh.
# Uso: sampler.sh nome=id ...
while :; do
    # Tempo desde que a máquina ligou: não anda para trás se alguém acertar o relógio.
    read -r now _ </proc/uptime
    for pair in "$@"; do
        dir=$(find /cgroup -maxdepth 4 -type d -name "*${pair#*=}*" 2>/dev/null | head -n 1)
        [ -n "$dir" ] || continue
        awk -v t="$now" -v name="${pair%%=*}" -v mem="$(cat "$dir/memory.current")" \
            -v oom="$(sed -n 's/^oom_kill //p' "$dir/memory.events")" '
            { v[$1] = $2 }
            END { print t, name, v["usage_usec"], v["nr_periods"], v["nr_throttled"], mem, oom }
        ' "$dir/cpu.stat"
    done
    echo "$now pool $(wget -qO- -T 2 http://api:9464/metrics 2>/dev/null |
        awk '/^quadraai_db_connections_in_use\{role="api"\}/ { print $2 }')"
    sleep 2
done
