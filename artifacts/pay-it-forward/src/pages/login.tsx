import { useState, useEffect, type ReactNode } from "react";
import { useLocation } from "wouter";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import {
  Mail, User, Lock, Eye, EyeOff, Loader2, MapPin, Shield, Baby,
  KeyRound, CheckCircle2, ChevronDown, ChevronUp, Globe, Car, Wrench,
  Clock, AlertCircle, MessageCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppContext } from "@/lib/AppContext";
import type { User as AppUser } from "@workspace/api-client-react";
import { GoogleOAuthProvider, GoogleLogin } from "@react-oauth/google";

// VITE_GOOGLE_CLIENT_ID must be set to enable Google Sign-In.
// If unset (empty string), the Google button is hidden and email+password is the only option.
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";

type ApiAuthResponse = Partial<AppUser> & {
  error?: string;
  error_code?: string;
  user_id?: number;
  user_email?: string;
  user_name?: string;
  token?: string;
  user?: AppUser;
};
import { setToken } from "@/lib/auth";
import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { toast } from "@/hooks/use-toast";
import { useTranslation } from "react-i18next";
import { NiaOrb, useIsLowEndDevice } from "@/components/NiaDrawer";
import { consumeReturnTo } from "@/lib/return-to";
import { PrivacyContent, TermsContent } from "@/components/LegalContent";
import { PublicFooterNav } from "@/pages/public-pages";

type Mode = "login" | "register";

// ── Helper profile constants ──────────────────────────────────────────────────

const HELPER_SKILLS = [
  { id: "plumbing",         label: "Plumbing",         emoji: "🔧" },
  { id: "electrical",       label: "Electrical",        emoji: "⚡" },
  { id: "carpentry",        label: "Carpentry",         emoji: "🪚" },
  { id: "painting",         label: "Painting",          emoji: "🖌️" },
  { id: "yard_work",        label: "Yard Work",         emoji: "🌿" },
  { id: "heavy_lifting",    label: "Heavy Lifting",     emoji: "💪" },
  { id: "drives_truck",     label: "Drives Truck",      emoji: "🚛" },
  { id: "cdl_driver",       label: "CDL Driver",        emoji: "🚚" },
  { id: "grocery_shopping", label: "Grocery Shopping",  emoji: "🛒" },
  { id: "cooking",          label: "Cooking",           emoji: "🍳" },
  { id: "childcare",        label: "Childcare",         emoji: "👶" },
  { id: "elder_care",       label: "Elder Care",        emoji: "🧓" },
  { id: "medical_support",  label: "Medical Support",   emoji: "💊" },
  { id: "tech_support",     label: "Tech Support",      emoji: "💻" },
  { id: "tutoring",         label: "Tutoring",          emoji: "📚" },
  { id: "translation",      label: "Translation",       emoji: "🌍" },
  { id: "pet_care",         label: "Pet Care",          emoji: "🐾" },
  { id: "food_delivery",    label: "Food Delivery",     emoji: "🍔" },
  { id: "event_setup",      label: "Event Setup",       emoji: "🎪" },
  { id: "emergency_first_aid", label: "First Aid",     emoji: "🚑" },
];

const HELPER_LANGUAGES = [
  "English", "Spanish", "Vietnamese", "Arabic", "Somali", "Swahili",
  "French", "Mandarin", "Hindi", "Urdu", "Tagalog", "Portuguese",
  "Amharic", "Korean", "Japanese", "Russian",
];

const HELPER_QUALIFICATIONS = [
  "CPR/First Aid certified",
  "Licensed contractor",
  "Licensed electrician",
  "Licensed plumber",
  "Certified EMT/Paramedic",
  "Certified teacher/tutor",
  "Food handler certified",
  "Commercial driver (CDL)",
  "Professional caregiver",
  "Fluent bilingual",
  "Military/Veteran",
  "Community volunteer experience",
  "Social work background",
];

const VEHICLE_OPTIONS = [
  { id: "car",        label: "Has a car",        emoji: "🚗" },
  { id: "truck",      label: "Drives a truck",   emoji: "🛻" },
  { id: "van",        label: "Has a van/SUV",    emoji: "🚐" },
  { id: "motorcycle", label: "Motorcycle",       emoji: "🏍️" },
  { id: "bicycle",    label: "Bicycle/E-bike",   emoji: "🚲" },
  { id: "none",       label: "No vehicle",       emoji: "🚶" },
];

// ── Helper signup form ─────────────────────────────────────────────────────────

