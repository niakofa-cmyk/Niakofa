import { z } from "zod";

// A private thank-you must point to a completed request. Participant identity,
// helper identity, and request text are always resolved from server-owned rows.
export const CreateGratitudeBody = z.object({
  request_id: z.number().int().positive(),
  message: z.string().trim().min(3).max(500),
}).strict();

export type CreateGratitudeInput = z.infer<typeof CreateGratitudeBody>;

export interface GratitudeRequestRow {
  requester_id: number;
  helper_id: number | null;
  title: string;
  status: string;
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
 * Resolve the participants for a private thank-you. Only the requester may
 * thank the helper assigned to a completed request.
 */
export function resolveGratitudeAttribution(args: {
  authorId: number;
  body: CreateGratitudeInput;
  request: GratitudeRequestRow | null;
  helper: GratitudeHelperRow | null;
}): GratitudeAttribution {
  const { authorId, body, request, helper } = args;

  if (!request) return { ok: false, status: 404, error: "Request not found" };
  if (request.requester_id !== authorId) {
    return { ok: false, status: 403, error: "You can only thank the helper on your own request" };
  }
  if (request.status !== "completed" || request.helper_id === null) {
    return { ok: false, status: 409, error: "A completed request with an assigned helper is required" };
  }
  if (!helper) return { ok: false, status: 404, error: "Helper not found" };

  return {
    ok: true,
    request_id: body.request_id,
    helper_id: request.helper_id,
    helper_name: helper.name,
    request_title: request.title,
  };
}
