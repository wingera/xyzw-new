import { snowRoutes } from "./modules/game/snow/snow.routes.js";
import { shareRoutes } from "./modules/task-control/shares.routes.js";
import { taskShares } from "./db/schema/persistence.js";
import { automationRoutes } from "./modules/roles/automation.routes.js";
import { automationDefinitions } from "./config/gameRules.js";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import websocket from "@fastify/websocket";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { createHub } from "./realtime/hub.js";
import { installMaintenance } from "./plugins/maintenance.js";
import { createTaskPreviews } from "./scheduler/runtime/previews.js";
import { createScheduler } from "./scheduler/tasks.js";
import { taskRoutes } from "./modules/task-control/tasks.routes.js";
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
} from "fastify-type-provider-zod";
import {
  H5FeaturesSchema,
  SystemHealthSchema,
  ProtocolStatusSchema,
} from "@xyzw/contracts";
import { createGameProtocolAdapter, battlefieldHost } from "@xyzw/protocol";
import { roleRoutes } from "./modules/roles/roles.routes.js";
import { exchange, type Exchange } from "./infrastructure/remote.js";
import { settingsRoutes } from "./modules/roles/settings.routes.js";
import { gameAssetRoutes } from "./modules/game-assets/gameAssets.routes.js";
import { pruneArenaHistory } from "./modules/game/arena/store.js";
import { gameRoutes } from "./modules/game/game.routes.js";
import type { PaceWait } from "./modules/game/battles.js";
import { gameOperationRoutes } from "./modules/game/operations/operations.routes.js";
import { duelSeriesRoutes } from "./modules/game/duels/duelSeries.routes.js";
import { h5AuthRoutes } from "./modules/game/h5/h5Auth.routes.js";
import { secureTransport } from "./infrastructure/transport.js";
import { directRenewal } from "./modules/wechat/renewal.js";
import { accountRoutes } from "./modules/account/account.routes.js";
import { binRoutes } from "./modules/bins/bins.routes.js";
import { adminRoutes } from "./modules/admin/admin.routes.js";
import { h5DebugRoutes } from "./modules/admin/h5Debug.routes.js";
import { releaseRoutes } from "./modules/admin/releases.routes.js";
import { randomUUID } from "node:crypto";
import { lte } from "drizzle-orm";
import { readEnv } from "./config/env.js";
import { gameData } from "./config/gameData.js";
import { openDatabase, type Db } from "./db/client.js";
import { challenges, sessions, resets } from "./db/schema/auth.js";
import { createSessions } from "./plugins/auth.js";
import { iso } from "./core/time.js";
import { installErrors } from "./plugins/errorHandler.js";
import { success, response } from "./http/response.js";
import { installSecurity } from "./plugins/security.js";
import { accountRateLimit } from "./http/rateLimit.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { smtp, type Deliver } from "./modules/auth/passwordReset.service.js";

