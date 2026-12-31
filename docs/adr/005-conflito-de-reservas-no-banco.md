# ADR-005: `court_allocations` com constraint de exclusão como fonte única de ocupação

Situação: aceita em 31/12/2026.

## Decisão

`court_allocations` com constraint de exclusão como fonte única de ocupação.

## Motivo

Verificar disponibilidade antes de inserir deixa uma janela em que duas requisições passam juntas. Uma trava consultiva funciona só se todo código lembrar de usá-la. O isolamento serializável exige repetir transações. A constraint vale para qualquer escrita, inclusive scripts e correções manuais.

## Alternativas descartadas

Verificar na aplicação, trava consultiva, isolamento serializável, constraint só em `reservations`.

## Custo aceito

Uma escrita a mais por reserva e um invariante a manter.
