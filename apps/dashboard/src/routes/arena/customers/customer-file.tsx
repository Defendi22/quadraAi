import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CustomerExport } from "@/api/customers";
import { phoneText } from "@/lib/contact";
import { formatDay, toSlug } from "@/lib/format";
import { methodLabels } from "@/lib/labels";
import { formatMoney } from "@/lib/money";
import { everyWeek, sourceLabels, statusLabels } from "@/lib/reservations";
import { clockIn, dateIn, weekdayNames, weekdayOf } from "@/lib/week";

/** Quem lê é o cliente, quase sempre no celular, e às vezes imprime. */
const css = `
:root { color-scheme: light; }
body { margin: 0 auto; max-width: 44rem; padding: 2rem 1.25rem 4rem; color: #16201b;
  background: #fff; font: 1rem/1.55 system-ui, sans-serif; overflow-wrap: anywhere; }
h1 { font-size: 1.6rem; line-height: 1.2; margin: 0 0 .5rem; }
h2 { font-size: 1.15rem; margin: 2.5rem 0 .75rem; }
p { margin: 0; }
.quiet { color: #55605a; }
dl { display: grid; grid-template-columns: minmax(8rem, 12rem) 1fr; gap: .4rem 1rem; margin: 0; }
dt { color: #55605a; }
dd { margin: 0; white-space: pre-line; }
ul { list-style: none; margin: 0; padding: 0; }
li { padding: .8rem 0; border-top: 1px solid #d9dfdb; break-inside: avoid; }
`;

function Rows({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl>
      {items.map(([label, value]) => (
        <div key={label} style={{ display: "contents" }}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CustomerDocument({ data }: { data: CustomerExport }) {
  const { customer, timezone, reservations, recurring } = data;
  const day = (iso: string) => formatDay(dateIn(timezone, iso));
  const clock = (iso: string) => clockIn(timezone, iso);
  return (
    <html lang="pt-BR">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`Dados de ${customer.name} em ${data.arena_name}`}</title>
        <style>{css}</style>
      </head>
      <body>
        <h1>{`Dados de ${customer.name}`}</h1>
        <p className="quiet">
          {`Cadastro, reservas, pagamentos e horários fixos em ${data.arena_name}. Gerado em ${day(data.exported_at)}, às ${clock(data.exported_at)}.`}
        </p>

        <h2>Cadastro</h2>
        <Rows
          items={[
            ["Nome", customer.name],
            ["Telefone", phoneText(customer.phone) || "Não informado"],
            ["E-mail", customer.email ?? "Não informado"],
            [
              "Recebe novidades",
              customer.marketing_consent_at
                ? `Sim, desde ${day(customer.marketing_consent_at)}`
                : "Não",
            ],
            ["Cadastro feito em", day(customer.created_at)],
            ...(customer.notes
              ? [["Observações da equipe", customer.notes] as [string, string]]
              : []),
            ...(customer.is_blocked
              ? [["Reserva pela página", "Bloqueada pela equipe"] as [string, string]]
              : []),
          ]}
        />

        <h2>Reservas</h2>
        {reservations.length === 0 ? (
          <p>Nenhuma reserva.</p>
        ) : (
          <ul>
            {reservations.map((item) => {
              const method =
                item.payment_method &&
                methodLabels[item.payment_method as keyof typeof methodLabels];
              const weekday = weekdayNames[weekdayOf(dateIn(timezone, item.starts_at))];
              return (
                <li key={item.code}>
                  <p>
                    <strong>
                      {`${day(item.starts_at)}, ${weekday}, ${clock(item.starts_at)} às ${clock(item.ends_at)}`}
                    </strong>
                  </p>
                  <p>{`${item.court_name}, ${item.modality_name}. ${statusLabels[item.status]}.`}</p>
                  <p>
                    {formatMoney(item.total_cents)}
                    {item.deposit_cents > 0 && `, com sinal de ${formatMoney(item.deposit_cents)}`}
                    {method && `. Pagamento: ${method}`}.
                  </p>
                  {item.contact_email && <p>{`E-mail informado: ${item.contact_email}.`}</p>}
                  {item.payments.map((entry, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a lista não muda.
                    <p key={index}>
                      {`${entry.kind === "refund" ? "Devolvido" : "Pago"} em ${formatDay(entry.paid_on)}: ${formatMoney(entry.amount_cents)}, ${methodLabels[entry.method]}.`}
                    </p>
                  ))}
                  <p className="quiet">
                    {`Código ${item.code}. Origem: ${sourceLabels[item.source].toLowerCase()}. Feita em ${day(item.created_at)}.`}
                    {item.cancelled_at && ` Cancelada em ${day(item.cancelled_at)}.`}
                  </p>
                  {item.staff_notes.map((note, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: a lista não muda.
                    <p key={index}>{`Anotação da equipe: ${note}`}</p>
                  ))}
                </li>
              );
            })}
          </ul>
        )}

        {recurring.length > 0 && (
          <>
            <h2>Horários fixos</h2>
            <ul>
              {recurring.map((item) => (
                <li key={`${item.starts_on} ${item.start_minute} ${item.court_name}`}>
                  <p>
                    <strong>{everyWeek(item)}</strong>
                  </p>
                  <p>{`${item.court_name}, ${item.modality_name}. ${formatMoney(item.price_cents)} por jogo.`}</p>
                  <p className="quiet">
                    {`Desde ${formatDay(item.starts_on)}`}
                    {item.ends_on ? ` até ${formatDay(item.ends_on)}.` : ", sem data para acabar."}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
      </body>
    </html>
  );
}

/** Uma página inteira em um arquivo só. O React escapa tudo que a pessoa ou a equipe digitou. */
export function customerFile(data: CustomerExport): { name: string; html: string } {
  const who = toSlug(data.customer.name) || "cliente";
  return {
    name: `dados-${who}-${dateIn(data.timezone, data.exported_at)}.html`,
    html: `<!doctype html>${renderToStaticMarkup(<CustomerDocument data={data} />)}`,
  };
}
