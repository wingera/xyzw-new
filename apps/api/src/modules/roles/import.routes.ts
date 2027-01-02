import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { GameProtocolAdapter } from "@xyzw/shared";
import type { Env } from "../../config/env.js";
import type { Db } from "../../db/client.js";
import { roles as roleTable, type Role } from "../../db/schema/roles.js";
import { scannedRoles } from "../../db/schema/game.js";
import type { Scheduler } from "../../scheduler/tasks.js";
import { identity, type Sessions } from "../../plugins/auth.js";
import { iso } from "../../core/time.js";
import { ApiError, missing, conflict } from "../../core/errors.js";
import { success, response } from "../../http/response.js";
import { upload, multipartOptions, readBinBatch } from "../../http/binUpload.js";
import multipart from "@fastify/multipart";
import { unsealBytes } from "../../infrastructure/crypto.js";
import { paused, readSettings } from "./settings.js";
import {
  AccountExchangeError,
  createQrCode,
  exchangeLogin,
  GameResponseError,
  listGameRoles,
  pollQrCode,
} from "../wechat/direct.js";
import { accountDigest } from "../wechat/roleFiles.js";
import { previewContext } from "../wechat/binPreview.js";
import {
  binImportConflict,
  previewStandaloneBatchBins,
  previewStandaloneSingleBin,
  type BinImportSession,
  type DirectAccount,
} from "../wechat/binDirect.js";
import type { HttpTransport } from "../../infrastructure/transport.js";
import {
  checkHost,
  validated,
  unavailable,
  upstreamError,
  type Exchange,
} from "../../infrastructure/remote.js";
import { external, grant, type Entry } from "./imports/model.js";
import { createImportProvider } from "./imports/provider.js";
import { createRoleImporter, type ImportAccess } from "./imports/roleImport.service.js";

