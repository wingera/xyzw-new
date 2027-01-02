import type { ErrorCode } from "@xyzw/contracts";

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown[],
  ) {
    super(message);
  }
}
export const unauthorized = () =>
  new ApiError(401, "UNAUTHORIZED", "请重新登录");
export const invalid = () =>
  new ApiError(401, "AUTH_INVALID_CREDENTIALS", "账号、密码或验证码不正确");
export const conflict = () =>
  new ApiError(409, "CONFLICT", "当前状态不允许此操作");
export const missing = () =>
  new ApiError(404, "RESOURCE_NOT_FOUND", "资源不存在");
