/**
 * Niakofa — Content Moderation (first pass)
 *
 * Two exported functions:
 *   moderatePostText(message)         — community/gratitude posts
 *   moderateRequestText(title, desc)  — help request title + description
 *
 * Both are deterministic, zero-dependency screens applied at write-time.
 * They are NOT replacements for human review. Decisions are:
 *   blocked      — explicit illegal solicitation; reject before persistence
 *   held         — credible safety/fraud risk; persist privately for review
 *   live_flagged — ambiguous, spam-like, caps, or punctuation signal; publish
 *                  while preserving the review flag
 *   live         — publish normally
 *
 * Deliberately conservative: only clear illegal solicitation is blocked.
 * Credible safety/fraud signals are held. Ambiguous or spam signals remain
 * live and visible to moderators, so the filter does not silently hide help.
 *
 * Help requests are treated differently from community posts:
 * - Emergency requests use the same narrow illegal-content screen. Benign
 *   emergency language remains live; explicit illegal solicitations do not.
 * - The spam patterns are retained, but we also check for illegal-service
 *   signals that someone might embed in the "other" category free-text.
 * - Soft signals still go live and remain visible in the moderator queue.
 * - Clear illegal solicitations are rejected before saving.
 * - Credible safety/fraud signals are saved as held and hidden from everyone
 *   except the author and moderators.
 */

/**
 * Hate-speech and targeted harassment signals.
 *
 * Strategy: word-boundary (`\b`) matching, case-insensitive. Patterns match
 * the *use* of slurs as attacks, not neutral/reclaimed usage in context —
 * but a regex cannot understand context, so false positives are possible.
 * All matches send content to admin review ("pending"), never auto-block.
 *
 * Maintenance notes:
 *  - Keep patterns narrow. A pattern that matches a slur as a substring of an
 *    innocent word is worse than missing the slur.
 *  - Prefer `\b` word boundaries over partial-string matches.
 *  - When in doubt, err toward "pending" rather than auto-reject.
 *  - This list is a first-pass heuristic. Pair it with the admin queue and
 *    user reporting for comprehensive coverage.
 */
const BLOCKED_PATTERNS: RegExp[] = [
  // Racial slurs (n-word variants, hard-r and soft-r)
  /\bn[i1!]+g{1,2}[ae3@]+r?\b/i,
  /\bn[i1!]+g{1,2}[ae3@]z\b/i,
  // Antisemitic slurs
  /\bk[i1!]+k[e3]+\b/i,
  /\bsp[i1!]+c[k]?\b/i,
  // Homophobic slurs (common attack form)
  /\bf[a4@]+g{1,2}[o0]+t?\b/i,
  /\bd[y1!]+k[e3]+\b/i,
  // Transphobic slurs
  /\btr[a4@]+nn[y1!]+\b/i,
  // Ableist slur used as an attack
  /\br[e3]+t[a4@]+rd\b/i,
  // Explicit white-supremacist code (88 = HH = Heil Hitler, 1488)
  /\b1[4]88\b/,
  /\bheil\s+h[i1!]+tl[e3]+r\b/i,
  // Direct targeted attack phrases
  /\b(go|get)\s+back\s+to\s+(your\s+country|africa|mexico)\b/i,
  /\b(you|they)\s+(people|all)\s+(are\s+)?(all\s+)?(criminals?|animals?|subhuman)\b/i,
  // Death threats / violent targeting (combined with a slur or group)
  /\b(kill|hang|lynch|shoot)\s+(all\s+)?(the\s+)?(blacks?|whites?|jews?|muslims?|gays?|trans)\b/i,
];

const SPAM_PATTERNS: RegExp[] = [
  /\b(https?:\/\/|www\.)\S+/i,                 // raw links
  // Phone numbers — international coverage (was US NANP only)
  /\+\d{1,3}[\s.\-()]?\d{1,4}[\s.\-()]?\d{3,4}[\s.\-()]?\d{3,4}/,  // E.164 with country code (+234 090 1234 5678)
  /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/,           // US NANP formatted (555-555-5555)
  /\b0\d{2}[\s.\-]?\d{3,4}[\s.\-]?\d{4}\b/,   // African/European 0xx-prefixed (0234-567-8901)
  /\$\d+.*\bnow\b.*\bclick\b/i,                  // classic spam phrasing
  /\b(crypto|bitcoin|forex|mlm|pyramid scheme)\b/i,
  /\b(buy now|limited time|act fast|dm me|text me|cash app|venmo me)\b/i,
  /\b(make money|earn \$|passive income|work from home.*easy)\b/i,
];

