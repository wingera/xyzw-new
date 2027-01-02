import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { checkHost, publicAddress, upstreamError } from "./remote.js";

export type HttpTransportRequest = {
  url: URL;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  allowHosts: readonly string[];
  maxBytes: number;
  timeoutMs: number;
  redirects?: number;
};

export type HttpTransportResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
};

export type HttpTransport = (
  request: HttpTransportRequest,
) => Promise<HttpTransportResponse>;

export class TransportTimeoutError extends Error {}

function deadline<T>(value: Promise<T>, timeoutMs: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TransportTimeoutError()), timeoutMs).unref();
    value.then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function once(
  url: URL,
  ip: string,
  input: HttpTransportRequest,
): Promise<HttpTransportResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      reject(signal.aborted ? new TransportTimeoutError() : upstreamError());
    };
    const signal = AbortSignal.timeout(input.timeoutMs);
    signal.addEventListener("abort", fail, { once: true });
    const body =
      input.body === undefined
        ? undefined
        : typeof input.body === "string"
          ? Buffer.from(input.body)
          : Buffer.from(input.body);
    const req = request(
      url,
      {
        method: input.method ?? "GET",
        agent: false,
        family: 4,
        lookup: (_host, _options, callback) => callback(null, ip, 4),
        signal,
        headers: {
          "accept-encoding": "identity",
          ...(body ? { "content-length": String(body.length) } : {}),
          ...input.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const headers = res.headers;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > input.maxBytes) {
            res.destroy();
            fail();
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", fail);
        res.on("aborted", fail);
        res.on("end", () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", fail);
          resolve({
            status: res.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/**
 * HTTPS-only transport with an exact host allowlist, public IPv4 pinning,
 * manual redirects, a hard timeout and a response size cap.
 */
export const secureTransport: HttpTransport = async (input) => {
  let url = input.url;
  const expiresAt = performance.now() + input.timeoutMs;
  function remaining() {
    const ms = Math.ceil(expiresAt - performance.now());
    if (ms <= 0) throw new TransportTimeoutError();
    return ms;
  }
  for (let hop = 0; ; hop++) {
    checkHost(url, input.allowHosts);
    const ip = publicAddress(
      await deadline(resolve4(url.hostname), remaining()),
    );
    const response = await once(url, ip, { ...input, timeoutMs: remaining() });
    const location = response.headers.location;
    if (
      response.status >= 300 &&
      response.status < 400 &&
      typeof location === "string"
    ) {
      if (hop >= (input.redirects ?? 2) || (input.method ?? "GET") !== "GET")
        throw upstreamError();
      url = new URL(location, url);
      continue;
    }
    return response;
  }
};
