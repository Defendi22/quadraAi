# Teste de carga

Mede o sistema com as imagens e os limites de CPU e memória da produção, com dados fictícios em volume. Os resultados estão em [docs/testes-de-carga.md](../../docs/testes-de-carga.md).

**Nunca aponte para a produção.** Os scripts recusam o alvo se:

- `CARGA_ALVO` não repetir o domínio configurado;
- o domínio não terminar em `.test` nem tiver uma parte chamada `homologacao`, `staging` ou `carga`;
- o banco tiver uma arena que não começa com `carga-`.

## No computador

Precisa de Docker, Node e Git Bash ou Linux. Reserve 8 CPUs, 8 GB de memória e 10 GB de disco. A pasta guarda segredos descartáveis e resultados: use uma fora do repositório.

```bash
cd infrastructure/load
./run.sh prepare /tmp/carga          # 3 minutos: imagens, banco, 100 arenas e 880 mil reservas
./run.sh test /tmp/carga mix "Mistura 1x" FATOR=1
./run.sh clean /tmp/carga            # apaga contêineres, volumes e imagens do teste
```

Cada teste mostra uma tabela e a acrescenta em `results.md`, na pasta. O projeto do Docker se chama `quadraai-load-test` e usa as portas 8444 e 8480.

Feche o que usa processador antes de medir. Repita as medidas importantes.

## Cenários

| Comando depois de `./run.sh test <pasta>`                    | O que mede                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `mix "título" FATOR=3`                                       | O movimento de 100 arenas no horário de pico, multiplicado por 3                |
| `race "título" PESSOAS=50 RODADAS=10`                        | Muita gente no mesmo horário, pela página e no balcão. Falha se houver dois jogos |
| `mix "título" FATOR=1 VIZINHO=neighbor VIZINHO_IPS=1`        | O movimento normal, com um endereço insistindo na arena grande                  |
| `mix "título" FATOR=1 VIZINHO=logins PESSOAS=20`             | O movimento normal, com 20 entradas no painel ao mesmo tempo                    |

`AQUECER` e `MEDIR` mudam os segundos descartados no começo (30) e os medidos (90).

Outros comandos:

- `./run.sh distance <pasta> 1` simula 1 ms de distância entre a API e o banco. `0` desfaz.
- `CARGA_CPUS=0,1 ./run.sh compose <pasta> up --detach --wait api worker web nginx` põe tudo, menos o banco, em duas CPUs, como em um servidor pequeno.
- `./run.sh sql <pasta> "SELECT ..."` consulta o banco do teste. O `pg_stat_statements` é zerado a cada teste.

## Em homologação

O `run.sh` monta um ambiente local. Em um servidor de homologação, use as partes dele:

1. Comece com um banco vazio. O gerador recusa um banco com outras arenas.
2. Gere os dados no servidor, na pasta `infrastructure/production`, com a versão no ar em `IMAGE_TAG`:

   ```bash
   docker compose run --rm -v "$PWD/../load/seed:/load:ro" -e CARGA_ALVO=<domínio> \
     migrate python /load/seed.py data
   ```

3. Repita com `target` no lugar de `data` e guarde a saída em `target.json`, **até 5 minutos antes de cada teste**: as sessões valem 10 minutos.
4. Rode o k6 em **outra máquina**, na mesma região, com `target.json` em `/state`:

   ```bash
   docker run --rm -v "$PWD/k6:/k6:ro" -v "$PWD/estado:/state" \
     -e CARGA_ALVO=<domínio> -e FATOR=1 grafana/k6:2.4.0 run /k6/mix.js
   ```

5. De uma máquina só, todas as visitas chegam do mesmo endereço e batem nos limites. Aumente `BOOKING_RATE` no `.env` de homologação e espalhe o k6 por várias máquinas, ou aceite as recusas `429`. Diga no resultado qual foi a escolha.
6. Para a duração medida na API, junte o log: `docker logs --since 10m <contêiner da API> | node report.mjs <pasta> "título"`. Sem amostras de CPU, crie um `samples.txt` vazio na pasta.

`target.json` dá acesso às arenas do teste. Apague-o no fim.