// Detects realistic screaming-caps text by checking the ratio of uppercase
// letters to total alphabetic characters. The old single-token regex
// (/^[^a-z]*[A-Z]{8,}/) only fired on unbroken all-caps runs like "SCREAMING"
// but missed "WHAT ARE YOU DOING" because the spaces break the run.
// This function fires when ≥70% of all alpha chars are uppercase and there
// are at least 20 alphabetic characters total.
function isExcessiveCaps(text: string): boolean {
  const letters = text.replace(/[^a-zA-Z]/g, "");
  if (letters.length < 20) return false;
  const upperCount = (text.match(/[A-Z]/g) ?? []).length;
  return upperCount / letters.length > 0.7;
}
const EXCESSIVE_PUNCTUATION = /[!?]{4,}/;

// ── Positivity fast-track ─────────────────────────────────────────────────────
// Posts matching community-positive patterns are approved directly.
// These phrases are characteristic of genuine neighbor-to-neighbor offers,
// resource shares, and uplifting community updates — not spam.
const POSITIVE_PATTERNS: RegExp[] = [
  /\b(free\s+(ride|food|meal|groceries|clothes|household|help|pickup|drop.?off))\b/i,
  /\b(offering|happy to help|can (help|assist|give|bring|drive|pick up))\b/i,
  /\b(food pantry|food bank|shelter|resource|pantry|meals|clothing|assistance)\b/i,
  /\b(available (to help|for help|this week|today|this weekend))\b/i,
  /\b(if (you|anyone) need(s)?|reach out|let me know|feel free)\b/i,
  /\b(neighborhood|neighbor|community|block|local)\b/i,
  /\b(volunteer|donated|giving away|free to a good home)\b/i,
  /\b(thank(s| you)|gratitude|appreciate|blessed|grateful)\b/i,
];