function HelperProfileForm({
  selectedSkills, setSelectedSkills,
  selectedLanguages, setSelectedLanguages,
  selectedQuals, setSelectedQuals,
  vehicle, setVehicle,
  bio, setBio,
  socialLinks, setSocialLinks,
}: {
  selectedSkills: string[];
  setSelectedSkills: (s: string[]) => void;
  selectedLanguages: string[];
  setSelectedLanguages: (l: string[]) => void;
  selectedQuals: string[];
  setSelectedQuals: (q: string[]) => void;
  vehicle: string;
  setVehicle: (v: string) => void;
  bio: string;
  setBio: (b: string) => void;
  socialLinks: string;
  setSocialLinks: (s: string) => void;
}) {
  const [showAllSkills, setShowAllSkills] = useState(false);
  const [showQuals, setShowQuals] = useState(false);

  const toggleSkill = (id: string) => {
    setSelectedSkills(
      selectedSkills.includes(id)
        ? selectedSkills.filter(s => s !== id)
        : [...selectedSkills, id]
    );
  };

  const toggleLanguage = (lang: string) => {
    setSelectedLanguages(
      selectedLanguages.includes(lang)
        ? selectedLanguages.filter(l => l !== lang)
        : [...selectedLanguages, lang]
    );
  };

  const toggleQual = (q: string) => {
    setSelectedQuals(
      selectedQuals.includes(q)
        ? selectedQuals.filter(x => x !== q)
        : [...selectedQuals, q]
    );
  };

  const visibleSkills = showAllSkills ? HELPER_SKILLS : HELPER_SKILLS.slice(0, 10);

  return (
    <motion.div
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: 0.3 }}
      className="overflow-hidden"
    >
      <div className="space-y-4 pt-2 pb-1">
        {/* Skills */}
        <div>
          <div className="flex items-center gap-1.5 mb-2">
            <Wrench className="w-3.5 h-3.5 text-primary" />
            <span className="text-xs font-black uppercase tracking-wider text-foreground">
              Skills & Specialties <span className="text-destructive">*</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {visibleSkills.map(skill => (
              <button
                key={skill.id}
                type="button"
                onClick={() => toggleSkill(skill.id)}
                className={`flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-full border font-bold transition-all ${
                  selectedSkills.includes(skill.id)
                    ? "bg-primary/20 border-primary text-primary"
                    : "bg-card border-border text-muted-foreground hover:border-primary/40"
                }`}
              >
                <span>{skill.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowAllSkills(p => !p)}
              className="flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-full border border-dashed border-border text-muted-foreground hover:border-primary/40 transition-all"
            >
              {showAllSkills ? <><ChevronUp className="w-3 h-3" /> Less</> : <><ChevronDown className="w-3 h-3" /> More skills</>}
            </button>
          </div>
          {selectedSkills.length > 0 && (
            <p className="text-[10px] text-primary mt-1.5">{selectedSkills.length} skill{selectedSkills.length !== 1 ? "s" : ""} selected</p>
          )}
        </div>

        {/* Languages */}
        <div>
          <div className="flex items-center gap-1.5 mb-2">
            <Globe className="w-3.5 h-3.5 text-primary" />
            <span className="text-xs font-black uppercase tracking-wider text-foreground">Languages Spoken</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {HELPER_LANGUAGES.map(lang => (
              <button
                key={lang}
                type="button"
                onClick={() => toggleLanguage(lang)}
                className={`text-xs px-2.5 py-1.5 rounded-full border font-bold transition-all ${
                  selectedLanguages.includes(lang)
                    ? "bg-primary/20 border-primary text-primary"
                    : "bg-card border-border text-muted-foreground hover:border-primary/40"
                }`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>

        {/* Vehicle */}
        <div>
          <div className="flex items-center gap-1.5 mb-2">
            <Car className="w-3.5 h-3.5 text-primary" />
            <span className="text-xs font-black uppercase tracking-wider text-foreground">Transportation</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {VEHICLE_OPTIONS.map(v => (
              <button
                key={v.id}
                type="button"
                onClick={() => setVehicle(vehicle === v.id ? "" : v.id)}
                className={`flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-full border font-bold transition-all ${
                  vehicle === v.id
                    ? "bg-primary/20 border-primary text-primary"
                    : "bg-card border-border text-muted-foreground hover:border-primary/40"
                }`}
              >
                <span>{v.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Qualifications */}
        <div>
          <button
            type="button"
            onClick={() => setShowQuals(p => !p)}
            className="flex items-center gap-1.5 mb-2 text-xs font-black uppercase tracking-wider text-foreground w-full text-left"
          >
            <Shield className="w-3.5 h-3.5 text-primary" />
            <span>Certifications &amp; Qualifications</span>
            <span className="ml-auto">{showQuals ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}</span>
          </button>
          {showQuals && (
            <div className="space-y-2 bg-muted/30 rounded-xl p-3 border border-border">
              {HELPER_QUALIFICATIONS.map(q => (
                <label key={q} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedQuals.includes(q)}
                    onChange={() => toggleQual(q)}
                    className="accent-primary w-3.5 h-3.5 shrink-0"
                  />
                  <span className="text-xs text-muted-foreground">{q}</span>
                </label>
              ))}
            </div>
          )}
          {selectedQuals.length > 0 && (
            <p className="text-[10px] text-primary mt-1.5">{selectedQuals.length} qualification{selectedQuals.length !== 1 ? "s" : ""} selected</p>
          )}
        </div>

        {/* Bio */}
        <div>
          <div className="text-xs font-black uppercase tracking-wider text-foreground mb-1.5">About You (optional)</div>
          <textarea
            placeholder="Tell the community about yourself, why you want to help, and what makes you a great helper…"
            value={bio}
            onChange={e => setBio(e.target.value)}
            rows={3}
            maxLength={500}
            className="w-full bg-card border border-border rounded-2xl px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground resize-none"
          />
          <div className="text-[10px] text-muted-foreground mt-0.5 text-right">{bio.length}/500</div>
        </div>

        {/* Social links */}
        <div>
          <div className="text-xs font-black uppercase tracking-wider text-foreground mb-1.5">Social Media (optional)</div>
          <input
            type="text"
            placeholder="@instagram, Facebook profile, LinkedIn…"
            value={socialLinks}
            onChange={e => setSocialLinks(e.target.value)}
            className="w-full bg-card border border-border rounded-2xl px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
          />
        </div>

        {/* Pending notice */}
        <div className="flex items-start gap-2 bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-3">
          <Clock className="w-4 h-4 text-yellow-400 shrink-0 mt-0.5" />
          <p className="text-xs text-yellow-400 leading-relaxed">
            Your helper account will be <strong>held for admin review</strong> before you can accept requests. You'll be notified once approved.
          </p>
        </div>
      </div>
    </motion.div>
  );
}

// ── Spirit-animal orbit — living light animals circling the center orb ─────
// The redesign artwork is a flat image with the animals baked in, so the
// login adds its own animated layer: simple elegant silhouettes in Mist
// light, traveling a slow elliptical orbit (48s loop) around the living
// center orb (LoginCenterOrb) — the same role the original logo's satellite
// dots played, at village scale. Depth is faked with scale/opacity — small
// and dim on the far leg, large and bright on the near leg — and each
// animal trails two fading echoes as light-wakes. Only transform/opacity
// animate (the glow is a static drop-shadow), so the layer stays cheap. It
// is rendered only when the user has not requested reduced motion and the
// device is not low-end, and it pauses while the document is hidden. The
// layer fills the orb stage, so orbiters are centered on the orb itself
// (left 50% / top 50%).

const SPIRIT_ORBIT_DURATION_S = 48;
const SPIRIT_ORBIT_RX = 118;
const SPIRIT_ORBIT_RY = 128;
const SPIRIT_ORBIT_POINTS = 16;

type SpiritAnimalDef = {
  name: string;
  size: number;
  phaseDeg: number;
  shapes: ReactNode;
};

function SpiritSvg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="currentColor"
      className="h-full w-full"
      style={{ filter: "drop-shadow(0 0 6px rgba(126,191,217,0.75))" }}
    >
      {children}
    </svg>
  );
}

const SPIRIT_ANIMALS: SpiritAnimalDef[] = [
  {
    name: "eagle",
    size: 46,
    phaseDeg: 0,
    shapes: (
      <SpiritSvg>
        <path d="M2 30 Q18 21 30 33 Q32 35 34 33 Q46 21 62 30 Q48 45 36 47 Q32 48 28 47 Q16 45 2 30 Z" />
        <circle cx="32" cy="32" r="3.4" />
        <path d="M29.5 34.5 L34.5 34.5 L32 40 Z" />
      </SpiritSvg>
    ),
  },
  {
    name: "elephant",
    size: 44,
    phaseDeg: 60,
    shapes: (
      <SpiritSvg>
        <ellipse cx="27" cy="33" rx="16" ry="12" />
        <circle cx="45" cy="29" r="9" />
        <path d="M51 33 q7 9 3 19 q-1.5 4-5 2 q3-9 0-16 Z" />
        <ellipse cx="41" cy="29" rx="4.5" ry="6.5" fill="#0A1C2E" opacity="0.22" />
        <rect x="17" y="41" width="5.5" height="11" rx="2.5" />
        <rect x="31" y="41" width="5.5" height="11" rx="2.5" />
        <path d="M12 27 q-5 7-3 14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      </SpiritSvg>
    ),
  },
  {
    name: "sea turtle",
    size: 38,
    phaseDeg: 120,
    shapes: (
      <SpiritSvg>
        <ellipse cx="13" cy="24" rx="7" ry="3.5" transform="rotate(-32 13 24)" />
        <ellipse cx="51" cy="24" rx="7" ry="3.5" transform="rotate(32 51 24)" />
        <ellipse cx="16" cy="48" rx="6" ry="3" transform="rotate(28 16 48)" />
        <ellipse cx="48" cy="48" rx="6" ry="3" transform="rotate(-28 48 48)" />
        <ellipse cx="32" cy="35" rx="14" ry="15" />
        <ellipse cx="32" cy="35" rx="9" ry="10" fill="#0A1C2E" opacity="0.22" />
        <circle cx="32" cy="13" r="5" />
      </SpiritSvg>
    ),
  },
  {
    name: "crane",
    size: 42,
    phaseDeg: 180,
    shapes: (
      <SpiritSvg>
        <path d="M12 40 Q28 31 46 36 Q30 46 12 40 Z" />
        <path d="M24 35 Q28 16 44 18 Q36 28 33 38 Z" />
        <path d="M44 36 Q53 29 57 19" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <circle cx="58" cy="17" r="3.2" />
        <path d="M13 40 L3 46" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </SpiritSvg>
    ),
  },
  {
    name: "whale",
    size: 46,
    phaseDeg: 240,
    shapes: (
      <SpiritSvg>
        <path d="M4 36 Q10 22 30 21 Q48 20 54 30 L60 22 L61 34 Q62 42 54 41 Q38 50 20 46 Q8 43 4 36 Z" />
        <path d="M28 45 Q31 53 38 51 Q34 44 32 42 Z" />
      </SpiritSvg>
    ),
  },
  {
    name: "lion",
    size: 36,
    phaseDeg: 300,
    shapes: (
      <SpiritSvg>
        <circle cx="32" cy="32" r="16" opacity="0.45" />
        <circle cx="21" cy="20" r="4" />
        <circle cx="43" cy="20" r="4" />
        <circle cx="32" cy="32" r="11" />
        <ellipse cx="32" cy="38" rx="5" ry="3.5" fill="#0A1C2E" opacity="0.25" />
      </SpiritSvg>
    ),
  },
];

function spiritOrbitKeyframes(phaseDeg: number, fade: number) {
  const x: number[] = [];
  const y: number[] = [];
  const scale: number[] = [];
  const opacity: number[] = [];
  for (let i = 0; i <= SPIRIT_ORBIT_POINTS; i++) {
    const a = ((phaseDeg + (i / SPIRIT_ORBIT_POINTS) * 360) * Math.PI) / 180;
    // sin(a) < 0 is the far leg (top of the ellipse): smaller and dimmer.
    // sin(a) > 0 is the near leg: larger and brighter. With six animals
    // spaced 60° apart, about three are prominent at any moment.
    const depth = (Math.sin(a) + 1) / 2;
    x.push(Math.cos(a) * SPIRIT_ORBIT_RX);
    y.push(Math.sin(a) * SPIRIT_ORBIT_RY);
    scale.push(0.7 + 0.4 * depth);
    opacity.push((0.15 + 0.85 * depth) * fade);
  }
  return { x, y, scale, opacity };
}

function SpiritOrbiter({ animal, trail }: { animal: SpiritAnimalDef; trail: 0 | 1 | 2 }) {
  // Echoes trail the animal by a few degrees of orbit and fade out — the
  // light-wake. trail 0 is the animal itself.
  const phase = animal.phaseDeg - trail * 16;
  const fade = trail === 0 ? 1 : trail === 1 ? 0.3 : 0.14;
  const frames = spiritOrbitKeyframes(phase, fade);
  return (
    <motion.div
      className="absolute text-[#7EBFD9]"
      style={{
        left: "50%",
        top: "50%",
        width: animal.size,
        height: animal.size,
        marginLeft: -animal.size / 2,
        marginTop: -animal.size / 2,
      }}
      animate={{ x: frames.x, y: frames.y, scale: frames.scale, opacity: frames.opacity }}
      transition={{ duration: SPIRIT_ORBIT_DURATION_S, repeat: Infinity, ease: "linear" }}
    >
      {trail === 0 ? (
        <motion.div
          className="h-full w-full"
          animate={{ y: [0, -4, 0] }}
          transition={{ duration: 3.6, repeat: Infinity, ease: "easeInOut" }}
        >
          {animal.shapes}
        </motion.div>
      ) : (
        animal.shapes
      )}
    </motion.div>
  );
}

function LoginSpiritAnimals() {
  const [pageVisible, setPageVisible] = useState(true);
  useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  if (!pageVisible) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      {SPIRIT_ANIMALS.map(animal => (
        <span key={animal.name}>
          <SpiritOrbiter animal={animal} trail={2} />
          <SpiritOrbiter animal={animal} trail={1} />
          <SpiritOrbiter animal={animal} trail={0} />
        </span>
      ))}
    </div>
  );
}

// ── Village backdrop — the Global Village IS the login screen ───────────────
// The village-only artwork (no orb, no animals, no moon — open night sky
// over the village, fire circle, and river) covers the full viewport, edge
// to edge, behind every login flow. A River Navy scrim keeps foreground
// text and controls legible (stronger at the top and bottom, where the
// form and footer sit) while the village stays present, never framed.

function LoginVillageBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 overflow-hidden bg-[#0A1C2E]">
      <img
        src="/brand/login-village-1200.webp"
        srcSet="/brand/login-village-800.webp 800w, /brand/login-village-1200.webp 1200w, /brand/login-village-1600.webp 1600w"
        sizes="100vw"
        alt=""
        className="absolute inset-0 h-full w-full object-cover object-bottom"
        loading="eager"
        decoding="async"
      />
      {/* River Navy scrim — legibility for the form, toggle, and footer */}
      <div className="absolute inset-0 bg-gradient-to-b from-[#0A1C2E]/80 via-[#0A1C2E]/45 to-[#0A1C2E]/88" />
      {/* Soft vignette — deepens the edges so the center column reads first */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 95% 70% at 50% 42%, rgba(10,28,46,0) 55%, rgba(10,28,46,0.42) 100%)",
        }}
      />
    </div>
  );
}

// ── The living center orb — the reflection orb, dead center, alive ──────────
// Replaces the original centered orb in its original position (centered
// above the form). It is NOT a picture: the sphere's surface is the orb
// region of the canonical redesign artwork, cropped by background math —
// the orb sits at center (49.9%, 37.3%) of the square artwork with a
// diameter of ~34.0% of its width, so background-size 305% with
// background-position 49.85% / 30.95% fills the circle with the orb face
// (a slight overscan past the rim, verified against the artwork). The
// texture drifts and breathes very slowly under radial highlight and inset
// shading so it reads as a living 3D sphere; the original orb's two
// satellite dots (8s / 12s counter-rotating) circle it again, and the
// spirit animals orbit it via LoginSpiritAnimals. Under reduced motion or
// on low-end devices the orb is a still sphere: no drift, no pulsing glow,
// static satellites.

function LoginCenterOrb({ reduceMotion, isLowEnd }: { reduceMotion: boolean; isLowEnd: boolean }) {
  const still = reduceMotion || isLowEnd;
  return (
    <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
      <div className="relative">
        {/* Ghost moon — Nia rests at the orb's top-right, as on the original logo */}
        <LoginGhostMoon />
        {/* Breathing glow halo — static (no blur, no pulse) on low-end devices */}
        {isLowEnd ? (
          <div
            aria-hidden="true"
            className="absolute -inset-3 rounded-full"
            style={{
              background:
                "radial-gradient(circle, rgba(20,168,188,0.5) 0%, rgba(20,168,188,0) 70%)",
              opacity: 0.8,
            }}
          />
        ) : (
          <motion.div
            aria-hidden="true"
            animate={reduceMotion ? undefined : { scale: [1, 1.1, 1], opacity: [0.65, 1, 0.65] }}
            transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }}
            className="absolute -inset-3 rounded-full blur-md"
            style={{
              background:
                "radial-gradient(circle, rgba(20,168,188,0.55) 0%, rgba(12,107,106,0.25) 55%, rgba(20,168,188,0) 75%)",
            }}
          />
        )}
        {/* Sphere — artwork orb texture, slowly drifting */}
        <div className="relative h-40 w-40 overflow-hidden rounded-full border border-white/25 shadow-[0_0_44px_rgba(20,168,188,0.35)]">
          <motion.div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              backgroundImage: "url(\"/brand/login-redesign-1200.webp\")",
              backgroundSize: "305%",
              backgroundPosition: "49.85% 30.95%",
              backgroundRepeat: "no-repeat",
            }}
            animate={
              still
                ? undefined
                : {
                    scale: [1.14, 1.19, 1.14],
                    rotate: [0, 2.5, 0, -2.5, 0],
                    x: [0, -6, 0, 6, 0],
                    y: [0, 4, 0, -4, 0],
                  }
            }
            transition={{ duration: 44, repeat: Infinity, ease: "easeInOut" }}
          />
          {/* Sphere shading — top-left highlight, Deep Flow base shadow */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              background:
                "radial-gradient(circle at 32% 26%, rgba(255,255,255,0.38) 0%, rgba(255,255,255,0) 52%)",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_-20px_32px_rgba(8,61,76,0.55),inset_0_12px_26px_rgba(255,255,255,0.16)]"
          />
        </div>
        {/* Orbiting satellite dots — the original orb's pair, 8s and 12s
            counter-rotating; static when the orb is still */}
        <motion.div
          aria-hidden="true"
          animate={still ? undefined : { rotate: 360 }}
          transition={{ duration: 8, repeat: Infinity, ease: "linear" }}
          className="absolute inset-0"
        >
          <div className="absolute -top-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-[#7EBFD9] shadow-[0_0_8px_rgba(126,191,217,0.9)]" />
        </motion.div>
        <motion.div
          aria-hidden="true"
          animate={still ? undefined : { rotate: -360 }}
          transition={{ duration: 12, repeat: Infinity, ease: "linear" }}
          className="absolute -inset-2"
        >
          <div className="absolute bottom-0 left-1/4 h-1.5 w-1.5 rounded-full bg-[#7EBFD9] shadow-[0_0_6px_rgba(126,191,217,0.7)]" />
        </motion.div>
      </div>
    </div>
  );
}