type Scan = {
  session: string;
  expiresAt: string;
  mode: "proxy" | "direct";
  handle?: string;
  uuid?: string;
  busy: boolean;
  approved: boolean;
  releaseScan?: () => void;
  failure?: string;
  direct?: DirectAccount;
};
export function importRoutes(
  instance: FastifyInstance,
  db: Db,
  env: Env,
  adapter: GameProtocolAdapter,
  tasks: ImportAccess & Pick<Scheduler, "reserveDirectScan">,
  auth: Sessions,
  exchange: Exchange,
  wechatTransport: HttpTransport,
  insert: (owner: string, input: c.CreateRoleRequest) => Role | undefined,
  summary: (role: Role) => c.RoleSummary,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    config = { rateLimit: { max: 5, timeWindow: "1 minute" } };
  app.post(
    "/api/v1/roles/import-url-proxy",
    {
      config,
      schema: {
        headers,
        body: c.ImportUrlSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      if (!env.IMPORT_ALLOWED_HOSTS) throw unavailable();
      const url = new URL(req.body.url);
      checkHost(url, env.IMPORT_ALLOWED_HOSTS);
      const remote = await validated(exchange(url), external);
      const row = insert(auth.current(req).user.id, {
        ...remote,
        name: req.body.name ?? remote.name,
        server: req.body.server ?? remote.server,
      });
      if (!row) throw conflict();
      tasks.roleChanged(row);
      return success(req, summary(row));
    },
  );
  const scans = new Map<string, Scan>();
  const binPreviews = new Map<string, BinImportSession>();
  const base = "/api/v1/wechat-proxy",
    byId = base + "/:scanId",
    params = c.ScanParamsSchema;
  const origin = env.AUTHORIZED_GAME_ORIGIN;
  const { provider, sameOrigin, authorize, servers } = createImportProvider(
    origin, env.AUTHORIZED_GAME_KEY, exchange,
  );
  const { save, bindingFor, providerRoles, exchangeRoleEntry } = createRoleImporter({
    db, key: env.TOKEN_ENCRYPTION_KEY, origin, tasks, log: app.log,
    adapter, wechatTransport, insert, summary,
  });
  // A configured authorization service stays authoritative. Otherwise the
  // built-in WeChat/Hortor scan chain handles the flow directly.
  const directScan = !origin && env.WECHAT_DIRECT_SCAN;
  const authorizedService = !!origin && !!env.AUTHORIZED_GAME_KEY;
  const scanMode = directScan
    ? "direct"
    : authorizedService
      ? "authorized_service"
      : "unavailable";
  app.get(
    base + "/availability",
    { schema: { response: response(c.WechatAvailabilitySchema) } },
    async (req) =>
      success(req, {
        configured: authorizedService || directScan,
        mode: scanMode,
        supportsBinImport: directScan,
        supportsRescanRenewal: directScan,
      }),
  );
  const cleanup = setInterval(() => {
    const now = iso();
    for (const [id, s] of scans) if (s.expiresAt <= now) scans.delete(id);
    for (const [sid, p] of binPreviews) if (p.expiresAt <= now) binPreviews.delete(sid);
  }, 30000).unref();
  app.addHook("onClose", async () => {
    clearInterval(cleanup);
    scans.clear();
    binPreviews.clear();
  });
  app.post(
    base + "/qrconnect",
    { config, schema: { headers, response: response(c.ScanStartSchema) } },
    async (req) => {
      const session = identity(req).session.id;
      if (scans.size >= 1000) throw conflict();
      if (directScan) {
        const qr = await createQrCode(wechatTransport);
        const scanId = randomUUID(),
          expiresAt = iso(Date.now() + 180000);
        for (const [id, s] of scans)
          if (s.session === session) scans.delete(id);
        scans.set(scanId, {
          session,
          expiresAt,
          mode: "direct",
          uuid: qr.uuid,
          busy: false,
          approved: false,
        });
        return success(req, { scanId, qrUrl: qr.qrUrl, expiresAt });
      }
      const row = await provider(
        "/wechat/qr",
        {},
        z.strictObject({
          handle: grant,
          qrUrl: z.url().refine(sameOrigin),
          expiresAt: z.iso.datetime(),
        }),
      );
      auth.current(req);
      const scanId = randomUUID(),
        expiresAt = iso(
          Math.min(Date.parse(row.expiresAt), Date.now() + 180000),
        );
      if (expiresAt <= iso()) throw upstreamError();
      for (const [id, s] of scans) if (s.session === session) scans.delete(id);
      scans.set(scanId, {
        session,
        expiresAt,
        mode: "proxy",
        handle: row.handle,
        busy: false,
        approved: false,
      });
      return success(req, { scanId, qrUrl: row.qrUrl, expiresAt });
    },
  );
  function scan(req: FastifyRequest, id: string) {
    const row = scans.get(id);
    if (!row || row.session !== auth.current(req).session.id) throw missing();
    if (row.expiresAt <= iso()) throw conflict();
    return row;
  }
  app.get(
    byId + "/status",
    {
      config: { rateLimit: { max: 45, timeWindow: "1 minute" } },
      schema: { params, response: response(c.ScanStatusSchema) },
    },
    async (req) => {
      const id = req.params.scanId;
      const row = scan(req, id);
      if (row.approved) return success(req, { status: "approved" as const });
      if (row.failure) throw new ApiError(502, "PROTOCOL_ERROR", row.failure);
      if (row.busy) return success(req, { status: "pending" as const });
      row.busy = true;
      try {
        if (row.mode === "direct") {
          if (!row.uuid) throw upstreamError();
          const poll = await pollQrCode(wechatTransport, row.uuid);
          if (poll.status === "expired") {
            scans.delete(id);
            return success(req, { status: "expired" as const });
          }
          if (poll.status === "pending")
            return success(req, { status: "pending" as const });
          const fail = (message: string): never => {
            row.failure = message;
            throw new ApiError(502, "PROTOCOL_ERROR", message);
          };
          const combUser = await exchangeLogin(
            wechatTransport,
            poll.code,
          ).catch((error: unknown) =>
            fail(
              error instanceof AccountExchangeError
                ? error.message
                : "微信授权换取游戏账号失败，请重新扫码。",
            ),
          );
          const roles = await listGameRoles(wechatTransport, combUser, (diag) =>
            app.log.warn({ event: "wechat.direct.serverlist_failed", ...diag }),
          ).catch((error: unknown) =>
            fail(
              error instanceof GameResponseError
                ? "读取角色列表失败。" + error.message
                : "微信授权已完成，读取游戏角色列表失败，请稍后重新扫码。",
            ),
          );
          const current = scan(req, id);
          current.direct = {
            combUser,
            roles: new Map(roles.map((item) => [item.id, item])),
          };
          current.approved = true;
          return success(req, { status: "approved" as const });
        }
        const result = await provider(
          "/wechat/status",
          { handle: row.handle },
          c.ScanStatusSchema,
        );
        scan(req, id);
        if (result.status === "expired") scans.delete(id);
        if (result.status === "approved") row.approved = true;
        return success(req, result);
      } finally {
        row.busy = false;
      }
    },
  );
  const approved = async (req: FastifyRequest, id: string) => {
    const row = scan(req, id);
    if (!row.approved) throw conflict();
    const data = await provider(
      "/wechat/roles",
      { handle: row.handle },
      c.AuthorizedRolesSchema.extend({ grant }),
    );
    scan(req, id);
    return data;
  };
  app.get(
    byId + "/roles",
    { config, schema: { params, response: response(c.AuthorizedRolesSchema) } },
    async (req) => {
      const row = scan(req, req.params.scanId);
      let items: z.infer<typeof c.AuthorizedRolesSchema>["items"];
      if (row.mode === "direct") {
        if (!row.approved || !row.direct) throw conflict();
        const roster = [...row.direct.roles.values()];
        items = roster.map(({ id, name, server, serverId, power }) => ({
          id,
          name,
          server,
          serverId,
          ...(power !== undefined ? { power } : {}),
          ...(serverId >= 1_000_000 ||
          roster.some((r) => r.server === server && r.id !== id)
            ? { slot: Math.floor(serverId / 1_000_000) }
            : {}),
        }));
      } else {
        items = (await approved(req, req.params.scanId)).items;
      }
      items.sort((a, b) => (b.power ?? -1) - (a.power ?? -1));
      return success(req, { items });
    },
  );
  async function directEntries(
    req: FastifyRequest,
    id: string,
    ids: string[],
    template: string,
    buffers: Buffer[],
    renewScanned = false,
  ) {
    const row = scan(req, id);
    const account = row.direct;
    if (!account) throw conflict();
    const selected = ids.map((roleId) => {
      const role = account.roles.get(roleId);
      if (!role) throw conflict();
      return role;
    });
    const owner = identity(req).user.id;
    row.releaseScan = tasks.reserveDirectScan(
      owner,
      selected.map(({ id: gameRoleId, serverId }) => ({ gameRoleId, serverId })),
    );
    const entries: Entry[] = [];
    for (const role of selected) {
      entries.push(
        await exchangeRoleEntry(owner, account, role, template, buffers, () => scan(req, id), renewScanned),
      );
    }
    scan(req, id);
    return entries;
  }
  function freshDirect(req: FastifyRequest) {
    const session = auth.current(req).session.id;
    return [...scans].find(
      ([, row]) =>
        row.session === session &&
        row.approved &&
        row.direct &&
        row.expiresAt > iso(),
    );
  }
  function requireDirectBin() {
    if (!directScan)
      throw new ApiError(
        503,
        "PROTOCOL_UNCONFIGURED",
        "当前扫码方式不支持 BIN 解析导入",
      );
  }
  function storeBinPreview(session: string, next?: BinImportSession) {
    if (!binPreviews.has(session) && binPreviews.size >= 1000) throw conflict();
    let total = 0;
    for (const [sid, existing] of binPreviews) {
      const data = sid === session ? next : existing;
      if (data) for (const file of data.files.values()) total += file.encrypted.length;
    }
    if (total > 32 * 1024 * 1024)
      throw new ApiError(429, "RATE_LIMITED", "预览繁忙，请稍后重试");
    if (next) binPreviews.set(session, next);
    else binPreviews.delete(session);
  }
  const importBin = "/api/v1/roles/import-bin";
  app.register(async (child) => {
    await child.register(multipart, multipartOptions);
    child.withTypeProvider<ZodTypeProvider>().post(
      importBin + "/preview",
      {
        config,
        schema: {
          headers,
          consumes: ["multipart/form-data"],
          response: response(c.BinImportPreviewSchema),
        },
      },
      async (req) => {
        requireDirectBin();
        const { bytes, filename, roleId } = await upload(req);
        try {
          if (roleId) throw new ApiError(400, "VALIDATION_ERROR", "无法识别 BIN 的账号和区服");
          const current = auth.current(req);
          const { preview, result } = await previewStandaloneSingleBin({
            key: env.TOKEN_ENCRYPTION_KEY,
            owner: current.user.id,
            session: current.session.id,
            filename,
            bytes,
            expiresAt: iso(Date.now() + 180000),
            transport: wechatTransport,
            onDiagnostic: (diag) => app.log.warn({ event: "wechat.direct.serverlist_failed", ...diag }),
          });
          storeBinPreview(current.session.id, preview);
          return success(req, result);
        } finally {
          bytes.fill(0);
        }
      },
    );
    child.withTypeProvider<ZodTypeProvider>().post(
      importBin + "/batch/preview",
      {
        config,
        schema: {
          headers,
          consumes: ["multipart/form-data"],
          response: response(c.BinBatchPreviewSchema),
        },
      },
      async (req) => {
        requireDirectBin();
        const current = auth.current(req);
        const { preview, result } = await previewStandaloneBatchBins({
          readBatch: (visit) => readBinBatch(req, visit),
          key: env.TOKEN_ENCRYPTION_KEY,
          owner: current.user.id,
          session: current.session.id,
          expiresAt: iso(Date.now() + 180000),
          transport: wechatTransport,
          onDiagnostic: (diag) => app.log.warn({ event: "wechat.direct.serverlist_failed", ...diag }),
        });
        storeBinPreview(current.session.id, preview);
        return success(req, result);
      },
    );
  });
  app.post(
    importBin,
    {
      config,
      schema: {
        headers,
        body: c.BinImportRequestSchema,
        response: response(c.BatchImportRolesResponseSchema),
      },
    },
    async (req) => {
      requireDirectBin();
      const current = auth.current(req);
      const preview = binPreviews.get(current.session.id);
      if (
        !preview ||
        preview.expiresAt <= iso() ||
        preview.busy ||
        preview.owner !== current.user.id ||
        preview.uploadToken !== req.body.uploadToken ||
        !req.body.ids.every((roleId) =>
          preview.allowAccountRoles ? preview.roleAccount.has(roleId) : preview.files.has(roleId),
        )
      )
        binImportConflict(app.log, "preview_invalid", {
          hasPreview: !!preview,
          expired: !!preview && preview.expiresAt <= iso(),
          busy: !!preview?.busy,
          tokenMatch: !!preview && preview.uploadToken === req.body.uploadToken,
        });
      const targets = req.body.ids.map((roleId) => {
        const accountKey = preview.roleAccount.get(roleId);
        const account = accountKey ? preview.accounts.get(accountKey) : undefined;
        const role = account?.roles.get(roleId);
        if (!account || !role) binImportConflict(app.log, "preview_target_missing");
        return { account, role };
      });
      const recheck = () => {
        const latest = binPreviews.get(current.session.id);
        if (latest !== preview || latest.expiresAt <= iso())
          binImportConflict(app.log, "preview_changed", { expired: !!latest && latest.expiresAt <= iso() });
      };
      const buffers: Buffer[] = [];
      preview.busy = true;
      try {
        try {
          preview.releaseScan = tasks.reserveDirectScan(
            current.user.id,
            targets.map(({ role }) => ({ gameRoleId: role.id, serverId: role.serverId })),
          );
        } catch {
          binImportConflict(app.log, "reserve_conflict", { count: targets.length });
        }
        const entries: Entry[] = [];
        for (const { account, role } of targets) {
          const entry = await exchangeRoleEntry(
            current.user.id,
            account,
            role,
            req.body.template,
            buffers,
            recheck,
            true,
          );
          const file = preview.files.get(role.id);
          if (file) {
            const bytes = unsealBytes(
              env.TOKEN_ENCRYPTION_KEY,
              previewContext(current.user.id, preview.uploadToken, file.contextKey),
              file.encrypted,
            );
            buffers.push(bytes);
            entry.upload = { bytes, filename: file.filename };
          }
          entries.push(entry);
        }
        recheck();
        const result = save(current.user.id, entries);
        binPreviews.delete(current.session.id);
        return success(req, result);
      } finally {
        buffers.forEach((b) => b.fill(0));
        preview.releaseScan?.();
        preview.releaseScan = undefined;
        preview.busy = false;
      }
    },
  );
  app.post(
    byId + "/import",
    {
      config,
      schema: {
        headers,
        params,
        body: c.ScanImportSchema,
        response: response(c.BatchImportRolesResponseSchema),
      },
    },
    async (req) => {
      const id = req.params.scanId,
        row = scan(req, id);
      if (row.busy) throw conflict();
      row.busy = true;
      const buffers: Buffer[] = [];
      try {
        let entries: Entry[];
        if (row.mode === "direct") {
          if (!row.approved || !row.direct) throw conflict();
          entries = await directEntries(
            req,
            id,
            req.body.ids,
            req.body.template,
            buffers,
            true,
          );
        } else {
          const data = await approved(req, id);
          entries = await authorize(data, req.body.ids, req.body.template);
          scan(req, id);
        }
        const result = save(identity(req).user.id, entries, row.direct);
        if (row.direct) row.direct = undefined;
        scans.delete(id);
        return success(req, result);
      } finally {
        for (const bin of buffers) bin.fill(0);
        row.releaseScan?.();
        row.releaseScan = undefined;
        row.busy = false;
      }
    },
  );
  const roleBase = "/api/v1/game/roles/:roleId",
    roleParams = c.RoleParamsSchema;
  function bound(req: FastifyRequest, id: string) {
    const owner = auth.current(req).user.id;
    const role = tasks.role(owner, id);
    if (!origin) throw unavailable();
    if (paused(readSettings(db, role))) throw conflict();
    const account = bindingFor(owner, id);
    if (!account) throw conflict();
    return { account, owner };
  }
  function directServers(req: FastifyRequest, id: string) {
    const owner = auth.current(req).user.id;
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
    const pair = freshDirect(req);
    const live = pair?.[1].direct;
    const approved =
      live &&
      accountDigest(env.TOKEN_ENCRYPTION_KEY, owner, live.combUser.uid) ===
        scanRow.accountDigest &&
      live.roles.get(scanRow.gameRoleId)?.serverId === scanRow.serverId
        ? pair
        : undefined;
    const items = approved
      ? [...approved[1].direct!.roles.values()].map((r) => ({
          id: r.id,
          server: r.server,
          serverId: r.serverId,
          name: r.name,
          power: r.power,
          slot: Math.floor(r.serverId / 1_000_000),
        }))
      : rows.map(({ role, id, serverId }) => ({
          id,
          server: role.server,
          serverId,
          name: role.name,
          power: role.power,
          slot: Math.floor(serverId / 1_000_000),
        }));
    return { owner, rows, approved, items };
  }
  app.get(
    roleBase + "/servers",
    {
      config,
      schema: {
        params: roleParams,
        response: response(c.AuthorizedRolesSchema),
      },
    },
    async (req) => {
      const direct = directServers(req, req.params.roleId);
      return success(
        req,
        direct
          ? { items: direct.items }
          : await servers(bound(req, req.params.roleId).account),
      );
    },
  );
  app.post(
    roleBase + "/switch",
    {
      config,
      schema: {
        params: roleParams,
        headers,
        body: c.SwitchServerSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      const { id, serverId } = req.body;
      const matchesTarget = (candidate: { id: string; serverId?: number }) =>
        candidate.id === id &&
        (serverId === undefined || candidate.serverId === serverId);
      const direct = directServers(req, req.params.roleId);
      if (direct) {
        const target = direct.items.find(matchesTarget);
        if (!target)
          throw new ApiError(409, "CONFLICT", "目标不可用，请重新扫码");
        const match = direct.rows.find(
          (r) => r.id === target.id && r.serverId === target.serverId,
        );
        if (match) {
          if (paused(readSettings(db, match.role))) throw conflict();
          return success(req, summary(match.role));
        }
        if (!direct.approved) throw conflict();
        const [scanId, row] = direct.approved;
        if (row.busy) throw conflict();
        const buffers: Buffer[] = [];
        row.busy = true;
        try {
          const entries = await directEntries(
            req,
            scanId,
            [target.id],
            "{server}-{name}",
            buffers,
          );
          if (directServers(req, req.params.roleId)?.approved?.[0] !== scanId)
            throw conflict();
          const {
            items: [created],
          } = save(direct.owner, entries, row.direct);
          if (!created) throw conflict();
          scans.delete(scanId);
          return success(req, created);
        } finally {
          buffers.forEach((b) => b.fill(0));
          row.releaseScan?.();
          row.releaseScan = undefined;
          row.busy = false;
        }
      }
      const { account, owner } = bound(req, req.params.roleId);
      const roles = await servers(account);
      bound(req, req.params.roleId);
      if (!roles.items.some(matchesTarget)) throw conflict();
      const existing = providerRoles(owner, account.grant).get(id);
      if (existing) {
        bound(req, existing);
        return success(req, summary(tasks.role(owner, existing)));
      }
      const entries = await authorize(
        { ...roles, grant: account.grant },
        [id],
        "{server}-{name}",
      );
      bound(req, req.params.roleId);
      const {
        items: [row],
      } = save(owner, entries);
      if (!row) throw conflict();
      return success(req, row);
    },
  );
}
