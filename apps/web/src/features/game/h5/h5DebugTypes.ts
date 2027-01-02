import type { H5DebugFrameFormat } from "@xyzw/contracts";

export interface DecodedH5CommandFrame {
  ok: true;
  format: Exclude<H5DebugFrameFormat, "binary">;
  compressed: boolean;
  byteLength: number;
  cmd: string | null;
  seq: number | null;
  resp: number | null;
  ack: number | null;
  packetTime: number | string | null;
  code: number | null;
  error: string | null;
  envelope: Record<string, unknown>;
  body: unknown;
  structure: unknown;
}

export interface FailedH5CommandFrame {
  ok: false;
  format: "binary";
  byteLength: number;
  reason: string;
  rawHexPreview: string;
}

export type InspectedH5CommandFrame =
  | DecodedH5CommandFrame
  | FailedH5CommandFrame;

export interface CapturedCommand {
  id: number;
  dir: "out" | "in";
  at: number;
  url: string;
  frame: InspectedH5CommandFrame;
}