// ── Floating ghost-moon FAB — always outside the main flow, always clickable ──

function LoginGhostMoon() {
  const [open, setOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, scale: 0.4, rotate: -30 }}
      animate={{ opacity: 1, scale: 1, rotate: 0 }}
      transition={reduceMotion ? { duration: 0 } : { delay: 0.35, type: "spring", stiffness: 220, damping: 18 }}
      className="absolute z-30 -top-4 -right-4 pointer-events-auto"
      style={{ overflow: "visible" }}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 rounded-full"
        aria-label="Nia AI — currently resting. Tap to learn more."
      >
        <NiaOrb size={38} dormant />

        <AnimatePresence>
          {open && (
            <motion.div
              key="ghost-tip"
              initial={reduceMotion ? false : { opacity: 0, x: 6, scale: 0.93 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 6, scale: 0.93 }}
              transition={{ duration: reduceMotion ? 0 : 0.16 }}
              className="absolute top-1 right-full mr-2 w-44 bg-background/95 backdrop-blur border border-border rounded-2xl p-3 text-left shadow-2xl pointer-events-none"
              style={{ minWidth: 160 }}
            >
              <p className="text-sm font-bold text-foreground mb-1">Sawubona 💙</p>
              <p className="text-xs text-muted-foreground leading-snug">
                I'm Nia. Sign in and I'll be here for you.
              </p>
              <p className="text-[10px] text-muted-foreground/50 mt-1.5 italic">
                Nia AI · resting
              </p>
            </motion.div>
          )}
        </AnimatePresence>
      </button>
    </motion.div>
  );
}

// ── Main login screen ──────────────────────────────────────────────────────────

