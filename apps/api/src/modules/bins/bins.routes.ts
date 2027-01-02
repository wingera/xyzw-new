import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { and, eq, desc, getTableColumns, isNull } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { bins } from "../../db/schema/workbench.js";
import { scannedRoles } from "../../db/schema/game.js";
import { roles } from "../../db/schema/roles.js";
import type { Db } from "../../db/client.js";
import { accountRateLimit } from "../../plugins/security.js";
import { identity, iso, type Sessions } from "../../plugins/auth.js";
import { success, ApiError, missing } from "../../plugins/errorHandler.js";
import { sealBytes, unsealBytes } from "../../infrastructure/crypto.js";
import { response } from "../auth/auth.routes.js";
import { binMetadata } from "../wechat/roleFiles.js";
import { compareMetadata, h5Identity, verifyH5File } from "../game/h5Bin.js";

const invalid = () =>
  new ApiError(400, "VALIDATION_ERROR", "请上传单个有效的 .bin 文件");
const tooLarge = () =>
  new ApiError(413, "VALIDATION_ERROR", "文件大小超过 16 MiB");
export async function upload(req: FastifyRequest) {
  if (!req.isMultipart()) throw invalid();
  let filename: string | undefined, roleId: unknown, bytes: Buffer | undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === "file") {
        if (part.fieldname !== "file" || bytes) throw invalid();
        filename = part.filename;
        bytes = await part.toBuffer();
        if (part.file.truncated || bytes.length > c.BIN_MAX_BYTES)
          throw tooLarge();
      } else {
        if (
          part.fieldname !== "roleId" ||
          roleId !== undefined ||
          part.valueTruncated
        )
          throw invalid();
        roleId = part.value;
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof req.server.multipartErrors.RequestFileTooLargeError)
      throw tooLarge();
    throw invalid();
  }
  if (!bytes?.length) throw invalid();
  return { ...c.BinUploadSchema.parse({ filename, roleId }), bytes };
}

export const multipartOptions = {
  preservePath: true,
  limits: {
    files: 1,
    fields: 1,
    parts: 3,
    fieldSize: 64,
    fileSize: c.BIN_MAX_BYTES + 1,
  },
};

