import type { VerifiedH5Identity } from "../../../ports/gameSession.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { H5GamePreferencesSchema, type H5GamePreferences } from "@xyzw/contracts";
import type { GameFileCacheName, H5AuthContext, H5CachedFile, H5CachedFileQuery, H5Context, H5IdentityQuery, H5Lease } from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import type { gameData } from "../../../config/gameData.js";
import { h5GamePreferences } from "../../../db/schema/game.js";
import { sessions } from "../../../db/schema/auth.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";
import { equal } from "../../../infrastructure/crypto.js";
import { paused, readSettings } from "../../roles/settings.js";
import {
  h5Identity,
  readH5Bin,
  selectH5Bin,
  verifyH5File,
} from "../../bins/h5Bin.js";

export const H5_TTL_SECONDS = 60;
const lifetime = H5_TTL_SECONDS * 1000;
const heartbeatIntervalSeconds = 20;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("base64url");
const unauthorized = () => new ApiError(401, "UNAUTHORIZED", "请重新打开游戏");

type RuntimeAuth = {
  cookieName: string;
  hash: string;
  device?: string;
  initialized: boolean;
  fileCache?: H5CachedFile[];
  blocked?: ReadonlySet<string>;
  until: number;
};
type Player = H5Lease & {
  owner: string;
  family: string;
  context: Omit<H5Context, "expiresAt">;
  identity: VerifiedH5Identity;
  collected: boolean;
  until: number;
  timer?: NodeJS.Timeout;
  auth?: RuntimeAuth;
};
type Dependencies = {
  db: Db;
  key: string;
  bundles: ReadonlyMap<string, string>;
  features: ReturnType<typeof gameData>["features"];
  role: (owner: string, id: string) => Role;
  occupied: (id: string) => boolean;
  identityOccupied: (owner: string, identity: VerifiedH5Identity) => boolean;
  unavailable: () => boolean;
};

