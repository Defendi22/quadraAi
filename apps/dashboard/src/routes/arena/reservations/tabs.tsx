import { Tabs } from "@/components/tabs";
import { plural } from "@/lib/format";
import type { Arena } from "../../tenant";
import { useSkippedCount } from "./skipped";

export function ReservationTabs({ arena }: { arena: Arena }) {
  const skipped = useSkippedCount(arena);
  return (
    <Tabs
      label="Reservas"
      base={`${arena.base}/reservas`}
      items={[
        { path: "", label: "Reservas" },
        {
          path: "/fixos",
          label:
            skipped > 0
              ? `Horários fixos, ${plural(skipped, "aviso", "avisos")}`
              : "Horários fixos",
        },
      ]}
    />
  );
}