export async function binRoutes(
  instance: FastifyInstance,
  db: Db,
  key: string,
  auth: Sessions,
  forgetBin: (binId: string) => void,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  await app.register(multipart, multipartOptions);
  const path = "/api/v1/bins",
    params = c.BinParamsSchema,
    headers = c.CsrfHeaderSchema.loose();
  const config = { rateLimit: { max: 12, timeWindow: "1 minute" } };
  const owned = (req: FastifyRequest, id: string) =>
    and(eq(bins.id, id), eq(bins.userId, identity(req).user.id));
  const {
    encrypted: _encrypted,
    userId: _owner,
    scanGameRoleId,
    fileServerId,
    declaredRoleId,
    fileAccount,
    ...fields
  } = getTableColumns(bins);
  function linkedFile(
    userId: string,
    roleId: string,
    filename: string,
    sha256: string,
  ) {
    const role = db
      .select()
      .from(roles)
      .where(
        and(
          eq(roles.id, roleId),
          eq(roles.userId, userId),
          isNull(roles.deletedAt),
        ),
      )
      .get();
    if (!role) throw missing();
    const existing = db
      .select(fields)
      .from(bins)
      .where(
        and(
          eq(bins.userId, userId),
          eq(bins.roleId, roleId),
          eq(bins.filename, filename),
          eq(bins.sha256, sha256),
        ),
      )
      .get();
    return { role, existing };
  }
  app.patch(
    path + "/:binId",
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateBinRoleSchema,
        response: response(c.BinFileSummarySchema),
      },
    },
    async (req) => {
      const filter = owned(req, req.params.binId);
      const { roleId } = req.body;
      const { changed, result } = db.transaction(
        () => {
          const stored = db
            .select({ ...fields, scanGameRoleId })
            .from(bins)
            .where(filter)
            .get();
          if (!stored) throw missing();
          const { scanGameRoleId: verifiedRole, ...file } = stored;
          const link = roleId
            ? linkedFile(
                identity(req).user.id,
                roleId,
                file.filename,
                file.sha256,
              )
            : null;
          if (link && (req.body.requireH5Match || verifiedRole)) {
            if (file.roleId && file.roleId !== roleId)
              throw new ApiError(
                409,
                "CONFLICT",
                "文件已关联其他角色，请刷新后重试。",
              );
            const query = file.roleId
              ? { binId: file.id }
              : { candidateId: file.id };
            const check = h5Identity(db, key, link.role, query);
            if (check.state !== "matched")
              throw new ApiError(
                409,
                "CONFLICT",
                "无法确认文件与当前角色匹配，已取消关联。",
              );
          }
          if (file.roleId !== roleId) {
            if (link?.existing)
              throw new ApiError(
                409,
                "CONFLICT",
                "该角色已有同名且内容相同的文件",
              );
            db.update(bins).set({ roleId }).where(filter).run();
          }
          return {
            changed: file.roleId !== roleId,
            result: { ...file, roleId, roleName: link?.role.name ?? null },
          };
        },
        { behavior: "immediate" },
      );
      if (changed) forgetBin(result.id);
      return success(req, result);
    },
  );
  app.get(
    path,
    {
      config: accountRateLimit(60),
      schema: { response: response(c.BinListSchema) },
    },
    async (req) => {
      const owner = identity(req).user.id;
      const items = db
        .select({
          ...fields,
          roleName: roles.name,
          server: roles.server,
          profileId: roles.gameRoleId,
          gameId: scannedRoles.gameRoleId,
          roleServerId: scannedRoles.serverId,
          account: scannedRoles.accountDigest,
          scanGameRoleId,
          fileServerId,
          declaredRoleId,
          fileAccount,
        })
        .from(bins)
        .leftJoin(
          roles,
          and(eq(roles.id, bins.roleId), eq(roles.userId, bins.userId)),
        )
        .leftJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
        .where(eq(bins.userId, owner))
        .orderBy(desc(bins.uploadedAt))
        .all()
        .map(
          ({
            server,
            profileId,
            gameId,
            roleServerId,
            account,
            scanGameRoleId: verified,
            fileServerId,
            declaredRoleId,
            fileAccount,
            ...file
          }): c.BinFileSummary => ({
            ...file,
            source: verified ? "wechat_direct_scan" : "manual_upload",
            fileRoleId: verified ?? declaredRoleId,
            fileServerId,
            slot:
              fileServerId && fileServerId < 3_000_000
                ? Math.floor(fileServerId / 1_000_000)
                : null,
            identityStatus: server
              ? compareMetadata(
                  server,
                  {
                    gameRoleId: gameId ?? profileId ?? undefined,
                    conflicting:
                      !!gameId && !!profileId && gameId !== profileId,
                    serverId: roleServerId ?? undefined,
                    account: account ?? undefined,
                  },
                  fileServerId,
                  declaredRoleId,
                  fileAccount,
                  verified,
                )
              : "unverified",
          }),
        );
      const scannedRolesWithoutBin = db
        .select({
          roleId: roles.id,
          roleName: roles.name,
          server: roles.server,
          gameRoleId: scannedRoles.gameRoleId,
          serverId: scannedRoles.serverId,
        })
        .from(roles)
        .innerJoin(scannedRoles, eq(roles.id, scannedRoles.roleId))
        .leftJoin(bins, and(eq(bins.roleId, roles.id), eq(bins.userId, owner)))
        .where(
          and(
            eq(roles.userId, owner),
            isNull(roles.deletedAt),
            isNull(bins.id),
          ),
        )
        .orderBy(desc(roles.createdAt), scannedRoles.serverId)
        .all()
        .map(({ serverId, ...role }) => ({
          ...role,
          slot: Math.floor(serverId / 1_000_000),
        }));
      return success(req, { items, scannedRolesWithoutBin });
    },
  );
  app.post(
    path + "/upload",
    {
      config,
      schema: {
        headers,
        consumes: ["multipart/form-data"],
        response: response(c.BinFileSummarySchema),
      },
    },
    async (req) => {
      const { bytes, filename, roleId } = await upload(req);
      try {
        const userId = auth.current(req).user.id;
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        const result = db.transaction(
          () => {
            let roleName: string | null = null;
            if (roleId) {
              const link = linkedFile(userId, roleId, filename, sha256);
              roleName = link.role.name;
              if (link.existing) return { ...link.existing, roleName };
              const scan = db
                .select({ id: scannedRoles.roleId })
                .from(scannedRoles)
                .where(eq(scannedRoles.roleId, roleId))
                .get();
              if (scan) verifyH5File(db, key, link.role, bytes);
            }
            const id = randomUUID();
            const info = {
              id,
              filename,
              roleId: roleId ?? null,
              uploadedAt: iso(),
              sha256,
              sizeBytes: bytes.length,
            };
            db.insert(bins)
              .values({
                ...info,
                ...binMetadata(key, userId, bytes),
                userId,
                encrypted: sealBytes(key, "bin:" + userId + ":" + id, bytes),
              })
              .run();
            return { ...info, roleName };
          },
          { behavior: "immediate" },
        );
        return success(req, result);
      } finally {
        bytes.fill(0);
      }
    },
  );
  app.get(
    path + "/:binId/download",
    { config, schema: { params, produces: ["application/octet-stream"] } },
    async (req, reply) => {
      const row = db
        .select()
        .from(bins)
        .where(owned(req, req.params.binId))
        .get();
      if (!row) throw missing();
      const bytes = unsealBytes(
        key,
        "bin:" + row.userId + ":" + row.id,
        row.encrypted,
      );
      reply.header(
        "Content-Disposition",
        "attachment; filename=\"download.bin\"; filename*=UTF-8''" +
          encodeURIComponent(row.filename),
      );
      return reply.type("application/octet-stream").send(bytes);
    },
  );
  app.delete(
    path + "/:binId",
    {
      config,
      schema: { params, headers, response: response(c.BinDeleteSchema) },
    },
    async (req) => {
      if (!db.delete(bins).where(owned(req, req.params.binId)).run().changes)
        throw missing();
      forgetBin(req.params.binId);
      return success(req, { deleted: true as const });
    },
  );
}
