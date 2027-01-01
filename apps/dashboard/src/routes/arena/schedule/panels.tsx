import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { courtsQuery, modalitiesQuery } from "@/api/arena";
import type { ReservationDetail } from "@/api/reservations";
import type { Arena } from "../../tenant";
import { BookingSheet } from "./booking-sheet";
import { ReservationSheet } from "./reservation-sheet";

/** A reserva aberta fica no endereço, para o link levar direto a ela. */
export function useOpenReservation() {
  const [params, setParams] = useSearchParams();
  const open = (id: string | undefined) =>
    setParams(
      (current) => {
        if (id) current.set("reserva", id);
        else current.delete("reserva");
        return current;
      },
      { replace: true },
    );
  return [params.get("reserva") ?? undefined, open] as const;
}

/** A reserva aberta e, a partir dela, o reagendamento. */
export function ReservationPanel({ arena }: { arena: Arena }) {
  const [id, open] = useOpenReservation();
  const [moving, setMoving] = useState<ReservationDetail>();
  const courts = useQuery({ ...courtsQuery(arena.tenant.id), enabled: !!moving });
  const modalities = useQuery({ ...modalitiesQuery(arena.tenant.id), enabled: !!moving });
  if (!id) return null;
  if (moving?.id === id && courts.data && modalities.data) {
    return (
      <BookingSheet
        arena={arena}
        courts={courts.data}
        modalities={modalities.data}
        start={{ date: "" }}
        reservation={moving}
        onClose={() => setMoving(undefined)}
        onSaved={() => setMoving(undefined)}
      />
    );
  }
  return (
    <ReservationSheet
      arena={arena}
      id={id}
      onClose={() => {
        setMoving(undefined);
        open(undefined);
      }}
      onReschedule={setMoving}
    />
  );
}
