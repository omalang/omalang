import type { Envelope } from "./envelope";
import type { RecordResult, RequestCode } from "./serverChecks";

export type CursorKind = "prefix" | "full_set";

export type PutResult = RecordResult & { index: number };

export type PutResponse = {
  results: PutResult[];
  info_cursor: string | null;
};

export type GetQuery = {
  pv: number;
  ch: "events" | "texts";
  ctx: string;
  after?: string;
  limit: number;
};

export type GetResponse = {
  records: Envelope[];
  cursor: string;
  caughtUp: boolean;
};

export type ErrorBody = {
  error: RequestCode | string;
  detail?: string;
};

export interface Backend {
  cursorKind: CursorKind;
  put(text: string): PutResponse | ErrorBody;
  get(q: GetQuery): GetResponse | ErrorBody;
}
