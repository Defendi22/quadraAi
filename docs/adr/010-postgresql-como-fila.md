# ADR-010: PostgreSQL como fila (outbox), sem Redis no MVP

Situação: aceita em 31/12/2026.

## Decisão

PostgreSQL como fila (outbox), sem Redis no MVP.

## Alternativas descartadas

Celery ou RQ com Redis.

## Custo aceito

Atraso de segundos nas tarefas.
