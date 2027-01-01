FROM rclone/rclone:1.76.1 AS rclone

# Debian, e não Alpine: o pgBackRest vem do repositório oficial do PostgreSQL, que só atende Debian.
# Um backup físico só volta na mesma versão do PostgreSQL e do sistema. Não troque "trixie" sem reindexar.
FROM postgres:18-trixie
RUN apt-get update \
    && apt-get install --yes --no-install-recommends pgbackrest jq ca-certificates \
    && rm -rf /var/lib/apt/lists/* /etc/pgbackrest.conf \
    && install -d -o postgres -g postgres -m 755 /var/lib/quadraai-backup
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY infrastructure/backup/sql /usr/local/share/quadraai
COPY --chmod=755 infrastructure/backup/bin /usr/local/bin
