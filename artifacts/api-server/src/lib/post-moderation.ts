/**
 * Niakofa — Content Moderation (first pass)
 *
 * Two exported functions:
 *   moderatePostText(message)         — community/gratitude posts
 *   moderateRequestText(title, desc)  — help request title + description
 *
 * Both are deterministic, zero-dependency screens applied at write-time.
 * They are NOT replacements for human review — they decide whether content
 * goes straight to "approved" or gets held as "pending" for an admin.
 *
 * Deliberately conservative: false positives (held for review) are an
 * acceptable cost; false negatives (harmful content going live) are not.
 * When in doubt, return "pending".
 *
 * Help requests are treated differently from community posts:
 * - Emergency requests ALWAYS bypass the heuristic (life safety > screening).
 * - The spam patterns are retained, but we also check for illegal-service
 *   signals that someone might embed in the "other" category free-text.
 * - Soft "pending" requests (spam/caps/punctuation) still go live so a
 *   genuine need is not blocked by a heuristic false positive, flagged for
 *   admin review via GET /admin/requests/flagged. Severe matches
 *   (illegal-service / blocked-content patterns) return hold=true: the
 *   caller stores moderation_status='held', which is hidden from helpers
 *   and unclaimable until an admin approves it.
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
// Emergency requests bypass this check entirely (life safety > screening).
const ILLEGAL_SERVICE_PATTERNS: RegExp[] = [
  // ── English ────────────────────────────────────────────────────────────────
  // Controlled substances
  /\b(buy|sell|get|find|deliver|score)\s+(me\s+)?(drugs?|weed|marijuana|cocaine|heroin|meth|fentanyl|pills)\b/i,
  /\b(controlled\s+substance|illegal\s+substance)\b/i,
  // Weapons (not lawful transfers — the "buy" intent is the signal)
  /\b(buy|sell|get)\s+(me\s+)?(unlicensed\s+)?(gun|firearm|ammo|ammunition|weapon)\b/i,
  // Solicitation / trafficking signals
  /\b(hire|book|find|get|need)\s+(an?\s+)?(escort|sex\s+worker|prostitut)\b/i,
  /\b(prostitut|sex\s+work|adult\s+service|happy\s+ending)\b/i,
  // Fraud / document forgery
  /\b(fake\s+(id|passport|license|document)|forge|counterfeit)\b/i,
  // Hacking / unauthorized access
  /\b(hack\s+(into|an?|my)|crack\s+(password|account)|ddos|phishing)\b/i,

  // ── French (fr) — West/Central African diaspora, Paris, Brussels, Haiti ───
  /(acheter|vendre|obtenir|trouver|livrer)\s+(des?\s+)?(drogue[s]?|marijuana|cocaïne|héroïne|fentanyl|comprimés illégaux)/i,
  /(prostitution|escorte sexuelle|travailleur.{0,5}du sexe|service sexuel)/i,
  /(faux\s+(papiers|passeport|carte d.identité|document)|falsifi|contrefaçon)/i,
  /(pirater|accès non autorisé|hameçonnage)/i,

  // ── Swahili (sw) — East African diaspora, Nairobi, Dar es Salaam, Kampala ─
  // No \b boundaries — Swahili uses diacritics
  /(nunua|uza|pata|tafuta|peleka)\s+(dawa za kulevya|bangi|kokeni|heroini|fentanili)/i,
  /(ukahaba|biashara ya ngono|huduma za ngono)/i,
  /(hati za uongo|pasipoti ya bangi|hati bandia)/i,
  /(kuingia bila ruhusa|ku-hack|udanganyifu wa mtandao)/i,

  // ── Arabic (ar) — Somali/Sudanese/North African diaspora ──────────────────
  // Arabic RTL — phrase matching without word boundaries
  /(أشتري|أبيع|أجد|أوصل|يبيع|يشتري)\s*(المخدرات|الحشيش|الكوكايين|الهيروين|الفنتانيل)/i,
  /(دعارة|عاهرة|خدمات جنسية)/i,
  /(وثائق مزورة|جواز سفر مزور|هوية مزورة)/i,
  /(اختراق|قرصنة|تصيد احتيالي)/i,

  // ── Yoruba (yo) — Nigerian diaspora, Lagos ────────────────────────────────
  // Yoruba uses heavy diacritics — no \b
  /(ra|ta|rí|gbé)\s*(oògùn olóró|marijuana|kokeeni|hírọọn)/i,
  /(panṣaga|iṣẹ́ ìbálòpọ̀|asẹwó)/i,
  /(ìwé ìdánimọ̀ irọ́|ìwé ìrìnnà irọ́|jibiti|ìjẹ́bùú)/i,

  // ── Somali (so) — Minneapolis, Columbus, D.C. ─────────────────────────────
  /(iibso|iibi|hel|raadi)\s*(daroogooyinka|qanjidhada|kokayin|hiiruwin|fentaanul)/i,
  /(gaaduudnimo|shaqaalaha galmada|adeegyada jinsiga)/i,
  /(warqad been ah|baasaboor been ah|aqoonsiga been ah|khiyaano)/i,

  // ── Portuguese (pt) — São Paulo, Angola, Mozambique, Cape Verde, diaspora ──
  // São Paulo has the largest African-descended population outside Africa.
  // No \b on substance nouns — Portuguese diacritics break ASCII boundaries.
  /(comprar|vender|obter|encontrar|entregar)\s+(drogas?|maconha|cocaína|heroína|fentanil|comprimidos ilegais)/i,
  /(prostituição|garota de programa|serviço sexual|escolta sexual)/i,
  /(documento falso|passaporte falso|identidade falsa|falsificar|contrafação)/i,
  /(hackear|invadir\s+conta|acesso não autorizado|phishing|golpe digital)/i,
];

export interface ModerationResult {
  status: "approved" | "pending";
  reason: string | null;
  /** Severe request match: hold from helpers until admin review. */
  hold?: boolean;
}

