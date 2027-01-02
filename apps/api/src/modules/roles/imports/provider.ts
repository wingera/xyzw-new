import { z } from "zod";
import * as c from "@xyzw/contracts";
import { conflict } from "../../../core/errors.js";
import {
  checkHost,
  validated,
  unavailable,
  upstreamError,
  type Exchange,
} from "../../../infrastructure/remote.js";
import { binding, external, fitName } from "./model.js";

export function createImportProvider(
  origin: string | undefined,
  serviceKey: string | undefined,
  exchange: Exchange,
) {
  function provider<S extends z.ZodType>(
    path: string,
    body: object,
    schema: S,
  ) {
    if (!origin || !serviceKey) throw unavailable();
    const url = new URL(path, origin);
    checkHost(url, [new URL(origin).hostname]);
    return validated(exchange(url, body, serviceKey), schema);
  }
  function sameOrigin(value: string) {
    const url = new URL(value);
    return (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search
    );
  }

  async function authorize(
    data: z.infer<typeof c.AuthorizedRolesSchema> & { grant: string },
    ids: string[],
    template: string,
  ) {
    const selected = ids.map((id) => {
      const role = data.items.find((r) => r.id === id);
      if (!role) throw conflict();
      return role;
    });
    const result = await provider(
      "/roles/authorize",
      { grant: data.grant, ids },
      z.strictObject({
        items: z
          .array(
            z.strictObject({
              id: c.AuthorizedRoleSchema.shape.id,
              rawToken: external.shape.rawToken,
            }),
          )
          .max(100),
      }),
    );
    if (!origin) throw unavailable();
    const issued = new Map(result.items.map((r) => [r.id, r.rawToken]));
    if (issued.size !== ids.length || result.items.length !== ids.length)
      throw upstreamError();
    return selected.map(({ id, server, name, power }) => {
      const rawToken = issued.get(id);
      if (!rawToken) throw upstreamError();
      const label = template.replace(/\{(server|name)\}/g, (_, key: string) =>
        key === "server" ? server : name,
      );
      return {
        id,
        power,
        input: external.parse({ name: fitName(label), server, rawToken }),
        bind: { grant: data.grant, origin },
      };
    });
  }

  const servers = (account: z.infer<typeof binding>) =>
    provider("/roles/list", { grant: account.grant }, c.AuthorizedRolesSchema);
  return { provider, sameOrigin, authorize, servers };
}
