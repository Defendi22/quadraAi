import { Button } from "@quadraai/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { setPublished } from "@/api/landing";
import { setupQuery } from "@/api/settings";
import { ConfirmDialog } from "@/components/confirm";
import { list } from "@/lib/format";
import type { Arena } from "../../tenant";
import { stepTitle } from "../setup";

/** Diz se a página está no ar e deixa mudar isso. */
export function Publication({ arena }: { arena: Arena }) {
  const { context, readOnly } = arena;
  const published = context.published_at !== null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-sm">
        {published
          ? "Ela está no ar. O que você salvar aparece na hora."
          : "Ela ainda não está no ar. Monte com calma: só a sua equipe vê a prévia."}
      </p>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {published && context.public_url && (
          <Button variant="outline" asChild>
            <a href={context.public_url} target="_blank" rel="noreferrer">
              Abrir a página
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        )}
        {!readOnly && (published ? <Unpublish arena={arena} /> : <Publish arena={arena} />)}
      </div>
    </div>
  );
}

function Publish({ arena }: { arena: Arena }) {
  const { id } = arena.tenant;
  const setup = useQuery(setupQuery(id));
  const missing = (setup.data ?? []).filter((step) => !step.done && step.key !== "publish");
  const address = arena.context.public_url && new URL(arena.context.public_url).host;
  return (
    <ConfirmDialog
      title="Publicar a página?"
      text={
        <>
          Qualquer pessoa vai poder abrir {address ?? "o endereço da arena"}, e ela vai poder
          aparecer nas buscas.
          {missing.length > 0 && (
            <span className="mt-3 block">
              Ainda falta preencher: {list(missing.map((step) => stepTitle(step.key)))}.
            </span>
          )}
        </>
      }
      confirm="Publicar"
      positive
      run={() => setPublished(id, true)}
      trigger={<Button type="button">Publicar página</Button>}
    />
  );
}

function Unpublish({ arena }: { arena: Arena }) {
  return (
    <ConfirmDialog
      title="Tirar a página do ar?"
      text="Quem abrir o endereço vai ver só o nome da arena. Nada do que você montou é apagado, e dá para publicar de novo quando quiser."
      confirm="Tirar do ar"
      run={() => setPublished(arena.tenant.id, false)}
      trigger={
        <Button type="button" variant="outline">
          Tirar do ar
        </Button>
      }
    />
  );
}