const SEVERE_REQUEST_REASONS = new Set([
  "possible illegal service request",
  "matched blocked content pattern",
]);

/** True for a stored request row that must stay hidden/unclaimable:
 *  new severe rows are 'held'; legacy severe rows are still 'pending'
 *  with a severe reason and must be treated the same until reviewed. */
export function isHeldRequestModeration(row: {
  moderation_status: string;
  moderation_reason?: string | null;
}): boolean {
  return row.moderation_status === "held"
    || (row.moderation_status === "pending"
      && row.moderation_reason != null
      && SEVERE_REQUEST_REASONS.has(row.moderation_reason));
}

export function moderatePostText(message: string): ModerationResult {
  const trimmed = message.trim();

  if (trimmed.length < 3) {
    return { status: "pending", reason: "too short to evaluate" };
  }

  // Diacritic-free version: mobile users in Portuguese, French, Spanish
  // communities often skip accent marks (e.g. "nao" for "não", "drogue" typed
  // as "drogue" is already fine, but "cocaína" → "cocaina"). Match against
  // BOTH the original and the stripped form so we never miss illegal signals
  // due to keyboard/autocorrect differences.
  const accentless = trimmed.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Hard blocks — check before anything else
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(trimmed) || pattern.test(accentless)) {
      return { status: "pending", reason: "matched blocked content pattern" };
    }
  }

  // Spam signals — pending immediately if matched
  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { status: "pending", reason: "matched spam heuristic" };
    }
  }

  if (isExcessiveCaps(trimmed)) {
    return { status: "pending", reason: "excessive capitalization" };
  }

  if (EXCESSIVE_PUNCTUATION.test(trimmed)) {
    return { status: "pending", reason: "excessive punctuation" };
  }

  // Repeated-character flood (e.g. "aaaaaaaaaaaaaaaaaa") — cheap flood/spam tell
  if (/(.)\1{9,}/.test(trimmed)) {
    return { status: "pending", reason: "repeated character flood" };
  }

  // Positivity fast-track — genuine community offers and resource shares
  // are auto-approved even if they're concise (short offers are normal and good)
  const isPositive = POSITIVE_PATTERNS.some((p) => p.test(trimmed));
  if (isPositive) {
    return { status: "approved", reason: null };
  }

  // Default: approve if no signals fired. The moderation queue + user reports
  // catch what this heuristic misses.
  return { status: "approved", reason: null };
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
 * Returns "approved" or "pending". Soft pending (spam/caps) goes live
 * flagged; severe pending carries hold=true and must be held from helpers
 * until an admin approves it.
 *
 * Emergency requests should bypass this entirely — life safety > screening.
 */
export function moderateRequestText(title: string, description: string): ModerationResult {
  const combined = `${title} ${description}`.trim();

  if (combined.length < 3) {
    return { status: "pending", reason: "too short to evaluate" };
  }

  // Diacritic-free form for same reason as moderatePostText above.
  const accentless = combined.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  // Illegal service signals — most important check
  for (const pattern of ILLEGAL_SERVICE_PATTERNS) {
    if (pattern.test(combined) || pattern.test(accentless)) {
      return { status: "pending", reason: "possible illegal service request", hold: true };
    }
  }

  // Spam patterns — same as community posts
  for (const pattern of SPAM_PATTERNS) {
    if (pattern.test(combined)) {
      return { status: "pending", reason: `spam signal: ${pattern.source.slice(0, 40)}` };
    }
  }

  // Hard-block patterns (future: real classifier)
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(combined) || pattern.test(accentless)) {
      return { status: "pending", reason: "matched blocked content pattern", hold: true };
    }
  }

  if (isExcessiveCaps(combined)) {
    return { status: "pending", reason: "excessive capitalization" };
  }

  if (EXCESSIVE_PUNCTUATION.test(combined)) {
    return { status: "pending", reason: "excessive punctuation" };
  }

  if (/(.)\1{9,}/.test(combined)) {
    return { status: "pending", reason: "repeated character flood" };
  }

  return { status: "approved", reason: null };
}
