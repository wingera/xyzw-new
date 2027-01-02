import { createHash, randomUUID } from "node:crypto";
import type { ImportAccess } from "../../../ports/taskControl.js";
import { and, asc, eq, isNull, lte } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import type { RoleImportStore } from "../roles.service.js";
import { paused, readSettings } from "../settings.js";
import { H5_BIN_MAX_BYTES } from "@xyzw/protocol";
import type { GameProtocolAdapter } from "@xyzw/shared";
import type { Db } from "../../../db/client.js";
import { roles as roleTable, type Role } from "../../../db/schema/roles.js";
import { bindings, scannedRoles } from "../../../db/schema/game.js";
import { bins } from "../../../db/schema/workbench.js";
import { iso } from "../../../core/time.js";
import { conflict } from "../../../core/errors.js";
import { seal, unseal, sealBytes } from "../../../infrastructure/crypto.js";
import { h5Identity } from "../../bins/h5Bin.js";
import {
  accountBin,
  currentGameProfile,
  roleLoginToken,
  type DirectRole,
} from "../../wechat/direct.js";
import {
  binMetadata,
  accountDigest,
  linkRoleFile,
  matchingRoleFiles,
  recordScanIdentity,
  refreshScannedBin,
  sameImportedRole,
  saveScannedBin,
} from "../../wechat/roleFiles.js";
import { binImportConflict, type DirectAccount } from "../../wechat/binDirect.js";
import type { HttpTransport } from "../../../infrastructure/transport.js";
import type { Logger } from "pino";
import { binding, external, fitName, type Entry } from "./model.js";

type ImportDependencies = RoleImportStore & {
  db: Db;
  key: string;
  origin?: string;
  tasks: Omit<ImportAccess, "reserveDirectScan">;
  log: Pick<Logger, "warn">;
  adapter: GameProtocolAdapter;
  wechatTransport: HttpTransport;
};