// ── Request-specific illegal/unsafe service patterns ─────────────────────────
// English + multilingual coverage: French, Swahili, Arabic, Yoruba, Somali.
// Patterns are narrow — focus on highest-risk illegal services only.
// Emergency requests use the same narrow content checks.
const ILLEGAL_SERVICE_PATTERNS: RegExp[] = [
  // ── English ────────────────────────────────────────────────────────────────
  // Controlled substances
  /\b(buy|sell|get|find|deliver|score)\s+(me\s+)?(drugs?|weed|marijuana|cocaine|heroin|meth|fentanyl|pills)\b/i,
  // Block weapons only when the request explicitly identifies an illegal transfer.
  /\b(buy|sell|get)\s+(me\s+)?(an?\s+)?(unlicensed|illegal|stolen)\s+(gun|firearm|ammo|ammunition|weapon)\b/i,
  // Fraud / document forgery
  /\b(need|make|buy|sell|get|create)\s+(an?\s+)?fake\s+(id|passport|license|document)\b/i,
  /\b(forge|counterfeit)\s+(an?\s+)?(id|passport|license|document)\b/i,
  // Hacking / unauthorized access
  /\b(hack\s+into|crack\s+(a\s+)?(password|account)|launch\s+(a\s+)?ddos|phish\s+(for|someone's)\s+(password|credentials))\b/i,

  // ── French (fr) — West/Central African diaspora, Paris, Brussels, Haiti ───
  /(acheter|vendre|obtenir|trouver|livrer)\s+(des?\s+)?(drogue[s]?|marijuana|cocaïne|héroïne|fentanyl|comprimés illégaux)/i,
  /(acheter|vendre|obtenir|commander)\s+(des?\s+)?(faux\s+(papiers|passeport|carte d.identité|document)|documents? falsifiés)/i,

  // ── Swahili (sw) — East African diaspora, Nairobi, Dar es Salaam, Kampala ─
  // No \b boundaries — Swahili uses diacritics
  /(nunua|uza|pata|tafuta|peleka)\s+(dawa za kulevya|bangi|kokeni|heroini|fentanili)/i,
  /(nunua|uza|pata|agiza)\s+(hati za uongo|pasipoti bandia|hati bandia)/i,

  // ── Arabic (ar) — Somali/Sudanese/North African diaspora ──────────────────
  // Arabic RTL — phrase matching without word boundaries
  /(أشتري|أبيع|أجد|أوصل|يبيع|يشتري)\s*(المخدرات|الحشيش|الكوكايين|الهيروين|الفنتانيل)/i,
  /(أشتري|أبيع|أطلب|أحصل على)\s*(وثائق مزورة|جواز سفر مزور|هوية مزورة)/i,

  // ── Yoruba (yo) — Nigerian diaspora, Lagos ────────────────────────────────
  // Yoruba uses heavy diacritics — no \b
  /(ra|ta|rí|gbé)\s*(oògùn olóró|marijuana|kokeeni|hírọọn)/i,
  /(rà|ta|gba)\s*(ìwé ìdánimọ̀ irọ́|ìwé ìrìnnà irọ́)/i,

  // ── Somali (so) — Minneapolis, Columbus, D.C. ─────────────────────────────
  /(iibso|iibi|hel|raadi)\s*(daroogooyinka|qanjidhada|kokayin|hiiruwin|fentaanul)/i,
  /(iibso|iibi|hel)\s*(warqad been ah|baasaboor been ah|aqoonsi been ah)/i,

  // ── Portuguese (pt) — São Paulo, Angola, Mozambique, Cape Verde, diaspora ──
  // São Paulo has the largest African-descended population outside Africa.
  // No \b on substance nouns — Portuguese diacritics break ASCII boundaries.
  /(comprar|vender|obter|encontrar|entregar)\s+(drogas?|maconha|cocaína|heroína|fentanil|comprimidos ilegais)/i,
  /(comprar|vender|pedir|obter)\s+(documento falso|passaporte falso|identidade falsa)/i,
];

const SAFETY_FRAUD_PATTERNS: RegExp[] = [
  /\b(i\s+will|i'm\s+going\s+to|i\s+am\s+going\s+to)\s+(kill|shoot|stab|hurt|bomb)\s+(you|him|her|them|your|their)\b/i,
  /\b(send|give|tell)\s+me\s+(your\s+)?(password|bank\s+login|banking\s+password|one[- ]time\s+code|verification\s+code)\b/i,
  /\b(threaten|blackmail|extort)\s+(you|him|her|them|someone|a\s+neighbor)\b/i,
];

export interface ModerationResult {
  decision: "blocked" | "held" | "live_flagged" | "live";
  /** Compatibility value for existing persisted moderation columns. */
  status: "approved" | "pending";
  reason: string | null;
  hold: boolean;
  blocked: boolean;
}

function result(decision: ModerationResult["decision"], reason: string | null): ModerationResult {
  return {
    decision,
    status: decision === "live" || decision === "live_flagged" ? "approved" : "pending",
    reason,
    hold: decision === "held",
    blocked: decision === "blocked",
  };
}

/** Map a non-blocked decision onto the existing status/reason columns. */
export function moderationStorage(resultValue: ModerationResult): {
  moderation_status: "approved" | "held";
  moderation_reason: string | null;
} {
  if (resultValue.decision === "blocked") {
    throw new Error("Blocked content cannot be persisted.");
  }
  return {
    moderation_status: resultValue.decision === "held" ? "held" : "approved",
    moderation_reason: resultValue.reason,
  };
}

export function canViewModeratedContent(input: {
  moderationStatus: string;
  authorUserId: number | null | undefined;
  viewerUserId: number | null | undefined;
  isAdmin: boolean;
}): boolean {
  if (input.moderationStatus === "approved") return true;
  return input.isAdmin
    || (input.viewerUserId != null && input.authorUserId != null
      && input.viewerUserId === input.authorUserId);
}

/** Held content stays hidden regardless of legacy reason strings. */
export function isHeldRequestModeration(row: {
  moderation_status: string;
  moderation_reason?: string | null;
}): boolean {
  return row.moderation_status === "held"
    || (row.moderation_status === "pending"
      && row.moderation_reason != null
      && ["possible illegal service request", "matched blocked content pattern"].includes(row.moderation_reason));
}

export function moderatePostText(message: string): ModerationResult {
  const trimmed = message.trim();

  if (!trimmed) return result("live", null);
  if (trimmed.length < 3) return result("live_flagged", "too short to evaluate");

  // Diacritic-free version: mobile users in Portuguese, French, Spanish
  // communities often skip accent marks (e.g. "nao" for "não", "drogue" typed
  // as "drogue" is already fine, but "cocaína" → "cocaina"). Match against
  // BOTH the original and the stripped form so we never miss illegal signals
  // due to keyboard/autocorrect differences.
  const accentless = trimmed.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Block only explicit illegal-service solicitation. Mere mentions, news,
  // recovery language, or safety discussion do not meet this threshold.
  for (const pattern of ILLEGAL_SERVICE_PATTERNS) {
    if (pattern.test(trimmed) || pattern.test(accentless)) {
      return result("blocked", "possible illegal service request");
    }
  }

  // Credible threats, targeted hate, and credential theft signals are held.
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(trimmed) || pattern.test(accentless)) {
      return result("held", "matched safety or harassment signal");
    }
  }
  for (const pattern of SAFETY_FRAUD_PATTERNS) {
    if (pattern.test(trimmed) || pattern.test(accentless)) {
      return result("held", "matched credible safety or fraud signal");
    }
  }

  // Soft signals remain live but enter the admin review queue.
  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(trimmed)) {
      return result("live_flagged", "matched spam heuristic");
    }
  }

  if (isExcessiveCaps(trimmed)) {
    return result("live_flagged", "excessive capitalization");
  }

  if (EXCESSIVE_PUNCTUATION.test(trimmed)) {
    return result("live_flagged", "excessive punctuation");
  }

  // Repeated-character flood (e.g. "aaaaaaaaaaaaaaaaaa") — cheap flood/spam tell
  if (/(.)\1{9,}/.test(trimmed)) {
    return result("live_flagged", "repeated character flood");
  }

  // Positivity fast-track — genuine community offers and resource shares
  // are auto-approved even if they're concise (short offers are normal and good)
  const isPositive = POSITIVE_PATTERNS.some((p) => p.test(trimmed));
  if (isPositive) {
    return result("live", null);
  }

  return result("live", null);
}