export default function LoginScreen() {
  const { t } = useTranslation();
  const [, setLocation] = useLocation();
  const { setCurrentUser, niaEnabled, myLocation } = useAppContext();
  // Village-screen accessibility/perf: the backdrop artwork is a static
  // full-screen image; the living layers over it — the drifting orb
  // texture, its breathing glow and satellites, and the spirit-animal
  // orbit — are only animated for regular-motion, full-power devices
  // (still under prefers-reduced-motion, stilled or suppressed on low-end
  // devices), and the entrance spring plus the ghost moon honor
  // useReducedMotion.
  const reduceMotion = useReducedMotion() ?? false;
  const isLowEnd = useIsLowEndDevice();
  const [mode, setMode] = useState<Mode>("login");
  // Reset ToS acceptance when switching between login and register modes so
  // a user can't accidentally carry over a stale checkbox state.
  const handleModeSwitch = (m: Mode) => {
    setMode(m);
    if (m === "login") setTosAccepted(false);
  };

  // ENH-003: show a clear message when we landed here because a 401
  // bounced the user out of an expired session, instead of leaving them
  // wondering why they were suddenly logged out.
  useEffect(() => {
    if (sessionStorage.getItem("niakofa_session_expired")) {
      sessionStorage.removeItem("niakofa_session_expired");
      toast({
        title: "Session expired",
        description: "Please sign in again to continue.",
        variant: "destructive",
      });
    }
  }, []);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [isHelper, setIsHelper] = useState(false);
  const [accountType, setAccountType] = useState<"individual" | "business" | "sponsor">("individual");
  const [organizationName, setOrganizationName] = useState("");
  const [organizationDescription, setOrganizationDescription] = useState("");
  const [loading, setLoading] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  // Helper profile state
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedLanguages, setSelectedLanguages] = useState<string[]>([]);
  const [selectedQuals, setSelectedQuals] = useState<string[]>([]);
  const [vehicle, setVehicle] = useState("");
  const [bio, setBio] = useState("");
  const [socialLinks, setSocialLinks] = useState("");

  // Terms of service acceptance (required for registration)
  const [tosAccepted, setTosAccepted] = useState(false);
  const [showTosModal, setShowTosModal] = useState<"tos" | "privacy" | null>(null);

  // Password strength computation
  const getPasswordStrength = (pw: string): { level: 0 | 1 | 2 | 3 | 4; label: string; color: string } => {
    if (!pw) return { level: 0, label: "", color: "" };
    const hasUpper = /[A-Z]/.test(pw);
    const hasLower = /[a-z]/.test(pw);
    const hasNum = /[0-9]/.test(pw);
    const hasSpecial = /[^A-Za-z0-9]/.test(pw);
    const variety = [hasUpper, hasLower, hasNum, hasSpecial].filter(Boolean).length;
    if (pw.length < 8) return { level: 1, label: "Too short", color: "bg-red-500" };
    if (pw.length >= 8 && variety <= 1) return { level: 2, label: "Weak", color: "bg-orange-500" };
    if (pw.length >= 8 && variety === 2) return { level: 3, label: "Fair", color: "bg-yellow-400" };
    if (pw.length >= 10 && variety >= 3) return { level: 4, label: "Strong", color: "bg-green-500" };
    return { level: 3, label: "Fair", color: "bg-yellow-400" };
  };

  // Legacy account set-password flow
  const [pendingLegacyUser, setPendingLegacyUser] = useState<{ email: string } | null>(null);
  const [resetCode, setResetCode] = useState("");
  const [codeSentMessage, setCodeSentMessage] = useState("");
  const [forgotPasswordMode, setForgotPasswordMode] = useState(false);
  const [forgotStep, setForgotStep] = useState<"email" | "code">("email");
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotCode, setForgotCode] = useState("");
  const [forgotNewPassword, setForgotNewPassword] = useState("");
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState("");
  const [forgotSaving, setForgotSaving] = useState(false);
  const [forgotPasswordSaved, setForgotPasswordSaved] = useState(false);
  const [showForgotNewPass, setShowForgotNewPass] = useState(false);
  const [showForgotConfirmPass, setShowForgotConfirmPass] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPass, setShowNewPass] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  // Nia cultural greetings rotation
  const CULTURAL_GREETINGS = [
    { text: "Sawubona", sub: "I see you — we see each other", lang: "isiZulu" },
    { text: "Salaam", sub: "Peace be upon you", lang: "Arabic" },
    { text: "Shalom", sub: "Peace and wholeness", lang: "Hebrew" },
    { text: "Namaste", sub: "The divine in me greets the divine in you", lang: "Sanskrit" },
    { text: "Jambo", sub: "Hello — how are you?", lang: "Swahili" },
    { text: "Aloha", sub: "Love, peace, compassion", lang: "Hawaiian" },
  ];

  const [greetingIndex, setGreetingIndex] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setGreetingIndex(i => (i + 1) % CULTURAL_GREETINGS.length);
    }, 4000);
    return () => clearInterval(timer);
  }, [CULTURAL_GREETINGS.length]);

  const currentGreeting = CULTURAL_GREETINGS[greetingIndex];

  const handleSubmit = async () => {
    if (!email.trim()) return;
    if (mode === "register" && !name.trim()) return;
    if (mode === "register" && isHelper && selectedSkills.length === 0) {
      toast({ title: "Please select at least one skill", variant: "destructive" });
      return;
    }
    if (mode === "register" && (accountType === "business" || accountType === "sponsor") && !organizationName.trim()) {
      toast({ title: `Please enter your ${accountType} name`, variant: "destructive" });
      return;
    }
    if (mode === "register" && password.length < 8) {
      toast({ title: "Password must be at least 8 characters", variant: "destructive" });
      return;
    }
    if (mode === "register" && !tosAccepted) {
      toast({ title: "Please accept the Terms of Service to continue", variant: "destructive" });
      return;
    }
    setLoading(true);
    setLoginError(null);

    try {
      if (mode === "register") {
        const res = await fetch("/api/users/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            email: email.trim(),
            password,
            tos_accepted: tosAccepted,   // required by server — must be explicitly true
            is_helper: false,
            account_type: accountType,
            organization_name: organizationName.trim() || undefined,
            organization_description: organizationDescription.trim() || undefined,
            lat: myLocation?.lat,
            lng: myLocation?.lng,
          }),
        });
        const data = await res.json().catch(() => ({})) as ApiAuthResponse;
        if (!res.ok) {
          const msgKey = data.error === "Email already registered" ? "auth.email_taken" : null;
          throw new Error(msgKey ? t(msgKey) : (data.error ?? "Registration failed"));
        }

        if (!data.user) throw new Error("Registration failed");
        const user = data.user;
        if (data.token) setToken(data.token);

        // If they want to be a helper, submit their profile application
        if (isHelper && selectedSkills.length > 0) {
          try {
            const appRes = await fetch(`/api/users/${user.id}/helper-application`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${data.token}`,
              },
              body: JSON.stringify({
                helper_skills: selectedSkills,
                helper_languages: selectedLanguages,
                helper_qualifications: selectedQuals,
                helper_bio: bio.trim() || undefined,
                helper_vehicle: vehicle || undefined,
                helper_social_links: socialLinks.trim() ? [socialLinks.trim()] : undefined,
              }),
            });
            if (appRes.ok) {
              const updatedUser = await appRes.json();
              setCurrentUser(updatedUser);
              localStorage.setItem("niakofa_user", JSON.stringify(updatedUser));
              toast({ title: `Welcome, ${user.name}! 💙`, description: "Your helper application is pending admin review." });
            } else {
              setCurrentUser(user);
              localStorage.setItem("niakofa_user", JSON.stringify(user));
              toast({ title: `Welcome to Niakofa, ${user.name}! 💙` });
            }
          } catch {
            setCurrentUser(user);
            localStorage.setItem("niakofa_user", JSON.stringify(user));
            toast({ title: `Welcome to Niakofa, ${user.name}! 💙` });
          }
        } else {
          setCurrentUser(user);
          localStorage.setItem("niakofa_user", JSON.stringify(user));
          const welcomeDesc =
            accountType === "business"
              ? "Your business account is pending admin review."
              : accountType === "sponsor"
                ? "Your sponsor account is pending admin review."
                : undefined;
          toast({ title: `Welcome to Niakofa, ${user.name}! 💙`, description: welcomeDesc });
        }

        const approval = (user as { approval_status?: string }).approval_status;
        if (approval === "pending" || approval === "denied") { setLocation("/pending-approval"); return; }
        const onboarded = localStorage.getItem("niakofa_onboarded");
        setLocation(onboarded ? (consumeReturnTo() ?? "/") : "/onboarding");
      } else {
        const res = await fetch("/api/users/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email.trim(), password }),
        });
        const data = await res.json().catch(() => ({})) as ApiAuthResponse;

        // Google-only account trying email+password — guide them back to Google button
        if (!res.ok && res.status === 403 && data.error_code === "GOOGLE_ACCOUNT_USE_OAUTH") {
          toast({
            title: "Please use Google Sign-In",
            description: GOOGLE_CLIENT_ID
              ? "This account was created with Google. Use the \"Continue with Google\" button above."
              : "This account requires Google Sign-In, which isn't configured here yet.",
            variant: "destructive",
          });
          return;
        }

        if (!res.ok && res.status === 403 && data.error_code === "LEGACY_PASSWORD_REQUIRED") {
          // The backend intentionally no longer echoes user_id/user_email/user_name
          // back from this anonymous endpoint (security hardening — see users.ts).
          // We don't need it: the user just typed their own email into this form,
          // and /set-initial-password already supports an email-only lookup,
          // with identity verified by the emailed 6-digit code, not by an ID
          // round-tripped through the client.
          const typedEmail = email.trim();
          setPendingLegacyUser({ email: typedEmail });
          // Fire the emailed verification code immediately — no extra tap needed
          fetch("/api/users/forgot-password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: typedEmail }),
          }).then(() => setCodeSentMessage(`We sent a 6-digit code to ${typedEmail}`))
            .catch(() => setCodeSentMessage("Enter the 6-digit code sent to your email"));
          return;
        }

        // Per-account lockout (429) — too many wrong passwords from one account.
        // Proactively open the forgot-password flow so the user can bypass the
        // lockout immediately instead of staring at a confusing error message.
        if (res.status === 429 && data.error_code === "ACCOUNT_LOCKED") {
          const waitSec = (data as { retry_after_sec?: number }).retry_after_sec ?? 30;
          const waitLabel = waitSec < 60 ? `${waitSec} seconds` : `${Math.ceil(waitSec / 60)} minutes`;
          toast({
            title: "Account temporarily locked",
            description: `Too many failed sign-in attempts. Wait ${waitLabel}, or reset your password now.`,
            variant: "destructive",
          });
          // Pre-fill and open the forgot-password flow so they can reset immediately
          setForgotEmail(email.trim());
          setForgotStep("email");
          setForgotPasswordMode(true);
          return;
        }

        if (!res.ok) {
          // Generic credential error: never reveal whether the email exists,
          // the password was wrong, or the account is unapproved/suspended.
          if (res.status === 401) {
            setLoginError("Invalid email or password. Check both and try again, or use Forgot password below.");
            return;
          }
          throw new Error(data.error ?? t("common.error"));
        }

        if (!data.user) throw new Error(t("common.error"));
        const user = data.user;
        if (data.token) setToken(data.token);
        setCurrentUser(user);
        localStorage.setItem("niakofa_user", JSON.stringify(user));
        const approval = (user as { approval_status?: string }).approval_status;
        if (approval === "pending" || approval === "denied") { setLocation("/pending-approval"); return; }
        toast({ title: `Welcome back, ${user.name}!` });
        setLocation(consumeReturnTo() ?? "/");
      }
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : t("common.error"), variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  const handleSetPassword = async () => {
    if (!pendingLegacyUser) return;
    if (newPassword.length < 8) {
      toast({ title: "Password must be at least 8 characters", variant: "destructive" });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }
    if (resetCode.trim().length !== 6) {
      toast({ title: "Enter the 6-digit code sent to your email", variant: "destructive" });
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch("/api/users/set-initial-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: pendingLegacyUser.email,
          code: resetCode.trim(),
          new_password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({})) as ApiAuthResponse;
      if (!res.ok || !data.user) throw new Error(data.error ?? "Failed to save password");
      if (data.token) setToken(data.token);
      setCurrentUser(data.user);
      localStorage.setItem("niakofa_user", JSON.stringify(data.user));
      setPasswordSaved(true);
      setTimeout(() => {
        toast({ title: "Password set — welcome, " + data.user!.name + "!" });
        const approval = (data.user as { approval_status?: string }).approval_status;
        setLocation(approval === "pending" || approval === "denied" ? "/pending-approval" : (consumeReturnTo() ?? "/"));
      }, 1400);
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : t("common.error"), variant: "destructive" });
    } finally {
      setSavingPassword(false);
    }
  };

  // ── Google Sign-In handler ────────────────────────────────────────────────────
  // Called by GoogleLogin's onSuccess with the ID token string.
  // Sends the token to /api/auth/google which verifies it server-side,
  // then finds / creates / links the Niakofa account and returns a JWT.
  const handleGoogleSuccess = async (credential: string) => {
    setGoogleLoading(true);
    try {
      const res = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_token: credential,
          lat: myLocation?.lat,
          lng: myLocation?.lng,
        }),
      });
      const data = await res.json().catch(() => ({})) as {
        user?: AppUser;
        token?: string;
        created?: boolean;
        linked?: boolean;
        error?: string;
        error_code?: string;
      };

      if (!res.ok) {
        if (data.error_code === "GOOGLE_NOT_CONFIGURED") {
          toast({ title: "Google Sign-In is not set up yet", description: "Please use email + password for now.", variant: "destructive" });
        } else if (data.error_code === "ACCOUNT_SUSPENDED") {
          toast({ title: "Account suspended", description: "Please contact support@niakofa.com.", variant: "destructive" });
        } else {
          toast({ title: data.error ?? "Google sign-in failed. Please try again.", variant: "destructive" });
        }
        return;
      }

      if (!data.user || !data.token) throw new Error("Sign-in failed — please try again.");

      setToken(data.token);
      setCurrentUser(data.user);
      localStorage.setItem("niakofa_user", JSON.stringify(data.user));

      if (data.linked) {
        toast({
          title: "Google account linked! 🔗",
          description: "You can now sign in with Google or your existing email + password.",
        });
      } else if (data.created) {
        toast({ title: `Welcome to Niakofa, ${data.user.name}! 💙`, description: "Account created with Google." });
      } else {
        toast({ title: `Welcome back, ${data.user.name}!` });
      }

      // If joining as helper with skills filled in, submit the helper application now
      if (data.created && mode === "register" && isHelper && selectedSkills.length > 0) {
        try {
          const appRes = await fetch(`/api/users/${data.user.id}/helper-application`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${data.token}`,
            },
            body: JSON.stringify({
              helper_skills: selectedSkills,
              helper_languages: selectedLanguages,
              helper_qualifications: selectedQuals,
              helper_bio: bio.trim() || undefined,
              helper_vehicle: vehicle || undefined,
              helper_social_links: socialLinks.trim() ? [socialLinks.trim()] : undefined,
            }),
          });
          if (appRes.ok) {
            toast({ title: "Helper application submitted!", description: "Pending admin review." });
          } else {
            toast({ title: "Account created, but your helper application didn't go through", description: "Please apply again from your profile.", variant: "destructive" });
          }
        } catch {
          /* non-blocking — account is already created */
          toast({ title: "Account created, but your helper application didn't go through", description: "Please apply again from your profile.", variant: "destructive" });
        }
      }

      const approval = (data.user as { approval_status?: string }).approval_status;
      if (approval === "pending" || approval === "denied") { setLocation("/pending-approval"); return; }
      const onboarded = localStorage.getItem("niakofa_onboarded");
      setLocation(data.created && !onboarded ? "/onboarding" : (consumeReturnTo() ?? "/"));
    } catch (err) {
      toast({
        title: err instanceof Error ? err.message : "Google sign-in failed",
        variant: "destructive",
      });
    } finally {
      setGoogleLoading(false);
    }
  };

  const [devResetCode, setDevResetCode] = useState<string | null>(null);

  const handleRequestForgotCode = async () => {
    if (!forgotEmail.trim()) return;
    setForgotSaving(true);
    try {
      const res = await fetch("/api/users/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: forgotEmail.trim() }),
      });
      const data = await res.json().catch(() => ({})) as { ok?: boolean; dev_code?: string; dev_notice?: string };
      setForgotStep("code");
      // DEV MODE: if SMTP is not configured the server returns the code directly
      // so password reset can be tested without an email provider.
      if (data.dev_code) {
        setDevResetCode(data.dev_code);
        setForgotCode(data.dev_code); // auto-fill the code field
        toast({
          title: "Dev mode — code auto-filled",
          description: `Reset code: ${data.dev_code} (configure SMTP_HOST/SMTP_USER/SMTP_PASS in Railway for email delivery)`,
        });
      } else {
        setDevResetCode(null);
        toast({ title: "Code sent!", description: "Check your email for the 6-digit code." });
      }
    } catch {
      toast({ title: t("common.error"), variant: "destructive" });
    } finally {
      setForgotSaving(false);
    }
  };

  const handleResetPassword = async () => {
    if (forgotCode.trim().length !== 6) {
      toast({ title: "Enter the 6-digit code sent to your email", variant: "destructive" });
      return;
    }
    if (forgotNewPassword.length < 8) {
      toast({ title: "Password must be at least 8 characters", variant: "destructive" });
      return;
    }
    if (forgotNewPassword !== forgotConfirmPassword) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }
    setForgotSaving(true);
    try {
      const res = await fetch("/api/users/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: forgotEmail.trim(),
          code: forgotCode.trim(),
          new_password: forgotNewPassword,
        }),
      });
      const data = await res.json().catch(() => ({})) as ApiAuthResponse;
      if (!res.ok || !data.user) throw new Error(data.error ?? "Failed to reset password");
      if (data.token) setToken(data.token);
      setCurrentUser(data.user);
      localStorage.setItem("niakofa_user", JSON.stringify(data.user));
      setForgotPasswordSaved(true);
      const resetUserName = data.user.name;
      setTimeout(() => {
        toast({ title: `Welcome back, ${resetUserName}!` });
        const approval = (data.user as { approval_status?: string }).approval_status;
        setLocation(approval === "pending" || approval === "denied" ? "/pending-approval" : (consumeReturnTo() ?? "/"));
      }, 1400);
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : t("common.error"), variant: "destructive" });
    } finally {
      setForgotSaving(false);
    }
  };

  // ── Forgot Password screen ───────────────────────────────────────────────────
  if (forgotPasswordMode) {
    return (
      <div className="dark relative min-h-[100dvh] bg-[#0A1C2E] flex flex-col">
        <LoginVillageBackdrop />
        <div className="relative flex-1 flex flex-col items-center justify-center px-6 py-12">
          <motion.div
            initial={{ scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 200, damping: 20 }}
            className="w-full max-w-sm"
          >
            <div className="flex flex-col items-center mb-8">
              <div className="w-16 h-16 rounded-full bg-primary/10 border-2 border-primary/30 flex items-center justify-center mb-4 shadow-[0_0_40px_rgba(0,212,255,0.15)]">
                <KeyRound className="w-8 h-8 text-primary" />
              </div>
              <h2 className="text-2xl font-black tracking-tight text-foreground">Reset Password</h2>
              <p className="text-sm text-muted-foreground mt-2 text-center leading-relaxed">
                {forgotStep === "email"
                  ? "Enter your email and we'll send you a code."
                  : `Enter the code sent to ${forgotEmail}`}
              </p>
            </div>
            <AnimatePresence mode="wait">
              {forgotPasswordSaved ? (
                <motion.div key="saved" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="flex flex-col items-center gap-3 py-8 text-center">
                  <CheckCircle2 className="w-14 h-14 text-green-400" />
                  <div className="font-black text-lg text-foreground">Password reset!</div>
                  <div className="text-sm text-muted-foreground">Taking you to the app…</div>
                </motion.div>
              ) : forgotStep === "email" ? (
                <motion.div key="email-step" className="space-y-3">
                  <div className="relative">
                    <input
                      type="email"
                      placeholder="Email address"
                      value={forgotEmail}
                      onChange={e => setForgotEmail(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && handleRequestForgotCode()}
                      className="w-full bg-card border border-border rounded-2xl px-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      style={{ fontSize: "16px" }}
                      autoComplete="email"
                    />
                  </div>
                  <Button className="w-full h-13 font-black text-base mt-2" onClick={handleRequestForgotCode} disabled={forgotSaving || !forgotEmail.trim()}>
                    {forgotSaving ? <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Sending…</span> : "Send Code"}
                  </Button>
                  <button onClick={() => { setForgotPasswordMode(false); setDevResetCode(null); setForgotCode(""); setForgotStep("email"); }} className="w-full text-center text-xs text-muted-foreground active:text-foreground transition-colors py-2">
                    Back to sign in
                  </button>
                </motion.div>
              ) : (
                <motion.div key="code-step" className="space-y-3">
                  {devResetCode && (
                    <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 text-xs text-amber-400 leading-relaxed">
                      <span className="font-black">Dev mode</span> — SMTP not configured. Your code is:{" "}
                      <span className="font-mono font-black tracking-widest text-amber-300">{devResetCode}</span>
                      <br />
                      <span className="text-amber-500/70">Set SMTP_HOST / SMTP_USER / SMTP_PASS in Railway for email delivery.</span>
                    </div>
                  )}
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="6-digit code"
                    value={forgotCode}
                    onChange={e => setForgotCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="w-full bg-card border border-border rounded-2xl px-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground tracking-widest"
                    style={{ fontSize: "16px" }}
                    autoComplete="one-time-code"
                  />
                  <div className="relative">
                    <input
                      type={showForgotNewPass ? "text" : "password"}
                      placeholder="New password (min 8 characters)"
                      value={forgotNewPassword}
                      onChange={e => setForgotNewPassword(e.target.value)}
                      className="w-full bg-card border border-border rounded-2xl px-4 py-3.5 pr-11 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      style={{ fontSize: "16px" }}
                      autoComplete="new-password"
                    />
                    <button type="button" aria-label={showForgotNewPass ? "Hide new password" : "Show new password"} aria-pressed={showForgotNewPass} onClick={() => setShowForgotNewPass(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors" tabIndex={-1}>
                      {showForgotNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showForgotConfirmPass ? "text" : "password"}
                      placeholder="Confirm password"
                      value={forgotConfirmPassword}
                      onChange={e => setForgotConfirmPassword(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && handleResetPassword()}
                      className="w-full bg-card border border-border rounded-2xl px-4 py-3.5 pr-11 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      style={{ fontSize: "16px" }}
                      autoComplete="new-password"
                    />
                    <button type="button" aria-label={showForgotConfirmPass ? "Hide confirm password" : "Show confirm password"} aria-pressed={showForgotConfirmPass} onClick={() => setShowForgotConfirmPass(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors" tabIndex={-1}>
                      {showForgotConfirmPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <Button className="w-full h-13 font-black text-base mt-2" onClick={handleResetPassword} disabled={forgotSaving || forgotCode.length !== 6 || forgotNewPassword.length < 8 || forgotNewPassword !== forgotConfirmPassword}>
                    {forgotSaving ? <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Saving…</span> : "Reset Password"}
                  </Button>
                  {/* BUG-020: "Resend code" must actually call the forgot-password API —
                      previously it only reset UI state without sending a new code.
                      Now it re-runs handleRequestForgotCode which POSTs to the endpoint
                      (which also deletes any prior unused code) and moves back to code step. */}
                  <button
                    onClick={handleRequestForgotCode}
                    disabled={forgotSaving || !forgotEmail.trim()}
                    className="w-full text-center text-xs text-primary active:text-primary/70 transition-colors py-1 disabled:opacity-50"
                  >
                    Resend code
                  </button>
                  <button onClick={() => { setForgotPasswordMode(false); setDevResetCode(null); setForgotCode(""); setForgotStep("email"); }} className="w-full text-center text-xs text-muted-foreground active:text-foreground transition-colors py-2">
                    Back to sign in
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>
      </div>
    );
  }

  // ── Legacy account "Set Password" screen ────────────────────────────────────
  if (pendingLegacyUser) {
    return (
      <div className="dark relative min-h-[100dvh] bg-[#0A1C2E] flex flex-col">
        <LoginVillageBackdrop />
        <div className="relative flex-1 flex flex-col items-center justify-center px-6 py-12">
          <motion.div
            initial={{ scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 200, damping: 20 }}
            className="w-full max-w-sm"
          >
            <div className="flex flex-col items-center mb-8">
              <div className="w-16 h-16 rounded-full bg-primary/10 border-2 border-primary/30 flex items-center justify-center mb-4 shadow-[0_0_40px_rgba(0,212,255,0.15)]">
                <KeyRound className="w-8 h-8 text-primary" />
              </div>
              <h2 className="text-2xl font-black tracking-tight text-foreground">{t("auth.set_password")}</h2>
              <p className="text-sm text-muted-foreground mt-2 text-center leading-relaxed">{t("auth.password_setup_prompt")}</p>
            </div>
            <AnimatePresence mode="wait">
              {passwordSaved ? (
                <motion.div key="saved" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="flex flex-col items-center gap-3 py-8 text-center">
                  <CheckCircle2 className="w-14 h-14 text-green-400" />
                  <div className="font-black text-lg text-foreground">Password saved!</div>
                  <div className="text-sm text-muted-foreground">Taking you to the app…</div>
                </motion.div>
              ) : (
                <motion.div key="form" className="space-y-3">
                  {codeSentMessage && (
                    <p className="text-xs text-muted-foreground text-center px-1 mb-1">{codeSentMessage}</p>
                  )}
                  <div className="relative">
                    <KeyRound className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      placeholder="6-digit code from your email"
                      value={resetCode}
                      onChange={e => setResetCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      className="w-full bg-card border border-border rounded-2xl pl-11 pr-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground tracking-widest"
                      style={{ fontSize: "16px" }}
                      autoComplete="one-time-code"
                    />
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input
                      type={showNewPass ? "text" : "password"}
                      placeholder="New password (min 8 characters)"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                      className="w-full bg-card border border-border rounded-2xl pl-11 pr-12 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      style={{ fontSize: "16px" }}
                      autoComplete="new-password"
                    />
                    <button type="button" aria-label={showNewPass ? "Hide new password" : "Show new password"} aria-pressed={showNewPass} onClick={() => setShowNewPass(p => !p)} className="absolute right-1 top-1/2 -translate-y-1/2 min-w-11 min-h-11 flex items-center justify-center text-muted-foreground active:text-foreground transition-colors">
                      {showNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <input
                      type="password"
                      placeholder="Confirm password"
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                      onKeyDown={e => e.key === "Enter" && handleSetPassword()}
                      className="w-full bg-card border border-border rounded-2xl pl-11 pr-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      style={{ fontSize: "16px" }}
                      autoComplete="new-password"
                    />
                  </div>
                  {newPassword.length > 0 && confirmPassword.length > 0 && newPassword !== confirmPassword && (
                    <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="text-xs text-destructive px-1">
                      Passwords do not match
                    </motion.p>
                  )}
                  <Button className="w-full h-13 font-black text-base mt-2" onClick={handleSetPassword} disabled={savingPassword || resetCode.length !== 6 || newPassword.length < 8 || newPassword !== confirmPassword}>
                    {savingPassword ? <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Saving…</span> : t("auth.set_password")}
                  </Button>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>
        <div className="relative px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-center">
          <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
            <Shield className="w-3 h-3" />
            No tracking, no ads, community-owned
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="dark relative min-h-[100dvh] bg-[#0A1C2E] flex flex-col">
      {/* The Global Village is the screen itself — full-viewport backdrop */}
      <LoginVillageBackdrop />
      <div className="relative flex-1 flex flex-col items-center justify-center px-6 pt-12 pb-8">
        {/* ── Orb stage — the living reflection orb, dead center ─────────── */}
        <motion.div
          initial={reduceMotion ? false : { scale: 0.8, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 200, damping: 20 }}
          className="flex flex-col items-center mb-6 w-full max-w-sm"
        >
          {/* The orb sits where the original centered orb sat, with the
              spirit animals orbiting the orb itself and the ghost moon
              perched at its top-right (inside LoginCenterOrb). The stage is
              a fixed 330px square so the px orbit geometry stays exact; it
              scales down on narrow phones. */}
          <div className="relative h-[330px] w-[330px] scale-[0.84] min-[400px]:scale-100">
            {/* Living spirit-animal orbit around the center orb — suppressed
                under reduced motion and on low-end devices */}
            {!reduceMotion && !isLowEnd && <LoginSpiritAnimals />}
            <LoginCenterOrb reduceMotion={reduceMotion} isLowEnd={isLowEnd} />
          </div>

          {/* Animated greeting + tagline, under the orb, over the village */}
          <div className="mt-3 text-center">
            <AnimatePresence mode="wait">
              <motion.div
                key={greetingIndex}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.5 }}
                className="text-center"
              >
                <h1 className="text-2xl font-black tracking-tight text-[#F8F3E9]">
                  {currentGreeting.text}
                  <span className="text-primary"> — I see you</span>
                </h1>
                <p className="text-xs text-white/75 mt-1">
                  {currentGreeting.sub} · <span className="text-primary">{currentGreeting.lang}</span>
                </p>
              </motion.div>
            </AnimatePresence>

            <p className="text-sm text-white/85 mt-2 text-center">
              Help Today. Pay It Forward Tomorrow.
            </p>
          </div>
        </motion.div>

        {/* Mode toggle */}
        <div className="flex bg-muted rounded-2xl p-1 mb-5 w-full max-w-sm">
          {(["login", "register"] as Mode[]).map(m => (
            <button
              key={m}
              onClick={() => handleModeSwitch(m)}
              className={`flex-1 py-2.5 rounded-xl text-sm font-black uppercase tracking-wider transition-all ${
                mode === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              {m === "login" ? "Sign In" : "Join"}
            </button>
          ))}
        </div>

        <form className="w-full max-w-sm space-y-3" onSubmit={e => { e.preventDefault(); handleSubmit(); }}>

          {/* ── Google Sign-In ──────────────────────────────────────────────────
               Only rendered when VITE_GOOGLE_CLIENT_ID is configured.
               GoogleOAuthProvider is scoped here so it doesn't affect unrelated
               parts of the app. The official Google button is rendered inside
               an iframe managed by Google's Identity Services script — this is
               required by Google's security model and guarantees the button's
               click handler is never tampered with by the hosting page.
          ──────────────────────────────────────────────────────────────────── */}
          {GOOGLE_CLIENT_ID && (
            <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
              <div className="w-full flex flex-col gap-3">
                <div className="w-full flex justify-center">
                  {googleLoading ? (
                    <div className="w-full h-11 bg-card border border-border rounded-2xl flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                      <span className="text-sm text-muted-foreground">Signing in with Google…</span>
                    </div>
                  ) : (
                    <GoogleLogin
                      onSuccess={(r) => {
                        if (r.credential) handleGoogleSuccess(r.credential);
                        else toast({ title: "Google sign-in failed — no credential returned.", variant: "destructive" });
                      }}
                      onError={() =>
                        toast({ title: "Google sign-in was cancelled or failed. Please try again.", variant: "destructive" })
                      }
                      theme="outline"
                      size="large"
                      width="352"
                      text={mode === "login" ? "signin_with" : "signup_with"}
                      shape="rectangular"
                      logo_alignment="left"
                      useOneTap={false}
                    />
                  )}
                </div>
                {/* Divider */}
                <div className="flex items-center gap-3">
                  <div className="h-px flex-1 bg-border/60" />
                  <span className="text-[11px] text-muted-foreground font-medium uppercase tracking-wider">or continue with email</span>
                  <div className="h-px flex-1 bg-border/60" />
                </div>
              </div>
            </GoogleOAuthProvider>
          )}

          <AnimatePresence mode="wait">
            {mode === "register" && (
              <motion.div key="name" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder="Your name"
                    value={name}
                    onChange={e => setName(e.target.value)}
                    className="w-full bg-card border border-border rounded-2xl pl-11 pr-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                    autoComplete="name"
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait">
            {mode === "register" && (
              <motion.div key="account-type" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-2">
                    {(["individual", "business", "sponsor"] as const).map(t => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setAccountType(t)}
                        className={`py-2.5 rounded-xl border-2 text-xs font-black capitalize transition-all ${
                          accountType === t ? "border-primary bg-primary/10 text-primary" : "border-border bg-card text-muted-foreground"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>

                  {(accountType === "business" || accountType === "sponsor") && (
                    <div className="space-y-3">
                      <input
                        type="text"
                        placeholder={accountType === "business" ? "Business name" : "Organization name"}
                        value={organizationName}
                        onChange={e => setOrganizationName(e.target.value)}
                        className="w-full bg-card border border-border rounded-2xl px-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
                      />
                      <textarea
                        placeholder={`Tell us about your ${accountType} and how you'd like to support Niakofa`}
                        value={organizationDescription}
                        onChange={e => setOrganizationDescription(e.target.value)}
                        rows={3}
                        className="w-full bg-card border border-border rounded-2xl px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground resize-none"
                      />
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="relative">
            <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="email"
              placeholder="Email address"
              value={email}
              onChange={e => setEmail(e.target.value)}
              className="w-full bg-card border border-border rounded-2xl pl-11 pr-4 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
              autoComplete="email"
            />
          </div>

          <div className="relative">
            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type={showPass ? "text" : "password"}
              placeholder={mode === "register" ? "Password (min 8 characters)" : "Password"}
              value={password}
              onChange={e => setPassword(e.target.value)}
              onKeyDown={e => e.key === "Enter" && !isHelper && handleSubmit()}
              className="w-full bg-card border border-border rounded-2xl pl-11 pr-12 py-3.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all placeholder:text-muted-foreground"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
            <button type="button" aria-label={showPass ? "Hide password" : "Show password"} aria-pressed={showPass} onClick={() => setShowPass(p => !p)} className="absolute right-1 top-1/2 -translate-y-1/2 min-w-11 min-h-11 flex items-center justify-center text-muted-foreground active:text-foreground transition-colors">
              {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {/* Password strength meter — only shown during registration */}
          <AnimatePresence>
            {mode === "register" && password.length > 0 && (() => {
              const strength = getPasswordStrength(password);
              return (
                <motion.div
                  key="strength"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.15 }}
                  className="overflow-hidden -mt-1"
                >
                  <div className="flex gap-1 mb-1">
                    {[1, 2, 3, 4].map(n => (
                      <div
                        key={n}
                        className={`h-1 flex-1 rounded-full transition-all duration-300 ${
                          n <= strength.level ? strength.color : "bg-muted"
                        }`}
                      />
                    ))}
                  </div>
                  {strength.label && (
                    <p className={`text-[11px] px-1 font-medium ${
                      strength.level <= 2 ? "text-red-400" :
                      strength.level === 3 ? "text-yellow-400" : "text-green-400"
                    }`}>
                      {strength.label} password
                      {strength.level <= 2 && " — try adding numbers or symbols"}
                    </p>
                  )}
                </motion.div>
              );
            })()}
          </AnimatePresence>

          {mode === "login" && loginError && (
            <p role="alert" className="text-sm text-destructive bg-destructive/10 border border-destructive/30 rounded-2xl px-4 py-3">{loginError}</p>
          )}
          {mode === "login" && (
            <button
              type="button"
              onClick={() => setForgotPasswordMode(true)}
              className="text-xs text-muted-foreground active:text-foreground transition-colors text-right w-full px-1 min-h-11"
            >
              Forgot password?
            </button>
          )}

          {/* Helper toggle + expanded form */}
          <AnimatePresence mode="wait">
            {mode === "register" && (
              <motion.div key="helper-section" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
                <div className="space-y-3">
                  {/* Toggle */}
                  <button
                    type="button"
                    onClick={() => setIsHelper(p => !p)}
                    className={`w-full flex items-center gap-3 p-4 rounded-2xl border-2 transition-all text-left ${
                      isHelper ? "border-primary bg-primary/10" : "border-border bg-card"
                    }`}
                  >
                    <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${isHelper ? "bg-primary/20" : "bg-muted"}`}>
                      <MapPin className={`w-5 h-5 ${isHelper ? "text-primary" : "text-muted-foreground"}`} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className={`font-black text-sm ${isHelper ? "text-primary" : "text-foreground"}`}>
                        I want to be a helper
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        {isHelper ? "Fill in your skills below to apply" : "Receive nearby requests, earn goodwill, and get paid for completed help"}
                      </div>
                    </div>
                    <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 ${isHelper ? "bg-primary border-primary" : "border-border"}`}>
                      {isHelper && <div className="w-2 h-2 rounded-full bg-primary-foreground" />}
                    </div>
                  </button>

                  {/* Expanded helper profile form */}
                  {isHelper && (
                    <HelperProfileForm
                      selectedSkills={selectedSkills}
                      setSelectedSkills={setSelectedSkills}
                      selectedLanguages={selectedLanguages}
                      setSelectedLanguages={setSelectedLanguages}
                      selectedQuals={selectedQuals}
                      setSelectedQuals={setSelectedQuals}
                      vehicle={vehicle}
                      setVehicle={setVehicle}
                      bio={bio}
                      setBio={setBio}
                      socialLinks={socialLinks}
                      setSocialLinks={setSocialLinks}
                    />
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Validation hint */}
          {mode === "register" && isHelper && selectedSkills.length === 0 && (
            <div className="flex items-center gap-2 text-[11px] text-yellow-400">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>Select at least one skill to apply as a helper</span>
            </div>
          )}

          {/* Terms of Service — required for all new accounts */}
          <AnimatePresence>
            {mode === "register" && (
              <motion.div
                key="tos"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setTosAccepted(p => !p)}
                  className={`w-full flex items-start gap-3 p-3.5 rounded-2xl border-2 transition-all text-left ${
                    tosAccepted ? "border-primary/50 bg-primary/5" : "border-border bg-card"
                  }`}
                >
                  <div className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 mt-0.5 transition-all ${
                    tosAccepted ? "bg-primary border-primary" : "border-border bg-background"
                  }`}>
                    {tosAccepted && (
                      <svg className="w-3 h-3 text-primary-foreground" viewBox="0 0 12 12" fill="none">
                        <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    I agree to Niakofa's{" "}
                    <span
                      role="link"
                      tabIndex={0}
                      onClick={e => { e.stopPropagation(); setShowTosModal("tos"); }}
                      onKeyDown={e => e.key === "Enter" && (e.stopPropagation(), setShowTosModal("tos"))}
                      className="text-primary font-semibold underline-offset-2 underline cursor-pointer"
                    >Terms of Service</span>{" "}and{" "}
                    <span
                      role="link"
                      tabIndex={0}
                      onClick={e => { e.stopPropagation(); setShowTosModal("privacy"); }}
                      onKeyDown={e => e.key === "Enter" && (e.stopPropagation(), setShowTosModal("privacy"))}
                      className="text-primary font-semibold underline-offset-2 underline cursor-pointer"
                    >Privacy Policy</span>.
                    {" "}I understand this is a community mutual-aid platform, not a professional service marketplace.
                  </p>
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          <Button
            type="submit"
            className="w-full h-13 font-black text-base mt-2"
            disabled={
              loading ||
              !email.trim() ||
              (mode === "register" && !name.trim()) ||
              (mode === "register" && password.length < 8) ||
              (mode === "register" && !tosAccepted) ||
              (mode === "register" && isHelper && selectedSkills.length === 0)
            }
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                {mode === "login" ? "Signing in…" : "Creating account…"}
              </span>
            ) : (
              mode === "login"
                ? "Sign In"
                : isHelper
                  ? "Apply as Helper"
                  : accountType === "business"
                    ? "Register Business"
                    : accountType === "sponsor"
                      ? "Register as Sponsor"
                      : "Create Account"
            )}
          </Button>
        </form>

        {/* Nia presence indicator — copy reflects the real admin kill-switch state
            so we never promise chat availability while Nia is disabled. */}
        <div className="flex items-center gap-2 mt-4 text-muted-foreground">
          <MessageCircle className={`w-3.5 h-3.5 ${niaEnabled ? "text-primary animate-pulse" : "text-muted-foreground"}`} />
          <span className="text-xs">
            {niaEnabled ? "Nia is here to help · Ask her anything" : "Nia AI assistant — currently resting"}
          </span>
        </div>

        <div className="flex items-center gap-2 mt-2 text-muted-foreground">
          <Shield className="w-3.5 h-3.5" />
          <span className="text-xs">No tracking, no ads, community-owned</span>
        </div>
      </div>

      <div className="relative px-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] text-center">
        <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
          <MapPin className="w-3 h-3" />
          Global mutual aid · Building community one act of kindness at a time
        </p>
        <PublicFooterNav />
        {/* Kids deferred for launch (feature-flags.ts): link hidden, route preserved. */}
        {isLaunchFeatureEnabled("kids") && (
        <a
          href="/kids/"
          data-testid="link-niakofa-kids-login"
          className="mt-3 inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-border px-4 text-xs font-bold text-muted-foreground transition hover:border-primary/50 hover:text-primary"
        >
          <Baby className="h-4 w-4" aria-hidden="true" />
          Explore Niakofa Kids
        </a>
        )}
      </div>

      {/* ── ToS / Privacy modal ─────────────────────────────────────────── */}
      <AnimatePresence>
        {showTosModal && (
          <>
            <motion.div
              initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/70 z-50 backdrop-blur-sm"
              onClick={() => setShowTosModal(null)}
            />
            <motion.div
              initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 26, stiffness: 220 }}
              className="fixed bottom-0 left-0 right-0 z-50 bg-card border-t border-border rounded-t-3xl flex flex-col"
              style={{ maxHeight: "82dvh", paddingBottom: "env(safe-area-inset-bottom)" }}
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b border-border shrink-0">
                <h2 className="text-base font-black">
                  {showTosModal === "tos" ? "Terms of Service" : "Privacy Policy"}
                </h2>
                <button
                  onClick={() => setShowTosModal(null)}
                  aria-label="Close"
                  className="w-11 h-11 shrink-0 rounded-full bg-muted flex items-center justify-center text-muted-foreground text-lg"
                >×</button>
              </div>
              <div className="overflow-y-auto px-6 py-4 space-y-4 text-sm text-muted-foreground leading-relaxed">
                {showTosModal === "tos" ? <TermsContent /> : <PrivacyContent />}
              </div>
              <div className="px-6 py-4 border-t border-border shrink-0">
                <button
                  onClick={() => { setTosAccepted(true); setShowTosModal(null); }}
                  className="w-full h-12 bg-primary text-primary-foreground rounded-2xl font-black text-sm active:opacity-80"
                >
                  I Agree — Accept &amp; Close
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
