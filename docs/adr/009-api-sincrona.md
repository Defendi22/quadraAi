# ADR-009: API síncrona com psycopg 3

Situação: aceita em 31/12/2026.

## Decisão

API síncrona com psycopg 3.

## Alternativas descartadas

SQLAlchemy assíncrono.

## Custo aceito

Concorrência limitada pelo número de threads e réplicas.
