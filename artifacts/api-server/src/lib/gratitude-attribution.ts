import { z } from "zod";

// Gratitude posts appear in the public Community feed naming the helper who
// was thanked. The client used to supply request_id/helper_id as unbounded
// numbers (a fractional id 500s against the integer columns) plus free-text
// helper_name/request_title, so any signed-in user could publish a post
// attributing help to any name/id — including help that never happened.
// Attribution is now derived server-side from the request/helper rows; the
// name/title fields are still accepted (older clients send them) but never
// stored as supplied.
export const CreateGratitudeBody = z.object({
  request_id: z.number().int().positive().optional(),
  helper_id: z.number().int().positive().optional(),
  helper_name: z.string().max(120).optional(),
  message: z.string().trim().min(3).max(500),
  request_title: z.string().max(120).optional(),
});

export type CreateGratitudeInput = z.infer<typeof CreateGratitudeBody>;

export interface GratitudeRequestRow {
  requester_id: number;
  helper_id: number | null;
  title: string;
}

export interface GratitudeHelperRow {
  name: string;
}

export type GratitudeAttribution =
  | {
      ok: true;
      request_id: number | null;
      helper_id: number | null;
      helper_name: string | null;
      request_title: string | null;
    }
  | { ok: false; status: number; error: string };

/**
 * Resolve who a gratitude post may name. `request` is the row for
 * body.request_id (null when not found / not supplied); `helper` is the row
 * for the effective helper id (the request's helper, or body.helper_id for a
 * general post). Only the requester may post gratitude tied to a request,
 * and only naming that request's actual helper.
 */
export function resolveGratitudeAttribution(args: {
  authorId: number;
  body: CreateGratitudeInput;
  request: GratitudeRequestRow | null;
  helper: GratitudeHelperRow | null;
}): GratitudeAttribution {
  const { authorId, body, request, helper } = args;

  if (body.request_id !== undefined) {
    if (!request) return { ok: false, status: 404, error: "Request not found" };
    if (request.requester_id !== authorId) {
      return { ok: false, status: 403, error: "You can only post gratitude for your own request" };
    }
    if (body.helper_id !== undefined && body.helper_id !== request.helper_id) {
      return { ok: false, status: 400, error: "helper_id does not match this request's helper" };
    }
    return {
      ok: true,
      request_id: body.request_id,
      helper_id: request.helper_id,
      helper_name: request.helper_id !== null ? (helper?.name ?? null) : null,
      request_title: request.title,
    };
  }

  if (body.helper_id !== undefined) {
    if (!helper) return { ok: false, status: 404, error: "Helper not found" };
    return {
      ok: true,
      request_id: null,
      helper_id: body.helper_id,
      helper_name: helper.name,
      request_title: null,
    };
  }

  // General community post: no helper/request attribution at all, whatever
  // name/title the client sent.
  return { ok: true, request_id: null, helper_id: null, helper_name: null, request_title: null };
}
