import { queryOptions } from "@tanstack/react-query";
import { api, call, type Schemas } from "./client";
import { queryClient } from "./queries";

export type Member = Schemas["StaffOutput"];
export type Invitation = Schemas["InvitationOutput"];
export type Role = Schemas["RoleOutput"];

const at = (tenantId: string) => ({ path: { tenant_id: tenantId } });

export const staffQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "staff"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/staff", { params: at(tenantId), signal })),
  });

export const rolesQuery = (tenantId: string) =>
  queryOptions({
    queryKey: ["tenant", tenantId, "roles"],
    queryFn: ({ signal }) =>
      call(api.GET("/api/v1/tenants/{tenant_id}/roles", { params: at(tenantId), signal })),
  });

/** Pessoas e convites mudam também o uso do plano. */
export const refreshStaff = (tenantId: string) =>
  Promise.all(
    ["staff", "context"].map((name) =>
      queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, name] }),
    ),
  );

export const refreshRoles = (tenantId: string) =>
  Promise.all(
    ["roles", "staff"].map((name) =>
      queryClient.invalidateQueries({ queryKey: ["tenant", tenantId, name] }),
    ),
  );
