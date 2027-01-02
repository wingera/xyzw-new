import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import type { z } from "zod";
import { ApiError } from "../plugins/errorHandler.js";

const excluded = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  excluded.addSubnet(address, prefix);

export const unavailable = () =>
  new ApiError(503, "PROTOCOL_UNCONFIGURED", "授权服务未配置");
export const upstreamError = () =>
  new ApiError(502, "PROTOCOL_ERROR", "无法获取有效的授权数据");
export function checkHost(url: URL, allowed: readonly string[]) {
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    isIP(url.hostname) ||
    !allowed.includes(url.hostname)
  )
    throw new ApiError(400, "VALIDATION_ERROR", "不支持此导入地址");
}
export function publicAddress(addresses: string[]) {
  if (
    !addresses.length ||
    addresses.some((ip) => isIP(ip) !== 4 || excluded.check(ip))
  )
    throw upstreamError();
  return addresses[0]!;
}
export type Exchange = (
  url: URL,
  body?: object,
  key?: string,
) => Promise<unknown>;
export const exchange: Exchange = async (url, body, key) => {
  const signal = AbortSignal.timeout(8000);
  const deadline = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(upstreamError()), {
      once: true,
    }),
  );
  const ip = publicAddress(
    await Promise.race([resolve4(url.hostname), deadline]),
  );
  return new Promise((resolve, reject) => {
    const fail = () => reject(upstreamError());
    const req = request(
      url,
      {
        method: body ? "POST" : "GET",
        signal,
        agent: false,
        family: 4,
        lookup: (_host, _opts, cb) => cb(null, ip, 4),
        headers: {
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(key ? { authorization: "Bearer " + key } : {}),
        },
      },
      (res) => {
        if (
          res.statusCode !== 200 ||
          !/^application\/json(?:;|$)/i.test(res.headers["content-type"] ?? "")
        ) {
          res.destroy();
          fail();
          return;
        }
        const buffers: Buffer[] = [];
        let size = 0;
        res.on("error", fail);
        res.on("aborted", fail);
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1048576) {
            res.destroy();
            fail();
            return;
          }
          buffers.push(chunk);
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(buffers).toString("utf8")));
          } catch {
            fail();
          }
        });
      },
    );
    req.on("error", fail);
    req.end(body ? JSON.stringify(body) : undefined);
  });
};
export async function validated<S extends z.ZodType>(
  input: Promise<unknown>,
  schema: S,
): Promise<z.output<S>> {
  try {
    return schema.parse(await input) as z.output<S>;
  } catch {
    throw upstreamError();
  }
}