export function buildApp(
  options: {
    env?: NodeJS.ProcessEnv;
    db?: Db;
    deliver?: Deliver;
    adapter?: GameProtocolAdapter;
    exchange?: Exchange;
    wechatTransport?: typeof secureTransport;
    dailyConfigTransport?: typeof secureTransport;
    gameAssetFetch?: typeof fetch;
    wait?: PaceWait;
  } = {},
) {
  const env = readEnv(options.env);
  const assets = gameData(env);
  const adapter =
    options.adapter ??
    createGameProtocolAdapter({
      endpoint: env.GAME_WS_ENDPOINT,
      allowedHosts: env.GAME_WS_ALLOWED_HOSTS,
    });
  const protocolStatus = env.GAME_WS_ENDPOINT ? "ready" : "unconfigured";
  const db = options.db ?? openDatabase(env.DB_PATH);
  const auth = createSessions(db, env);
  const app = Fastify({
    bodyLimit: 65536,
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    logger: {
      level: env.LOG_LEVEL,
      redact: [
        "req.headers.cookie",
        "req.headers.authorization",
        "busboyOptions.headers",
        "req.body",
        "res.headers",
        "password",
        "token",
        "rawToken",
        "secret",
      ],
      serializers: {
        req: (req) => ({ method: req.method }),
        err: () => ({ type: "Error", message: "请求失败", stack: "" }),
      },
    },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installErrors(app);
  pruneArenaHistory(db);
  const cleanup = setInterval(() => {
    pruneArenaHistory(db);
    for (const table of [sessions, challenges, resets, taskShares])
      db.delete(table).where(lte(table.expiresAt, iso())).run();
  }, 3600000).unref();
  app.addHook("onClose", async () => {
    clearInterval(cleanup);
    db.$client.close();
  });
  app.register(websocket, {
    options: { maxPayload: 4096, perMessageDeflate: false },
  });
  app.register(async (api) => {
    const csrf = await installSecurity(api, db, env, auth);
    await api.register(swagger, {
      openapi: { openapi: "3.1.0", info: { title: "XYZW", version: "3.0.0" } },
      transform: jsonSchemaTransform,
    });
    const readMaintenance = installMaintenance(api, db);
    const hub = createHub(api, db);
    const definitions = automationDefinitions(options.dailyConfigTransport);
    const wechat = options.wechatTransport ?? secureTransport;
    const tasks = createScheduler({
      db,
      logger: api.log,
      emit: hub.emit,
      adapter,
      key: env.TOKEN_ENCRYPTION_KEY,
      isMaintenance: () => readMaintenance().enabled,
      cronEnabled: env.TASK_CRON_ENABLED,
      assets,
      battlefieldEnabled: !!env.GAME_WS_ALLOWED_HOSTS?.includes(battlefieldHost),
      definitions,
      renew:
        env.GAME_DIRECT_RENEWAL &&
        env.WECHAT_DIRECT_SCAN &&
        !env.AUTHORIZED_GAME_ORIGIN &&
        env.GAME_WS_ENDPOINT === "wss://xxz-xyzw.hortorgames.com/agent"
          ? directRenewal(db, env.TOKEN_ENCRYPTION_KEY, adapter, wechat, api.log)
          : undefined,
      wait: options.wait,
    });
    api.addHook("onClose", tasks.close);
    taskRoutes(api, db, tasks, options.dailyConfigTransport);
    shareRoutes(api, db, env.JWT_REFRESH_SECRET);
    settingsRoutes(api, db, tasks);
    const previews = createTaskPreviews(db, definitions);
    automationRoutes(api, db, tasks, previews);
    gameOperationRoutes(api, db, tasks, auth, options.dailyConfigTransport, options.wait);
    duelSeriesRoutes(api, db, tasks, auth);
    snowRoutes(api, db, tasks, auth, definitions, options.wait);
    gameRoutes(api, db, tasks, {
      previews,
      secureCookies: env.NODE_ENV === "production",
      wait: options.wait,
    });
    api.get(
      "/api/v1/game/h5/features",
      {
        config: accountRateLimit(60),
        schema: { response: response(H5FeaturesSchema) },
      },
      async (req) => success(req, { items: assets.features }),
    );
    const fileCache = gameAssetRoutes(api, env.GAME_ASSETS_ROOT, tasks.hasH5Players, {
      remoteSyncEnabled: env.GAME_ASSETS_REMOTE_SYNC,
      h5FileCacheEnabled: env.GAME_ASSETS_H5_FILE_CACHE,
      remoteFetch: options.gameAssetFetch,
    });
    h5AuthRoutes(api, tasks, env.NODE_ENV === "production", fileCache);
    accountRoutes(
      api,
      db,
      tasks,
      hub,
      () => readMaintenance().enabled,
      {
        gameConfigured: !!env.GAME_WS_ENDPOINT,
        smtpConfigured: !!env.SMTP_URL,
        authorizationConfigured:
          !!env.AUTHORIZED_GAME_ORIGIN || env.WECHAT_DIRECT_SCAN,
        importConfigured: !!env.IMPORT_ALLOWED_HOSTS?.length,
      },
      {
        publishedH5Scripts: assets.bundles.size,
        localQuizQuestions: [...assets.answers.values()].filter(
          (answer) => answer === 1 || answer === 2,
        ).length,
        saltMapConfigured:
          env.GAME_WS_ENDPOINT === "wss://xxz-xyzw.hortorgames.com/agent" &&
          !!env.GAME_WS_ALLOWED_HOSTS?.includes(battlefieldHost),
        assetRootConfigured: !!env.GAME_ASSETS_ROOT,
      },
    );
    releaseRoutes(api, db, hub);
    adminRoutes(
      api,
      db,
      env.JWT_REFRESH_SECRET,
      auth,
      tasks,
      hub,
      readMaintenance,
    );
    h5DebugRoutes(api, env.DB_PATH);
    api.addHook("onResponse", async (req) => {
      if (
        req.method === "POST" &&
        req.routeOptions.url?.startsWith("/api/v1/auth/")
      ) {
        if (req.actorId) tasks.revalidatePlayers(req.actorId);
        hub.revalidate();
      }
    });
    api.register(
      async (routes) =>
        authRoutes(routes, db, env, auth, csrf, options.deliver ?? smtp(env)),
      { prefix: "/api/v1/auth" },
    );
    api.get(
      "/api/v1/system/health",
      {
        config: { public: true },
        schema: { response: response(SystemHealthSchema) },
      },
      async (req) =>
        success(req, {
          status: "ok",
          version: "3.0.0",
          protocolStatus,
          maintenanceMode: readMaintenance().enabled,
          uptimeSeconds: Math.floor(process.uptime()),
        }),
    );
    api.get(
      "/api/v1/game/protocol/status",
      { schema: { response: response(ProtocolStatusSchema) } },
      async (req) =>
        success(req, {
          status: protocolStatus,
          adapterName: adapter.adapterName,
        }),
    );
    roleRoutes(
      api,
      db,
      env,
      adapter,
      tasks,
      auth,
      options.exchange ?? exchange,
      wechat,
    );
    api.register(async (child) =>
      binRoutes(child, db, env.TOKEN_ENCRYPTION_KEY, auth, tasks.forgetBin),
    );
    if (env.NODE_ENV !== "production")
      api.get(
        "/api/v1/openapi.json",
        { config: { public: true }, schema: { hide: true } },
        async () => api.swagger(),
      );
  });
  return app;
}