// One scheduler owns the database. Keep one stable entry per launch so renewing
// the workbench never detaches the runtime's expiry or creates a second claim.
export function createH5Runtime({
  db,
  key,
  bundles,
  features,
  role,
  occupied,
  identityOccupied,
  unavailable,
}: Dependencies) {
  const players = new Map<string, Player>();
  const pages = new Map<string, Player>();
  const featuresById = new Map(features.map((feature) => [feature.id, feature]));
  // Separate workbench records can point at the same imported game identity.
  const reservations = new Map<string, Player>();
  const identityKey = (owner: string, id: VerifiedH5Identity) =>
    JSON.stringify([owner, id.serverId, id.gameRoleId]);
  const deadline = (entry: Player) =>
    Math.min(entry.until, entry.auth?.until ?? Infinity);

  function release(entry: Player) {
    const id = entry.context.role.id;
    if (players.get(id) !== entry) return;
    clearTimeout(entry.timer);
    if (entry.auth) pages.delete(entry.auth.cookieName);
    players.delete(id);
    reservations.delete(identityKey(entry.owner, entry.identity));
  }

  function schedule(entry: Player) {
    clearTimeout(entry.timer);
    const timer = setTimeout(
      () => {
        if (
          entry.timer !== timer ||
          players.get(entry.context.role.id) !== entry
        )
          return;
        if (deadline(entry) <= Date.now()) release(entry);
        else schedule(entry);
      },
      Math.max(1, deadline(entry) - Date.now()),
    ).unref();
    entry.timer = timer;
  }

  function player(id: string) {
    const entry = players.get(id);
    if (entry && deadline(entry) <= Date.now()) {
      release(entry);
      return;
    }
    return entry;
  }

  function busyIdentity(owner: string, identity: VerifiedH5Identity) {
    const entry = reservations.get(identityKey(owner, identity));
    return !!entry && player(entry.context.role.id) === entry;
  }

  function forgetPlayer(id: string) {
    const entry = players.get(id);
    if (entry) release(entry);
  }
  function forgetBin(binId: string) {
    for (const entry of players.values())
      if (entry.context.binId === binId) release(entry);
  }
  function stopPlayers(owner?: string) {
    for (const entry of players.values())
      if (!owner || entry.owner === owner) release(entry);
  }
  // Called after the auth transaction commits. Rotation replaces a session row
  // but preserves its family. A replay or logout invalidates that family only.
  function revalidatePlayers(owner: string) {
    if (!players.size) return;
    const current = db
      .select({ family: sessions.family })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, owner),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, iso()),
        ),
      )
      .all();
    const active = new Set(current.map(({ family }) => family));
    for (const entry of players.values())
      if (entry.owner === owner && !active.has(entry.family)) release(entry);
  }

  function h5State(current: Role) {
    if (paused(readSettings(db, current))) {
      forgetPlayer(current.id);
      return "paused" as const;
    }
    return occupied(current.id) || player(current.id)
      ? ("busy" as const)
      : ("ready" as const);
  }
  function closeH5(id: string, family: string, leaseId: string) {
    const entry = player(id);
    if (entry?.family !== family || entry.leaseId !== leaseId) return;
    release(entry);
    return entry.auth?.cookieName;
  }
  function checkAvailable(entry: Player, current: Role) {
    if (
      unavailable() ||
      current.server !== entry.context.role.server ||
      paused(readSettings(db, current))
    ) {
      release(entry);
      throw conflict();
    }
  }
  function activePlayer(current: Role, family: string, leaseId: string) {
    const entry = player(current.id);
    if (
      entry?.owner !== current.userId ||
      entry.family !== family ||
      entry.leaseId !== leaseId
    )
      throw conflict();
    checkAvailable(entry, current);
    return entry;
  }
  function h5Context(current: Role, family: string, leaseId: string) {
    const { context, until } = activePlayer(current, family, leaseId);
    return { ...context, expiresAt: iso(until) };
  }
  function checkH5Preset(enabled: string[]) {
    const active = new Set(enabled);
    for (const feature of features) {
      if (!active.has(feature.id)) continue;
      const required = feature.requires?.find((id) => !active.has(id));
      if (required)
        throw new ApiError(
          409,
          "CONFLICT",
          `启用扩展 ${feature.id} 前，请在预设中选中依赖 ${required}`,
        );
      const other = feature.conflictsWith?.find((id) => active.has(id));
      if (other)
        throw new ApiError(
          409,
          "CONFLICT",
          "扩展 " + feature.id + " 与 " + other + " 不能同时启用，请修改预设",
        );
    }
  }
  function reserveH5(
    current: Role,
    family: string,
    request: H5Lease | { preset: H5Context["preset"]; binId?: string },
  ) {
    const { id, name, server, userId: owner } = current;
    let entry: Player;
    if ("leaseId" in request) {
      entry = activePlayer(current, family, request.leaseId);
      entry.until = Date.now() + lifetime;
    } else {
      if (unavailable() || h5State(current) !== "ready") throw conflict();
      checkH5Preset(request.preset.enabled);
      const binId = selectH5Bin(db, current, request.binId);
      if (!binId)
        throw new ApiError(
          409,
          "CONFLICT",
          "请先为当前角色选择唯一的启动文件。",
        );
      const identity = verifyH5File(db, key, current, binId);
      const claim = identityKey(owner, identity);
      if (busyIdentity(owner, identity) || identityOccupied(owner, identity))
        throw new ApiError(409, "CONFLICT", "该游戏角色已在另一个窗口运行。");
      entry = {
        owner,
        family,
        identity,
        leaseId: randomUUID(),
        collected: false,
        until: Date.now() + lifetime,
        context: { role: { id, name, server }, preset: request.preset, binId },
      };
      players.set(id, entry);
      reservations.set(claim, entry);
    }
    schedule(entry);
    const { role: summary, binId } = entry.context;
    return {
      role: summary,
      binId,
      leaseId: entry.leaseId,
      expiresAt: iso(entry.until),
    };
  }
  function scripts(entry: Player) {
    const selected = new Set(entry.context.preset.enabled);
    const order = new Set<string>();
    function add(id: string) {
      if (order.has(id) || !selected.has(id) || !bundles.has(id + ".js")) return;
      for (const parent of featuresById.get(id)?.requires ?? []) add(parent);
      order.add(id);
    }
    for (const id of entry.context.preset.enabled) add(id);
    return [...order].map((id) => id + ".js");
  }

  function featurePlan(scripts: string[], clientBuild?: string) {
    type Plan = NonNullable<H5AuthContext["data"]["featurePlan"]>;
    const requires: Plan["requires"] = {};
    const blocked: Plan["blocked"] = [];
    const unavailable = new Set<string>();
    for (const name of scripts) {
      const feature = featuresById.get(name.slice(0, -3));
      const needs = feature?.requires?.map((id) => id + ".js") ?? [];
      if (needs.length) requires[name] = needs;
      const compatible = clientBuild
        ? !feature?.clientBuilds || feature.clientBuilds.includes(clientBuild)
        : !feature?.clientBuilds && needs.length === 0;
      const reason = !compatible
        ? "incompatible-build"
        : needs.some((parent) => unavailable.has(parent))
          ? "dependency-failed"
          : null;
      if (reason) {
        unavailable.add(name);
        blocked.push({ name, reason });
      }
    }
    return { requires, blocked };
  }
  function issueH5Session(current: Role, family: string, leaseId: string) {
    const entry = activePlayer(current, family, leaseId);
    if (entry.collected) throw conflict();
    const previousCookie = entry.auth?.cookieName;
    const cookieName = "XYFB_H5_" + randomBytes(18).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    if (previousCookie) pages.delete(previousCookie);
    entry.auth = {
      cookieName,
      hash: hash(secret),
      initialized: false,
      until: Date.now() + lifetime,
    };
    pages.set(cookieName, entry);
    schedule(entry);
    return {
      previousCookie,
      secret,
      session: {
        cookieName,
        expiresAt: entry.auth.until,
        heartbeatIntervalSeconds,
        serverId: String(entry.identity.serverId),
        scripts: scripts(entry),
      },
    };
  }

  function authenticate(
    family: string,
    cookieName: string,
    secret: string,
    device: string,
    bindDevice = true,
  ) {
    const entry = pages.get(cookieName);
    const auth = entry?.auth;
    if (
      !entry ||
      !auth ||
      entry.family !== family ||
      auth.cookieName !== cookieName ||
      !equal(hash(secret), auth.hash) ||
      player(entry.context.role.id) !== entry
    )
      throw unauthorized();
    if (auth.device !== undefined && auth.device !== device) {
      release(entry);
      throw unauthorized();
    }
    let current: Role;
    try {
      current = role(entry.owner, entry.context.role.id);
    } catch {
      release(entry);
      throw unauthorized();
    }
    checkAvailable(entry, current);
    if (bindDevice) auth.device ??= device;
    return { entry, auth, current };
  }

  // Both public delivery paths spend the same allowance. Conversion and
  // encoding can cross a deadline, so check again before releasing any bytes.
  function collect<T>(
    current: Role,
    entry: Player,
    encode: (bytes: Buffer) => T,
  ) {
    if (entry.collected) throw conflict();
    let bytes: Buffer | undefined;
    try {
      bytes = readH5Bin(db, key, current, entry.context.binId, entry.identity);
      const result = encode(bytes);
      activePlayer(current, entry.family, entry.leaseId);
      entry.collected = true;
      return result;
    } catch (error) {
      release(entry);
      throw error;
    } finally {
      bytes?.fill(0);
    }
  }
  function collectH5Bin(current: Role, family: string, leaseId: string) {
    return collect(current, activePlayer(current, family, leaseId), (bytes) =>
      Buffer.from(bytes),
    );
  }
  function preferencesFor(entry: Player) {
    const { gameRoleId, serverId } = entry.identity;
    const row = db
      .select({ settings: h5GamePreferences.settings })
      .from(h5GamePreferences)
      .where(and(
        eq(h5GamePreferences.userId, entry.owner),
        eq(h5GamePreferences.serverId, serverId),
        eq(h5GamePreferences.gameRoleId, gameRoleId),
      ))
      .get();
    const parsed = H5GamePreferencesSchema.safeParse(row?.settings);
    return { gameRoleId, values: parsed.success ? parsed.data : {} };
  }

  function saveH5Preferences(
    family: string,
    cookieName: string,
    secret: string,
    device: string,
    settings: H5GamePreferences,
  ) {
    const { entry, auth } = authenticate(family, cookieName, secret, device, false);
    if (!auth.initialized) throw conflict();
    // The reservation is exclusive across workbench aliases of this identity.
    // A replaced/closed session cannot redirect or overwrite a new one.
    const { gameRoleId, serverId } = entry.identity;
    db.insert(h5GamePreferences)
      .values({ userId: entry.owner, gameRoleId, serverId, settings })
      .onConflictDoUpdate({
        target: [
          h5GamePreferences.userId,
          h5GamePreferences.serverId,
          h5GamePreferences.gameRoleId,
        ],
        set: { settings },
      })
      .run();
  }

  function h5AuthContext(
    family: string,
    cookieName: string,
    secret: string,
    device: string,
    clientBuild?: string,
    cachedFiles?: () => H5CachedFile[] | undefined,
  ) {
    const { entry, auth, current } = authenticate(
      family,
      cookieName,
      secret,
      device,
    );
    const published = scripts(entry);
    const plan = featurePlan(published, clientBuild);
    const fileCache = clientBuild ? cachedFiles?.() : undefined;
    const result = collect(current, entry, (bytes) => ({
      accountBase64: bytes.toString("base64"),
      filename: entry.context.binId + ".bin",
      preferences: preferencesFor(entry),
      scripts: published,
      ...(fileCache ? { fileCache } : {}),
      ...(Object.keys(plan.requires).length || plan.blocked.length
        ? { featurePlan: plan }
        : {}),
      expiresAt: auth.until,
    }));
    auth.blocked = new Set(plan.blocked.map(({ name }) => name));
    auth.fileCache = fileCache;
    auth.initialized = true;
    return result;
  }
  function checkH5CachedFile(
    family: string,
    cookieName: string,
    secret: string,
    device: string,
    name: GameFileCacheName,
    expected: H5CachedFileQuery,
  ) {
    const { auth } = authenticate(family, cookieName, secret, device, false);
    if (!auth.initialized) throw conflict();
    if (!auth.fileCache?.some((file) => file.name === name &&
      file.version === expected.version && file.hash === expected.hash &&
      file.sha256 === expected.sha256)) throw missing();
  }
  function h5Bundle(
    name: string,
    family: string,
    cookieName: string,
    secret: string,
    device: string,
  ) {
    const { entry, auth } = authenticate(
      family,
      cookieName,
      secret,
      device,
      false,
    );
    const body = bundles.get(name);
    if (!body || !scripts(entry).includes(name) || auth.blocked?.has(name))
      throw missing();
    if (!auth.initialized)
      throw new ApiError(409, "CONFLICT", "请先初始化游戏运行时");
    return body;
  }
  function h5Heartbeat(
    family: string,
    cookieName: string,
    secret: string,
    device: string,
  ) {
    const { entry, auth } = authenticate(family, cookieName, secret, device);
    auth.until = Date.now() + lifetime;
    schedule(entry);
    return { expiresAt: auth.until };
  }

  return {
    busy: (id: string) => !!player(id),
    busyIdentity,
    stopPlayers,
    api: {
      hasH5Players: () => players.size > 0,
      forgetPlayer,
      forgetBin,
      revalidatePlayers,
      h5State,
      checkH5Preset,
      h5Identity: (current: Role, query: H5IdentityQuery) =>
        h5Identity(db, key, current, query),
      reserveH5,
      h5Context,
      collectH5Bin,
      closeH5,
      issueH5Session,
      h5AuthContext,
      saveH5Preferences,
      checkH5CachedFile,
      h5Heartbeat,
      h5Bundle,
      publishedBundle: (name: string) => bundles.has(name),
    },
  };
}

export type H5Api = ReturnType<typeof createH5Runtime>["api"];