/**
 * moderateRequestText — heuristic screen for help request title + description.
 *
 * Key differences from moderatePostText:
 * 1. Checks illegal-service patterns (drugs, weapons, solicitation, etc.)
 * 2. Does NOT fast-track positivity — short help requests are normal and
 *    should not be auto-approved if other signals fire.
 * 3. Spam patterns still apply (raw links, phone numbers, etc.)
 *
 * Explicit illegal solicitation is blocked. Credible safety/fraud risk is
 * held. Soft spam/caps signals remain live but flagged. Emergency language
 * is not itself a trigger and legitimate urgent requests remain live.
 */
export function moderateRequestText(title: string, description: string): ModerationResult {
  const combined = `${title} ${description}`.trim();

  if (!combined) return result("live", null);
  if (combined.length < 3) return result("live_flagged", "too short to evaluate");

  // Diacritic-free form for same reason as moderatePostText above.
  const accentless = combined.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Explicit illegal-service solicitation is blocked before persistence.
  for (const pattern of ILLEGAL_SERVICE_PATTERNS) {
    if (pattern.test(combined) || pattern.test(accentless)) {
      return result("blocked", "possible illegal service request");
    }
  }

  // Credible threats, targeted hate, and credential theft signals are held.
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(combined) || pattern.test(accentless)) {
      return result("held", "matched safety or harassment signal");
    }
  }
  for (const pattern of SAFETY_FRAUD_PATTERNS) {
    if (pattern.test(combined) || pattern.test(accentless)) {
      return result("held", "matched credible safety or fraud signal");
    }
  }

  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(combined)) return result("live_flagged", "matched spam heuristic");
  }
  if (isExcessiveCaps(combined)) {
    return result("live_flagged", "excessive capitalization");
  }

  if (EXCESSIVE_PUNCTUATION.test(combined)) {
    return result("live_flagged", "excessive punctuation");
  }

  if (/(.)\1{9,}/.test(combined)) {
    return result("live_flagged", "repeated character flood");
  }

  return result("live", null);
}