export function createRoleImporter({
  db, key, origin, tasks, log, adapter, wechatTransport, insert, summary,
}: ImportDependencies) {
  function checkRoleAvailable(owner: string, gameRoleId: string) {
    const existing = db
      .select({ role: roleTable, serverId: scannedRoles.serverId })
      .from(roleTable)
      .innerJoin(scannedRoles, eq(scannedRoles.roleId, roleTable.id))
      .where(
        and(
          eq(roleTable.userId, owner),
          isNull(roleTable.deletedAt),
          eq(scannedRoles.gameRoleId, gameRoleId),
        ),
      )
      .all();
    for (const { role } of existing) {
      const state = tasks.h5State(role);
      if (state === "paused") binImportConflict(log, "role_paused", { state });
      if (state !== "ready") binImportConflict(log, "role_busy", { state });
    }
    return existing;
  }

  function hasMatchingLinkedBin(role: Role) {
    const linked = and(eq(bins.userId, role.userId), eq(bins.roleId, role.id));
    const files = db
      .select({ id: bins.id, size: bins.sizeBytes })
      .from(bins)
      .where(and(linked, lte(bins.sizeBytes, H5_BIN_MAX_BYTES)))
      .orderBy(asc(isNull(bins.scanGameRoleId)), bins.id)
      .limit(100)
      .all();
    let remaining = H5_BIN_MAX_BYTES;
    for (const { id, size } of files) {
      if (size > remaining) continue;
      remaining -= size;
      if (h5Identity(db, key, role, { binId: id }).state === "matched")
        return true;
    }
    return false;
  }

  // Provider selection IDs are scoped to the issuing origin and grant, not game role IDs.
  function providerRoles(owner: string, grant: string) {
    const matches = new Map<string, string>();
    const candidates = db
      .select({ id: roleTable.id, encrypted: bindings.encrypted })
      .from(bindings)
      .innerJoin(roleTable, eq(roleTable.id, bindings.roleId))
      .where(and(eq(roleTable.userId, owner), isNull(roleTable.deletedAt)))
      .all();
    for (const candidate of candidates) {
      const linked = binding.parse(
        JSON.parse(
          unseal(
            key,
            "binding:" + owner + ":" + candidate.id,
            candidate.encrypted,
          ),
        ),
      );
      if (linked.origin !== origin || linked.grant !== grant) continue;
      if (matches.has(linked.id)) throw conflict();
      matches.set(linked.id, candidate.id);
    }
    return matches;
  }
  function save(owner: string, entries: Entry[], defaultDirect?: DirectAccount) {
    const saved = db.transaction(
      () => {
        const filesByAccount = new Map<DirectAccount, ReturnType<typeof matchingRoleFiles>>();
        const matchFiles = (src: DirectAccount) => {
          let cached = filesByAccount.get(src);
          if (!cached) {
            cached = matchingRoleFiles(db, key, owner, src);
            filesByAccount.set(src, cached);
          }
          return cached;
        };
        const active = and(
          eq(roleTable.userId, owner),
          isNull(roleTable.deletedAt),
        );
        const existing = db
          .select({
            id: roleTable.id,
            server: roleTable.server,
            name: roleTable.name,
            gameRoleId: roleTable.gameRoleId,
          })
          .from(roleTable)
          .where(active)
          .all();
        const names = new Set(
          existing.map((r) => JSON.stringify([r.server, r.name])),
        );
        const issued = entries[0]?.bind;
        const linked = issued ? providerRoles(owner, issued.grant) : undefined;
        return entries.map(
          ({ id, input, bind, avatarUrl, bin, power, upload, renew, direct: entryDirect }) => {
            const direct = entryDirect ?? defaultDirect;
            const account = direct
              ? accountDigest(key, owner, direct.combUser.uid)
              : null;
            const selected = direct?.roles.get(id);
            const providerRole = linked?.get(id);
            const slot = selected ? Math.floor(selected.serverId / 1_000_000) : undefined;
            const previous = selected
              ? sameImportedRole(db, key, owner, input, selected, account, (reason) =>
                  binImportConflict(log, reason, { slot }),
                )
              : providerRole
                ? tasks.role(owner, providerRole)
                : undefined;
            // Only an explicit rescan of a previously verified identity can
            // rotate its credential. Recheck after the asynchronous login.
            if (
              renew &&
              (!selected ||
                previous?.id !== renew.id ||
                previous.encrypted !== renew.encrypted ||
                (previous.gameRoleId && previous.gameRoleId !== selected.id) ||
                tasks.h5State(previous) !== "ready")
            )
              binImportConflict(log, "renew_state_changed", { slot });
            if (selected && !previous && existing.some((r) => r.gameRoleId === id))
              binImportConflict(log, "existing_role_server_conflict", { slot });
            let name = input.name;
            for (
              let index = 1;
              names.has(JSON.stringify([input.server, name]));
              index++
            ) {
              name = fitName(
                input.name,
                selected
                  ? ` · ${id.slice(-32)}${index === 1 ? "" : `-${index}`}`
                  : ` · ${index + 1}`,
              );
            }
            const role = previous
              ? undefined
              : insert(owner, { ...input, name });
            const target = previous ?? role;
            if (!target) throw conflict();
            names.add(JSON.stringify([target.server, target.name]));
            if (selected || Number.isSafeInteger(power))
              db.update(roleTable)
                .set({
                  encrypted: renew
                    ? seal(
                        key,
                        "role:" + owner + ":" + target.id,
                        input.rawToken,
                      )
                    : undefined,
                  gameRoleId: selected?.id,
                  power:
                    Number.isSafeInteger(power) && power != null && power >= 0
                      ? power
                      : undefined,
                  avatarUrl: avatarUrl ?? undefined,
                })
                .where(and(active, eq(roleTable.id, target.id)))
                .run();
            const refreshedTarget = selected ? { ...target, gameRoleId: selected.id } : target;
            if (direct && selected && bin) {
              const unique = [...direct.roles.values()].filter((c) => c.serverId === selected.serverId).length === 1;
              recordScanIdentity(db, refreshedTarget, selected, unique ? account : null);
              let linkedExisting = false;
              if (!hasMatchingLinkedBin(refreshedTarget)) {
                if (upload) {
                  const fileId = randomUUID();
                  const meta = binMetadata(key, owner, upload.bytes);
                  db.insert(bins)
                    .values({
                      id: fileId, userId: owner, roleId: refreshedTarget.id, filename: upload.filename,
                      sizeBytes: upload.bytes.length, sha256: createHash("sha256").update(upload.bytes).digest("hex"),
                      uploadedAt: iso(), encrypted: sealBytes(key, "bin:" + owner + ":" + fileId, upload.bytes),
                      ...(!meta.fileAccount && !meta.declaredRoleId ? { scanGameRoleId: selected.id } : {}),
                      ...meta,
                    })
                    .run();
                  const checked = h5Identity(db, key, refreshedTarget, { binId: fileId });
                  if (checked.state !== "matched")
                    binImportConflict(log, "upload_identity_unmatched", { fileState: checked.state, slot });
                } else if (linkRoleFile(db, refreshedTarget, matchFiles(direct).get(id))) linkedExisting = true;
                else saveScannedBin(db, key, refreshedTarget, selected.id, bin);
              }
              if (renew || linkedExisting) refreshScannedBin(db, key, refreshedTarget, selected, bin);
            }
            if (role && bind) {
              const encrypted = seal(
                key,
                "binding:" + owner + ":" + role.id,
                JSON.stringify({ grant: bind.grant, id, origin: bind.origin }),
              );
              db.insert(bindings).values({ roleId: role.id, encrypted }).run();
            }
            const status: c.RoleImportOutcome["status"] = role
              ? "imported"
              : renew
                ? "renewed"
                : "skipped";
            return {
              created: role,
              outcome: { candidateId: id, roleId: target.id, status },
            };
          },
        );
      },
      { behavior: "immediate" },
    );
    const created = saved.flatMap(({ created }) => (created ? [created] : []));
    created.forEach(tasks.roleChanged);
    return {
      items: created.map(summary),
      importedCount: created.length,
      skippedCount: saved.length - created.length,
      outcomes: saved.map(({ outcome }) => outcome),
    };
  }
  async function exchangeRoleEntry(
    owner: string,
    account: DirectAccount,
    role: DirectRole,
    template: string,
    buffers: Buffer[],
    recheck: () => void,
    renewScanned: boolean,
  ): Promise<Entry> {
    recheck();
    const saved = renewScanned
      ? checkRoleAvailable(owner, role.id).find((r) => r.serverId === role.serverId)?.role
      : undefined;
    let avatarUrl: string | null = null;
    const bin = accountBin(account.combUser, role.serverId);
    buffers.push(bin);
    const rawToken = await roleLoginToken(
      wechatTransport,
      bin,
      role.serverId,
      role.id,
      async (login, returnedId) => {
        if (returnedId && account.roles.has(returnedId)) return returnedId;
        recheck();
        checkRoleAvailable(owner, role.id);
        let verifyReason: string | undefined;
        const profile = await currentGameProfile(adapter, login, role.serverId, (diag) => {
          verifyReason = diag.label;
          log.warn({ event: "wechat.direct.verify_failed", ...diag });
        });
        avatarUrl = profile?.avatarUrl ?? null;
        return { roleId: profile?.gameRoleId, reason: verifyReason };
      },
      {
        allowMergedServer: true,
        onDiagnostic: (diag) => log.warn({ event: "wechat.direct.authuser_failed", ...diag }),
      },
    );
    const label = template.replace(/\{(server|name)\}/g, (_, key: string) =>
      key === "server" ? role.server : role.name,
    );
    const sameName = [...account.roles.values()].some(
      (other) => other.server === role.server && other.name === role.name && other.id !== role.id,
    );
    return {
      id: role.id,
      renew: saved && { id: saved.id, encrypted: saved.encrypted },
      avatarUrl,
      power: role.power,
      bin,
      direct: account,
      input: external.parse({
        name: fitName(label, sameName ? " · " + role.id : ""),
        server: role.server,
        rawToken,
      }),
    };
  }

  function bindingFor(owner: string, id: string) {
    const row = db.select().from(bindings).where(eq(bindings.roleId, id)).get();
    if (!row) return;
    const account = binding.parse(
      JSON.parse(
        unseal(
          key,
          "binding:" + owner + ":" + id,
          row.encrypted,
        ),
      ),
    );
    return account.origin === origin ? account : undefined;
  }

  function readLinkedServers(owner: string, id: string, directScan: boolean) {
    const current = tasks.role(owner, id);
    const scanRow = db
      .select()
      .from(scannedRoles)
      .where(eq(scannedRoles.roleId, id))
      .get();
    if (!scanRow) return;
    if (
      !directScan ||
      !scanRow.accountDigest ||
      paused(readSettings(db, current))
    )
      throw conflict();
    const rows = db
      .select({
        role: roleTable,
        id: scannedRoles.gameRoleId,
        serverId: scannedRoles.serverId,
      })
      .from(roleTable)
      .innerJoin(scannedRoles, eq(roleTable.id, scannedRoles.roleId))
      .where(
        and(
          eq(roleTable.userId, owner),
          isNull(roleTable.deletedAt),
          eq(scannedRoles.accountDigest, scanRow.accountDigest),
        ),
      )
      .limit(c.MAX_AUTHORIZED_ROLES + 1)
      .all();
    if (rows.length > c.MAX_AUTHORIZED_ROLES) throw conflict();
    return { rows, scanRow };
  }

  return { save, bindingFor, providerRoles, exchangeRoleEntry, readLinkedServers };
}
