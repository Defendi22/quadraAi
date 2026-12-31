# ADR-012: RLS sem `FORCE`, com papel não proprietário e verificação ao iniciar

Situação: aceita em 31/12/2026.

## Decisão

RLS sem `FORCE`, com papel não proprietário e verificação ao iniciar.

## Motivo

O dono das tabelas ignora o RLS quando não há `FORCE`. Por isso a API e o worker usam papéis próprios, sem posse e sem `BYPASSRLS`, e se recusam a iniciar se a conexão tiver qualquer um desses poderes. Só as migrations e a linha de comando usam o papel dono.

## Alternativas descartadas

`FORCE`, `BYPASSRLS` para tarefas.

## Custo aceito

O papel da conexão precisa ser verificado.
