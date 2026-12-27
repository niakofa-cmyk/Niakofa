// Normalize a user-entered phone number to E.164 for Twilio SMS.
// Twilio rejects anything that is not E.164, so a contact saved as
// "817 555 0100" or "(817) 555-0100" looked saved in Profile but could
// never receive an SOS text. Accept the common ways people type a US
// number (10 digits, or 11 starting with 1) and already-international
// +<country><number> forms; reject everything else so the caller can
// tell the user at save time instead of failing silently during an SOS.
export function normalizePhoneE164(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;
  // Letters or other junk that survived digit-stripping (e.g. "mom",
  // "817-CALL-NOW") must not quietly become a shorter number.
  if (/[a-zA-Z]/.test(trimmed)) return null;
  if (hasPlus) {
    // E.164: country code + subscriber number, 8–15 digits total,
    // first digit (country code) never 0.
    return digits.length >= 8 && digits.length <= 15 && !digits.startsWith("0")
      ? `+${digits}`
      : null;
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}
