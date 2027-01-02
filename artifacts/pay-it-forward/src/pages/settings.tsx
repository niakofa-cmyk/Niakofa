import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import { useState, useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { authHeaders, setToken } from "@/lib/auth";
import { safeStorage } from "@/lib/safeStorage";
import { Input } from "@/components/ui/input";
import {
  ChevronLeft,
  ChevronRight,
  Bell,
  Lock,
  KeyRound,
  Sliders,
  CreditCard,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Globe,
  Mic,
  PawPrint,
  HeartHandshake,
  MapPin,
  Sun,
} from "lucide-react";
import { ColorModeSwitch } from "@/components/appearance/ColorModeSwitch";
import { Button } from "@/components/ui/button";
import { useAppContext } from "@/lib/AppContext";
import { toast } from "@/hooks/use-toast";
import { Switch } from "@/components/ui/switch";
import { Loader2 } from "lucide-react";
import i18n from "../i18n";
import { SpiritAnimalAvatar } from "@/components/SpiritAnimal/SpiritAnimalAvatar";
import {
  SPIRIT_ANIMAL_IDS,
  SPIRIT_ANIMAL_LABELS,
  SPIRIT_ANIMAL_FEEL,
  SPIRIT_ANIMAL_BLURBS,
  type SpiritAnimalId,
} from "@/components/SpiritAnimal/types";
import { getSpiritEnvironment } from "@/components/SpiritAnimal/environments";
import { LocationPuck } from "@/components/LocationPuck";
import { k, useBasics } from "@/lib/basics";
import {
  isLocationMarkerStyle,
  type LocationMarkerStyle,
} from "@/lib/location-marker";

// ── API helpers (kept in sync with profile.tsx) ───────────────────────────────

async function fetchSettings(userId: number) {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const res = await fetch(`${base}/api/users/${userId}/settings`, { headers: authHeaders() });
  if (!res.ok) return null;
  return res.json();
}

async function saveSettings(
  userId: number,
  updates: Record<string, boolean | number | string>
) {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const res = await fetch(`${base}/api/users/${userId}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(updates),
  });
  if (!res.ok) {
    let payload: { error?: string; settings?: Record<string, unknown> } = {};
    try {
      payload = await res.json();
    } catch {
      // Keep the generic save error below for non-JSON failures.
    }
    const error = new Error(payload.error ?? "Failed to save settings") as Error & {
      settings?: Record<string, unknown>;
    };
    error.settings = payload.settings;
    throw error;
  }
  return res.json();
}

// ── Notification Preferences ──────────────────────────────────────────────────

function NotificationPreferences({ userId }: { userId: number }) {
  const tx = useBasics();
  const [prefs, setPrefs] = useState({
    notif_nearby_requests: true,
    notif_wallet_updates: true,
    notif_pledge_reminders: true,
    notif_community_activity: false,
    notif_exchange_activity: false,
    notif_exchange_digest: false,
    notif_exchange_needs: true,
    notif_exchange_offers: true,
    notif_exchange_goods: true,
    notif_exchange_services: true,
    notif_exchange_urgent_aid: true,
    notif_optional_paused: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    fetchSettings(userId)
      .then((data) => {
        if (!data) setLoadFailed(true);
        if (data)
          setPrefs({
            notif_nearby_requests: data.notif_nearby_requests ?? true,
            notif_wallet_updates: data.notif_wallet_updates ?? true,
            notif_pledge_reminders: data.notif_pledge_reminders ?? true,
            notif_community_activity: data.notif_community_activity ?? false,
            notif_exchange_activity: data.notif_exchange_activity ?? false,
            notif_exchange_digest: data.notif_exchange_digest ?? false,
            notif_exchange_needs: data.notif_exchange_needs ?? true,
            notif_exchange_offers: data.notif_exchange_offers ?? true,
            notif_exchange_goods: data.notif_exchange_goods ?? true,
            notif_exchange_services: data.notif_exchange_services ?? true,
            notif_exchange_urgent_aid: data.notif_exchange_urgent_aid ?? true,
            notif_optional_paused: data.notif_optional_paused ?? false,
          });
          setUpdatedAt(typeof data.updated_at === "string" ? data.updated_at : null);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggle = (key: keyof typeof prefs) =>
    setPrefs((p) => ({ ...p, [key]: !p[key] }));

  const labels: Record<keyof typeof prefs, string> = {
    notif_nearby_requests: tx("Nearby help requests"),
    notif_wallet_updates: tx("Wallet & pledge updates"),
    notif_pledge_reminders: tx("Pay-it-forward reminders"),
    notif_community_activity: tx("Community activity feed"),
    notif_exchange_activity: tx("Exchange activity near me"),
    notif_exchange_digest: tx("Weekly Exchange digest"),
    notif_exchange_needs: tx("Exchange needs"),
    notif_exchange_offers: tx("Exchange offers"),
    notif_exchange_goods: tx("Exchange goods"),
    notif_exchange_services: tx("Exchange services"),
    notif_exchange_urgent_aid: tx("Urgent aid Exchange posts"),
    notif_optional_paused: tx("Pause optional notifications"),
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await saveSettings(userId, {
        ...prefs,
        ...(updatedAt ? { expected_updated_at: updatedAt } : {}),
      });
      setUpdatedAt(typeof saved.updated_at === "string" ? saved.updated_at : updatedAt);
      toast({ title: tx("Notification preferences saved") });
    } catch (error) {
      // A stale settings timestamp means another tab/session won the write.
      // Adopt the server copy instead of leaving a misleading optimistic UI.
      const serverSettings = error instanceof Error
        ? (error as Error & { settings?: Record<string, unknown> }).settings
        : undefined;
      if (serverSettings) {
        setPrefs((current) => {
          const next = { ...current };
          for (const key of Object.keys(current) as (keyof typeof current)[]) {
            if (typeof serverSettings[key] === "boolean") next[key] = serverSettings[key] as boolean;
          }
          return next;
        });
        setUpdatedAt(typeof serverSettings.updated_at === "string" ? serverSettings.updated_at : updatedAt);
      }
      toast({
        title: tx(serverSettings ? k("Preferences changed elsewhere") : k("Failed to save. Please reload and try again.")),
        description: serverSettings ? tx("Your screen now shows the saved preferences.") : undefined,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Notification Preferences")}</h2>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          <div className="pt-1 border-t border-border/60">
            <p className="text-[10px] text-muted-foreground mb-2 uppercase tracking-wider font-bold">
              {tx("In-App Notification Types")}
            </p>
            {(Object.keys(prefs) as (keyof typeof prefs)[]).map((key) => (
              <div
                key={key}
                className="flex items-center justify-between p-3 bg-background rounded-xl border border-border mb-2"
              >
                <span className={`text-sm ${key.startsWith("notif_exchange_") ? "pl-3" : ""}`}>{labels[key]}</span>
                <Switch
                  checked={prefs[key]}
                  onCheckedChange={() => toggle(key)}
                   disabled={saving || loadFailed}
                />
              </div>
            ))}
            {/* Emergency + task coordination alerts always send by design
                (server bypasses preference gates for them), so they are
                shown as always-on instead of offering toggles that do nothing. */}
            <div className="flex items-center justify-between p-3 bg-background rounded-xl border border-border mb-2">
              <span className="text-sm">
                {tx("Emergency alerts, task updates & messages")}
                <span className="block text-[11px] text-muted-foreground">
                  {tx("Always on, so urgent requests, active help coordination, messages, and calls reach you")}
                </span>
              </span>
              <Switch checked disabled aria-label={tx("Emergency alerts, task updates and messages (always on)")} />
            </div>
          </div>
          <Button
            className="w-full mt-2"
            onClick={handleSave}
            disabled={saving || loadFailed}
          >
            {tx(saving ? k("Saving…") : loadFailed ? k("Couldn't load settings — reload to retry") : k("Save Preferences"))}
          </Button>
        </div>
      )}
    </div>
  );
}

function SpiritAnimalSettings({ userId }: { userId: number }) {
  const tx = useBasics();
  const { currentUser, setCurrentUser } = useAppContext();
  const [selected, setSelected] = useState<SpiritAnimalId>("sankofa_bird");
  const [markerStyle, setMarkerStyle] = useState<LocationMarkerStyle>("puck");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchSettings(userId)
      .then((data) => {
        const animal = data?.spirit_animal;
        if (typeof animal === "string" && SPIRIT_ANIMAL_IDS.includes(animal as SpiritAnimalId)) {
          setSelected(animal as SpiritAnimalId);
        }
        if (isLocationMarkerStyle(data?.location_marker_style)) {
          setMarkerStyle(data.location_marker_style);
        }
      })
      .finally(() => setLoading(false));
  }, [userId]);

  const handleSelect = async (id: SpiritAnimalId) => {
    if (id === selected || saving) return;
    const previous = selected;
    setSelected(id);
    setSaving(true);
    try {
      await saveSettings(userId, { spirit_animal: id });
      // Theme the app immediately: SpiritEnvironmentProvider reads
      // currentUser.spirit_animal, so update the session (and its stored
      // copy) instead of waiting for the next sign-in/refresh.
      if (currentUser) {
        const nextUser = { ...currentUser, spirit_animal: id };
        setCurrentUser(nextUser);
        safeStorage.local.setItem("niakofa_user", JSON.stringify(nextUser));
      }
      toast({ title: tx("{{name}} is now your companion", { name: SPIRIT_ANIMAL_LABELS[id] }) });
    } catch {
      setSelected(previous);
      toast({ title: tx("Failed to save"), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleMarkerStyleSelect = async (style: LocationMarkerStyle) => {
    if (style === markerStyle || saving) return;
    const previous = markerStyle;
    setMarkerStyle(style);
    setSaving(true);
    try {
      await saveSettings(userId, { location_marker_style: style });
      toast({ title: tx(style === "puck" ? k("Blue location puck enabled") : k("Spirit companion enabled")) });
    } catch {
      setMarkerStyle(previous);
      toast({ title: tx("Failed to save"), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Spirit Animal")}</h2>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {tx("Each companion changes the entire feel of the app — shadows, transitions, palette, and more. Choose the one that moves with you.")}
          </p>
          <div className="space-y-2 border-b border-border pb-4">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-bold">{tx("Location marker")}</h3>
            </div>
            <p className="text-xs text-muted-foreground">
              {tx("The blue puck is the default directional marker. A Spirit Animal is optional and may switch back to the puck when reduced motion or battery saver is active.")}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleMarkerStyleSelect("puck")}
                disabled={saving}
                className={`flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border p-3 text-xs font-bold transition-colors disabled:opacity-60 ${
                  markerStyle === "puck" ? "border-primary bg-primary/10 text-primary" : "border-border bg-card hover:border-primary/40"
                }`}
              >
                <LocationPuck heading={0} mapBearing={0} size={42} />
                {tx("Blue puck")}
              </button>
              <button
                type="button"
                onClick={() => handleMarkerStyleSelect("spirit")}
                disabled={saving}
                className={`flex min-h-24 flex-col items-center justify-center gap-1 rounded-xl border p-3 text-xs font-bold transition-colors disabled:opacity-60 ${
                  markerStyle === "spirit" ? "border-primary bg-primary/10 text-primary" : "border-border bg-card hover:border-primary/40"
                }`}
              >
                <SpiritAnimalAvatar species={selected} heading={0} size={42} mapZoom={16} />
                {tx("Spirit companion")}
              </button>
            </div>
          </div>
          {SPIRIT_ANIMAL_IDS.map((id) => {
            const env = getSpiritEnvironment(id);
            const isSelected = selected === id;
            return (
              <button
                key={id}
                onClick={() => handleSelect(id)}
                disabled={saving}
                className={`w-full flex items-start gap-3 p-4 rounded-xl border transition-all text-left active:scale-[0.98] disabled:opacity-60 ${
                  isSelected
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-card text-foreground hover:border-primary/40"
                }`}
                style={{
                  touchAction: "manipulation",
                  borderColor: isSelected ? env.particleColor : undefined,
                  background: isSelected
                    ? `${env.cssVars["--spirit-surface-tint"]}`
                    : undefined,
                }}
              >
                {/* Avatar */}
                <div
                  className="w-14 h-14 shrink-0 rounded-xl flex items-center justify-center overflow-hidden"
                  style={{
                    background: `${env.cssVars["--spirit-bg-gradient"]}, rgba(0,0,0,0.15)`,
                    boxShadow: isSelected
                      ? `0 0 12px ${env.particleColor}55`
                      : undefined,
                  }}
                >
                  <SpiritAnimalAvatar species={id} heading={0} size={44} mapZoom={16} />
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0 pt-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm">{SPIRIT_ANIMAL_LABELS[id]}</span>
                    {isSelected && (
                      <CheckCircle2
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: env.particleColor }}
                      />
                    )}
                  </div>

                  {/* Feel tag */}
                  <div
                    className="text-[10px] font-semibold mt-0.5 mb-1 tracking-wide uppercase"
                    style={{ color: env.particleColor, opacity: 0.85 }}
                  >
                    {SPIRIT_ANIMAL_FEEL[id]}
                  </div>

                  {/* Blurb */}
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    {SPIRIT_ANIMAL_BLURBS[id]}
                  </p>

                  {/* Accent swatches */}
                  <div className="flex items-center gap-1.5 mt-2">
                    {[
                      env.cssVars["--spirit-accent"],
                      env.particleColor,
                      env.cssVars["--spirit-nav-glow"]?.replace(/rgba?\([^)]+\)/, env.particleColor) ?? env.particleColor,
                    ].filter((c, i, a) => a.indexOf(c) === i).slice(0, 3).map((color, i) => (
                      <div
                        key={i}
                        className="w-3 h-3 rounded-full border border-white/10"
                        style={{ background: color }}
                      />
                    ))}
                    <span className="text-[10px] text-muted-foreground ml-1">
                      {env.atmosphere}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Account Privacy ───────────────────────────────────────────────────────────

function LanguageSwitcher({ userId }: { userId: number }) {
  const tx = useBasics();
  const [lang, setLang] = useState(i18n.language ?? "en");

  const languages = [
    { code: "en", label: "English",          native: "English",         flag: "🇺🇸", region: "US / Global" },
    { code: "es", label: "Español",           native: "Español",         flag: "🇲🇽", region: "América Latina · España" },
    { code: "fr", label: "Français",          native: "Français",        flag: "🇫🇷", region: "Afrique · France · Haïti" },
    { code: "pt", label: "Português",         native: "Português",       flag: "🇧🇷", region: "Brasil · Angola · Moçambique" },
    { code: "sw", label: "Kiswahili",         native: "Kiswahili",       flag: "🇰🇪", region: "Afrika Mashariki" },
    { code: "so", label: "Somali",            native: "Af Soomaali",     flag: "🇸🇴", region: "Minnesota · Mogadishu" },
    { code: "am", label: "Amharic",           native: "አማርኛ",            flag: "🇪🇹", region: "Ethiopia · D.C. · Dallas" },
    { code: "yo", label: "Yoruba",            native: "Yorùbá",          flag: "🇳🇬", region: "Nàìjíríà · Èkó" },
    { code: "ha", label: "Hausa",             native: "Hausa",           flag: "🇳🇬", region: "Arewacin Najeriya · Nijar" },
    { code: "ig", label: "Igbo",              native: "Asụsụ Igbo",      flag: "🇳🇬", region: "Igboland · Diaspora" },
    { code: "tw", label: "Twi (Akan)",        native: "Twi",             flag: "🇬🇭", region: "Ghana · London · New York" },
    { code: "wo", label: "Wolof",             native: "Wolof",           flag: "🇸🇳", region: "Senegaal · Gàmbia · Paris" },
    { code: "ht", label: "Kreyòl Ayisyen",   native: "Kreyòl Ayisyen",  flag: "🇭🇹", region: "Ayiti · Miami · Nòw Yòk" },
    { code: "ar", label: "Arabic",            native: "العربية",          flag: "🌍", region: "Arabworld · Diaspora" },
    { code: "zu", label: "Zulu",              native: "isiZulu",         flag: "🇿🇦", region: "South Africa" },
  ];

  // The account's saved language wins; it is applied at sign-in (AppContext).
  // Keep the highlighted choice in step when that lands after this opens.
  useEffect(() => {
    const sync = (code: string) => setLang(code);
    i18n.on("languageChanged", sync);
    return () => { i18n.off("languageChanged", sync); };
  }, []);

  const handleChange = (code: string) => {
    i18n.changeLanguage(code);
    try { localStorage.setItem("niakofa_lang", code); } catch { /* private mode */ }
    setLang(code);
    saveSettings(userId, { preferred_language: code }).catch(() => {
      toast({ title: tx("Language set on this device; account sync failed"), variant: "destructive" });
    });
    const selected = languages.find(l => l.code === code);
    toast({ title: i18n.t("Language changed to {{name}}", { ns: "basics", keySeparator: false, nsSeparator: false, defaultValue: "Language changed to {{name}}", name: selected?.label ?? code }) });
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {tx("Choose your preferred language. Nia will respond in your language too.")}
      </p>
      {languages.map(l => (
        <button
          key={l.code}
          onClick={() => handleChange(l.code)}
          className={`w-full flex items-center gap-3 p-4 rounded-xl border transition-colors text-left active:scale-[0.98] ${
            lang === l.code
              ? "border-primary bg-primary/10 text-primary"
              : "border-border bg-card text-foreground hover:border-primary/40"
          }`}
          style={{ touchAction: "manipulation" }}
        >
          <span className="text-2xl w-8 shrink-0">{l.flag}</span>
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-sm">{l.native}</div>
            <div className="text-[11px] text-muted-foreground mt-0.5 truncate">{l.region}</div>
          </div>
          {lang === l.code && <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />}
        </button>
      ))}
    </div>
  );
}

// ── Nia Voice ──────────────────────────────────────────────────────────────────

interface VoiceProfileOption {
  id: string;
  name: string;   // API returns 'name' (not 'label')
  available: boolean;
}

function NiaVoiceSettings(_: { userId: number }) {
  const [profiles, setProfiles] = useState<VoiceProfileOption[]>([]);
  const [selected, setSelected] = useState(
    () => { try { return localStorage.getItem("nia_voice_profile") ?? "default_en"; } catch { return "default_en"; } }
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/nia/voice/profiles`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { profiles: [] }))
      .then((data: { profiles?: VoiceProfileOption[] }) => setProfiles(data.profiles ?? []))
      .catch(reportClientSideEffectFailure("pages.settings.voice-profiles"))
      .finally(() => setLoading(false));
  }, []);

  const handleSelect = (id: string, available: boolean) => {
    if (!available) {
      toast({ title: "This voice isn't live yet", description: "We'll let you know when it's ready." });
      return;
    }
    safeStorage.local.setItem("nia_voice_profile", id);
    setSelected(id);
    const name = profiles.find((p) => p.id === id)?.name ?? id;
    toast({ title: `Nia's voice set to ${name}` });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h2 className="text-xl font-bold">Nia's Voice</h2>
      <p className="text-sm text-muted-foreground">
        Choose the voice Nia speaks with. Voices are real, licensed recordings —
        not a synthetic accent. Standard English is always available.
      </p>
      {profiles.map((p) => (
        <button
          key={p.id}
          onClick={() => handleSelect(p.id, p.available)}
          className={`w-full flex items-center gap-3 p-4 rounded-xl border transition-colors text-left active:scale-[0.98] ${
            selected === p.id
              ? "border-primary bg-primary/10 text-primary"
              : "border-border bg-card text-foreground hover:border-primary/40"
          } ${!p.available ? "opacity-50" : ""}`}
          style={{ touchAction: "manipulation" }}
        >
          <Mic className="w-4 h-4 shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-sm">{p.name}</div>
            {!p.available && (
              <div className="text-[11px] text-muted-foreground mt-0.5">Coming soon</div>
            )}
          </div>
          {selected === p.id && p.available && <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />}
        </button>
      ))}
      {profiles.length === 0 && (
        <p className="text-sm text-muted-foreground text-center py-4">
          Voice profiles are not available yet.
        </p>
      )}
    </div>
  );
}

// ── Niakofa Mission ("Help Today, Pay It Forward Tomorrow") ──────────────────
// Groups the pay-it-forward-specific preferences that used to be scattered
// across Privacy and Notifications into one branded destination, reachable
// directly from the Map screen's floating nav (see BottomNav.tsx).
function NiaMissionSettings({ userId }: { userId: number }) {
  const tx = useBasics();
  const [prefs, setPrefs] = useState({
    privacy_anonymous_giving: false,
    notif_pledge_reminders: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    fetchSettings(userId)
      .then((data) => {
        if (!data) setLoadFailed(true);
        if (data)
          setPrefs({
            privacy_anonymous_giving: data.privacy_anonymous_giving ?? false,
            notif_pledge_reminders: data.notif_pledge_reminders ?? true,
          });
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggle = (key: keyof typeof prefs) =>
    setPrefs((p) => ({ ...p, [key]: !p[key] }));

  const items: { key: keyof typeof prefs; label: string; desc: string }[] = [
    {
      key: "privacy_anonymous_giving",
      label: tx("Anonymous giving"),
      desc: tx("Your Niakofa contributions appear as anonymous to the person you help"),
    },
    {
      key: "notif_pledge_reminders",
      label: tx("Pay-it-forward reminders"),
      desc: tx("Nudge me when a scheduled pledge is coming due"),
    },
  ];

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(userId, prefs);
      toast({ title: tx("Niakofa settings saved") });
    } catch {
      toast({ title: tx("Failed to save"), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Niakofa</h2>
      <p className="text-xs font-black uppercase tracking-widest text-primary/80">
        Help Today, Pay It Forward Tomorrow
      </p>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.key}
              className="p-3 bg-background rounded-xl border border-border mb-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm">{item.label}</span>
                <Switch
                  checked={prefs[item.key]}
                  onCheckedChange={() => toggle(item.key)}
                  disabled={saving || loadFailed}
                />
              </div>
              <p className="text-xs text-muted-foreground mt-1">{item.desc}</p>
            </div>
          ))}
          <Button
            className="w-full mt-2"
            onClick={handleSave}
            disabled={saving || loadFailed}
          >
            {tx(saving ? k("Saving…") : loadFailed ? k("Couldn't load settings — reload to retry") : k("Save Preferences"))}
          </Button>
        </div>
      )}
    </div>
  );
}

function AccountPrivacy({ userId }: { userId: number }) {
  const tx = useBasics();
  const [prefs, setPrefs] = useState({
    privacy_profile_visible: true,
    privacy_live_location: false,
    privacy_activity_sharing: true,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    fetchSettings(userId)
      .then((data) => {
        if (!data) setLoadFailed(true);
        if (data)
          setPrefs({
            privacy_profile_visible: data.privacy_profile_visible ?? true,
            privacy_live_location: data.privacy_live_location ?? false,
            privacy_activity_sharing: data.privacy_activity_sharing ?? true,
          });
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggle = (key: keyof typeof prefs) =>
    setPrefs((p) => ({ ...p, [key]: !p[key] }));

  const items: { key: keyof typeof prefs; label: string; desc: string }[] = [
    {
      key: "privacy_profile_visible",
      label: tx("Profile discoverable"),
      desc: tx("Others can find your profile when searching for helpers"),
    },
    {
      key: "privacy_live_location",
      label: tx("Share live location"),
      desc: tx("Show your real-time position to requesters when helping"),
    },
    {
      key: "privacy_activity_sharing",
      label: tx("Activity sharing"),
      desc: tx("Show recent help activity on your public profile"),
    },
  ];

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(userId, prefs);
      toast({ title: tx("Privacy settings saved") });
    } catch {
      toast({ title: tx("Failed to save"), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Account Privacy")}</h2>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div
              key={item.key}
              className="p-3 bg-background rounded-xl border border-border mb-2"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm">{item.label}</span>
                <Switch
                  checked={prefs[item.key]}
                  onCheckedChange={() => toggle(item.key)}
                  disabled={saving || loadFailed}
                />
              </div>
              <p className="text-xs text-muted-foreground mt-1">{item.desc}</p>
            </div>
          ))}
          <Button
            className="w-full mt-2"
            onClick={handleSave}
            disabled={saving || loadFailed}
          >
            {tx(saving ? k("Saving…") : loadFailed ? k("Couldn't load settings — reload to retry") : k("Save Preferences"))}
          </Button>
        </div>
      )}
    </div>
  );
}

// ── Change Password ────────────────────────────────────────────────────────────

function ChangePassword({ userId }: { userId: number }) {
  const tx = useBasics();
  const { setCurrentUser } = useAppContext();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    newPassword === confirmPassword &&
    !saving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword.length < 8) {
      setError(tx("New password must be at least 8 characters"));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(tx("New password and confirmation do not match"));
      return;
    }
    if (newPassword === currentPassword) {
      setError(tx("New password must be different from your current password"));
      return;
    }

    setSaving(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/users/${userId}/change-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (data?.error_code === "LEGACY_PASSWORD_REQUIRED") {
          setError(tx("Your account doesn't have a password set yet. Use \"Forgot password\" on the login screen to set one."));
        } else {
          setError(data?.error ?? tx("Failed to change password"));
        }
        return;
      }

      // Server rotates token_version on password change, invalidating old tokens —
      // store the freshly issued token so this session stays signed in.
      if (data?.token) setToken(data.token);
      if (data?.user) setCurrentUser(data.user);

      toast({ title: tx("Password changed"), description: tx("Your password has been updated.") });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch {
      setError(tx("Network error — please try again"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Change Password")}</h2>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground" htmlFor="current-password">
            {tx("Current password")}
          </label>
          <Input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground" htmlFor="new-password">
            {tx("New password")}
          </label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            minLength={8}
            required
          />
          <p className="text-[10px] text-muted-foreground">{tx("At least 8 characters.")}</p>
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-semibold text-muted-foreground" htmlFor="confirm-password">
            {tx("Confirm new password")}
          </label>
          <Input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
          />
        </div>

        {error && (
          <div className="flex items-start gap-2 p-3 bg-destructive/10 border border-destructive/30 rounded-xl">
            <AlertCircle className="w-4 h-4 text-destructive shrink-0 mt-0.5" />
            <p className="text-xs text-destructive">{error}</p>
          </div>
        )}

        <Button type="submit" className="w-full mt-2" disabled={!canSubmit}>
          {tx(saving ? k("Updating…") : k("Update Password"))}
        </Button>
      </form>
    </div>
  );
}

// ── Helper Settings ───────────────────────────────────────────────────────────

const AVAILABILITY_DAYS = [k("Sun"), k("Mon"), k("Tue"), k("Wed"), k("Thu"), k("Fri"), k("Sat")];
const AVAILABILITY_SLOTS = [
  { label: k("Morning"), start: 360, end: 720 },
  { label: k("Afternoon"), start: 720, end: 1080 },
  { label: k("Evening"), start: 1080, end: 1320 },
];
interface AvailabilityWindow { day_of_week: number; start_min: number; end_min: number }

// Same skill vocabulary as helper onboarding. Skills drive request
// matching, but after onboarding there was no editor — a helper whose
// skills changed could never update them (re-applying would reset their
// approved status to pending).
const HELPER_SKILL_GROUPS = [
  { label: k("Home & Repairs"), skills: ["plumbing", "electrical", "carpentry", "painting", "yard_work", "heavy_lifting"] },
  { label: k("Transportation"), skills: ["drives_truck", "cdl_driver", "food_delivery"] },
  { label: k("Care & Support"), skills: ["childcare", "elder_care", "medical_support", "emergency_first_aid", "pet_care"] },
  { label: k("Errands & Community"), skills: ["grocery_shopping", "cooking", "event_setup", "translation", "tutoring"] },
  { label: k("Technology"), skills: ["tech_support"] },
];
const HELPER_SKILL_LABELS: Record<string, string> = {
  plumbing: k("Plumbing"), electrical: k("Electrical"), carpentry: k("Carpentry"),
  painting: k("Painting"), yard_work: k("Yard Work"), heavy_lifting: k("Heavy Lifting"),
  drives_truck: k("Drives Truck"), cdl_driver: k("CDL Driver"), food_delivery: k("Food Delivery"),
  childcare: k("Childcare"), elder_care: k("Elder Care"), medical_support: k("Medical Support"),
  emergency_first_aid: k("First Aid"), pet_care: k("Pet Care"),
  grocery_shopping: k("Grocery Shopping"), cooking: k("Cooking"), event_setup: k("Event Setup"),
  translation: k("Translation"), tutoring: k("Tutoring"), tech_support: k("Tech Support"),
};

// Same language/transportation vocabulary as helper signup. Bio, languages,
// and vehicle were likewise uneditable after onboarding (re-applying would
// reset approved status and wipe languages/vehicle).
const HELPER_LANGUAGES = [
  k("English"), k("Spanish"), k("Vietnamese"), k("Arabic"), k("Somali"), k("Swahili"),
  k("French"), k("Mandarin"), k("Hindi"), k("Urdu"), k("Tagalog"), k("Portuguese"),
  k("Amharic"), k("Korean"), k("Japanese"), k("Russian"),
];
// Same qualification vocabulary as helper signup. Qualifications and
// social links were likewise uneditable after onboarding.
const HELPER_QUALIFICATIONS = [
  k("CPR/First Aid certified"),
  k("Licensed contractor"),
  k("Licensed electrician"),
  k("Licensed plumber"),
  k("Certified EMT/Paramedic"),
  k("Certified teacher/tutor"),
  k("Food handler certified"),
  k("Commercial driver (CDL)"),
  k("Professional caregiver"),
  k("Fluent bilingual"),
  k("Military/Veteran"),
  k("Community volunteer experience"),
  k("Social work background"),
];
const HELPER_VEHICLE_OPTIONS = [
  { id: "car", label: k("Has a car") },
  { id: "truck", label: k("Drives a truck") },
  { id: "van", label: k("Has a van/SUV") },
  { id: "motorcycle", label: k("Motorcycle") },
  { id: "bicycle", label: k("Bicycle/E-bike") },
  { id: "none", label: k("No vehicle") },
];

function HelperSettings({ userId }: { userId: number }) {
  const tx = useBasics();
  const [prefs, setPrefs] = useState({
    service_radius_miles: 5,
    max_travel_miles: 10,
  });
  // Weekly availability windows (same slots as helper onboarding). Helpers
  // were told they could update these from their profile, but no editor
  // existed after onboarding, so windows could never be changed.
  const [availability, setAvailability] = useState<AvailabilityWindow[]>([]);
  const [skills, setSkills] = useState<string[]>([]);
  const [bio, setBio] = useState("");
  const [languages, setLanguages] = useState<string[]>([]);
  const [vehicle, setVehicle] = useState("");
  const [qualifications, setQualifications] = useState<string[]>([]);
  const [socialLinks, setSocialLinks] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    Promise.all([
      fetchSettings(userId),
      fetch(`${base}/api/users/${userId}/availability`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null)),
      fetch(`${base}/api/users/${userId}`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null)),
    ])
      .then(([data, windows, profile]) => {
        if (!data || !Array.isArray(windows) || !profile) setLoadFailed(true);
        if (Array.isArray(profile?.helper_skills)) setSkills(profile.helper_skills);
        if (typeof profile?.helper_bio === "string") setBio(profile.helper_bio);
        if (Array.isArray(profile?.helper_languages)) setLanguages(profile.helper_languages);
        if (typeof profile?.helper_vehicle === "string") setVehicle(profile.helper_vehicle);
        if (Array.isArray(profile?.helper_qualifications))
          setQualifications(profile.helper_qualifications.filter((x: unknown) => typeof x === "string" && x !== "Background check completed"));
        if (Array.isArray(profile?.helper_social_links))
          setSocialLinks(profile.helper_social_links.filter((x: unknown) => typeof x === "string").join(", "));
        else if (typeof profile?.helper_social_links === "string")
          setSocialLinks(profile.helper_social_links);
        if (data)
          setPrefs({
            service_radius_miles: data.service_radius_miles ?? 5,
            max_travel_miles: data.max_travel_miles ?? 10,
          });
        if (Array.isArray(windows))
          setAvailability(windows.map((w: AvailabilityWindow) => ({
            day_of_week: w.day_of_week, start_min: w.start_min, end_min: w.end_min,
          })));
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggleAvailability = (day: number, slot: { start: number; end: number }) =>
    setAvailability((prev) => {
      const exists = prev.some((w) => w.day_of_week === day && w.start_min === slot.start && w.end_min === slot.end);
      return exists
        ? prev.filter((w) => !(w.day_of_week === day && w.start_min === slot.start && w.end_min === slot.end))
        : [...prev, { day_of_week: day, start_min: slot.start, end_min: slot.end }];
    });

  const toggleSkill = (skill: string) =>
    setSkills((prev) => (prev.includes(skill) ? prev.filter((x) => x !== skill) : [...prev, skill]));

  const toggleLanguage = (language: string) =>
    setLanguages((prev) =>
      prev.some((x) => x.toLowerCase() === language.toLowerCase())
        ? prev.filter((x) => x.toLowerCase() !== language.toLowerCase())
        : [...prev, language],
    );

  const toggleQualification = (qualification: string) =>
    setQualifications((prev) =>
      prev.includes(qualification)
        ? prev.filter((x) => x !== qualification)
        : [...prev, qualification],
    );

  const handleSave = async () => {
    if (skills.length === 0) {
      toast({ title: tx("Choose at least one skill"), variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      await saveSettings(userId, prefs);
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/users/${userId}/availability`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          // Windows are local wall-clock times; matching needs the timezone.
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || undefined,
          windows: availability,
        }),
      });
      if (!res.ok) throw new Error("availability");
      const skillsRes = await fetch(`${base}/api/users/${userId}/helper-skills`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ helper_skills: skills }),
      });
      if (!skillsRes.ok) throw new Error("skills");
      const profileRes = await fetch(`${base}/api/users/${userId}/helper-profile`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          helper_bio: bio.trim() || null,
          helper_languages: languages,
          helper_vehicle: vehicle || null,
          helper_qualifications: qualifications,
          helper_social_links: socialLinks.trim() ? [socialLinks.trim()] : null,
        }),
      });
      if (!profileRes.ok) throw new Error("profile");
      toast({ title: tx("Helper settings saved") });
    } catch {
      toast({ title: tx("Failed to save"), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Helper Settings")}</h2>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          <div className="p-3 bg-background rounded-xl border border-border mb-2">
            <label
              htmlFor="service_radius"
              className="text-sm font-semibold"
            >
              {tx("Service Radius (miles)")}
            </label>
            <input
              id="service_radius"
              type="number"
              min={1}
              max={50}
              value={prefs.service_radius_miles}
              disabled={saving || loadFailed}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  service_radius_miles: Math.min(50, Math.max(1, parseInt(e.target.value) || 1)),
                }))
              }
              className="w-full bg-muted border border-border rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all mt-2"
              style={{ fontSize: "16px" }}
            />
          </div>
          <div className="p-3 bg-background rounded-xl border border-border mb-2">
            <label
              htmlFor="max_travel"
              className="text-sm font-semibold"
            >
              {tx("Max Travel Distance (miles)")}
            </label>
            <input
              id="max_travel"
              type="number"
              min={1}
              max={100}
              value={prefs.max_travel_miles}
              disabled={saving || loadFailed}
              onChange={(e) =>
                setPrefs((p) => ({
                  ...p,
                  max_travel_miles: Math.min(100, Math.max(1, parseInt(e.target.value) || 1)),
                }))
              }
              className="w-full bg-muted border border-border rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all mt-2"
              style={{ fontSize: "16px" }}
            />
          </div>
          <div className="p-3 bg-background rounded-xl border border-border mb-2">
            <div className="text-sm font-semibold">{tx("Weekly Availability")}</div>
            <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
              {tx("Tap the blocks when you're typically free. This helps match you to nearby requests; you can still help outside these windows.")}
            </p>
            <div className="space-y-2 mt-3">
              {AVAILABILITY_DAYS.map((day, dayIdx) => (
                <div key={day} className="flex items-center gap-2">
                  <span className="w-9 shrink-0 text-xs font-black text-muted-foreground">{tx(day)}</span>
                  {AVAILABILITY_SLOTS.map((slot) => {
                    const active = availability.some(
                      (w) => w.day_of_week === dayIdx && w.start_min === slot.start && w.end_min === slot.end
                    );
                    return (
                      <button
                        key={slot.start}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${tx(day)} ${tx(slot.label)} ${tx(active ? k("selected") : k("not selected"))}`}
                        onClick={() => toggleAvailability(dayIdx, slot)}
                        className={`flex-1 min-h-11 rounded-xl border text-xs font-semibold transition-all ${
                          active
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-muted/50 border-border text-muted-foreground hover:border-primary/40"
                        }`}
                      >
                        {tx(slot.label)}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-2">
              {availability.length === 0
                ? tx("No windows selected.")
                : tx("Windows selected: {{count}}", { count: availability.length })}
            </p>
          </div>
          <div className="p-3 bg-background rounded-xl border border-border mb-2">
            <div className="text-sm font-semibold">{tx("Your Skills")}</div>
            <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
              {tx("Pick all that apply — this helps match you to relevant requests. Updating skills does not affect your approved helper status.")}
            </p>
            <div className="space-y-3 mt-3">
              {HELPER_SKILL_GROUPS.map((group) => (
                <div key={group.label}>
                  <p className="text-[10px] font-black text-muted-foreground uppercase tracking-wider mb-2">{tx(group.label)}</p>
                  <div className="flex flex-wrap gap-2">
                    {group.skills.map((skill) => {
                      const active = skills.includes(skill);
                      return (
                        <button
                          key={skill}
                          type="button"
                          aria-pressed={active}
                          disabled={saving || loadFailed}
                          onClick={() => toggleSkill(skill)}
                          className={`min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold transition-all ${
                            active
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-card border-border text-muted-foreground hover:border-primary/50"
                          }`}
                        >
                          {tx(HELPER_SKILL_LABELS[skill] ?? skill)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {skills.filter((x) => !HELPER_SKILL_LABELS[x]).length > 0 && (
                <div>
                  <p className="text-[10px] font-black text-muted-foreground uppercase tracking-wider mb-2">{tx("Also on your profile")}</p>
                  <div className="flex flex-wrap gap-2">
                    {skills.filter((x) => !HELPER_SKILL_LABELS[x]).map((skill) => (
                      <button
                        key={skill}
                        type="button"
                        aria-pressed={true}
                        aria-label={tx("{{name}} selected — tap to remove", { name: skill.replace(/_/g, " ") })}
                        disabled={saving || loadFailed}
                        onClick={() => toggleSkill(skill)}
                        className="min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold bg-primary text-primary-foreground border-primary"
                      >
                        {skill.replace(/_/g, " ")}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mt-2">
              {skills.length === 0
                ? tx("No skills selected — choose at least one.")
                : tx("Skills selected: {{count}}", { count: skills.length })}
            </p>
          </div>
          <div className="p-3 bg-background rounded-xl border border-border mb-2">
            <label htmlFor="helper_bio" className="text-sm font-semibold">{tx("Your Bio")}</label>
            <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
              {tx("A short bio helps requesters feel comfortable asking for your help. Updating it does not affect your approved helper status.")}
            </p>
            <textarea
              id="helper_bio"
              value={bio}
              maxLength={500}
              disabled={saving || loadFailed}
              onChange={(e) => setBio(e.target.value)}
              placeholder={tx("e.g. I'm a retired teacher with a truck. Happy to help with groceries, rides, or home repairs.")}
              className="w-full h-28 bg-muted border border-border rounded-xl p-3 text-sm outline-none focus:ring-1 focus:ring-primary transition-all mt-2 resize-none"
              style={{ fontSize: "16px" }}
            />
            <p className="text-[11px] text-muted-foreground mt-1 text-right">{bio.length}/500</p>
            <div className="text-sm font-semibold mt-3">{tx("Languages Spoken")}</div>
            <div className="flex flex-wrap gap-2 mt-2">
              {[...HELPER_LANGUAGES, ...languages.filter(
                (x) => !HELPER_LANGUAGES.some((y) => y.toLowerCase() === x.toLowerCase()),
              )].map((language) => {
                const active = languages.some((x) => x.toLowerCase() === language.toLowerCase());
                return (
                  <button
                    key={language}
                    type="button"
                    aria-pressed={active}
                    disabled={saving || loadFailed}
                    onClick={() => toggleLanguage(language)}
                    className={`min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold transition-all ${
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card border-border text-muted-foreground hover:border-primary/50"
                    }`}
                  >
                    {tx(language)}
                  </button>
                );
              })}
            </div>
            <div className="text-sm font-semibold mt-4">{tx("Transportation")}</div>
            <div className="flex flex-wrap gap-2 mt-2">
              {HELPER_VEHICLE_OPTIONS.map((option) => {
                const active = vehicle === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    disabled={saving || loadFailed}
                    onClick={() => setVehicle(active ? "" : option.id)}
                    className={`min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold transition-all ${
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card border-border text-muted-foreground hover:border-primary/50"
                    }`}
                  >
                    {tx(option.label)}
                  </button>
                );
              })}
              {vehicle && !HELPER_VEHICLE_OPTIONS.some((x) => x.id === vehicle) && (
                <button
                  type="button"
                  aria-pressed={true}
                  aria-label={tx("{{name}} selected — tap to clear", { name: vehicle })}
                  disabled={saving || loadFailed}
                  onClick={() => setVehicle("")}
                  className="min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold bg-primary text-primary-foreground border-primary"
                >
                  {vehicle}
                </button>
              )}
            </div>
            <div className="text-sm font-semibold mt-4">{tx("Certifications & Qualifications")}</div>
            <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
              {tx("Only pick qualifications you actually hold — requesters see these on your helper profile.")}
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              {HELPER_QUALIFICATIONS.map((qualification) => {
                const active = qualifications.includes(qualification);
                return (
                  <button
                    key={qualification}
                    type="button"
                    aria-pressed={active}
                    disabled={saving || loadFailed}
                    onClick={() => toggleQualification(qualification)}
                    className={`min-h-11 text-xs px-3 py-1.5 rounded-full border font-semibold transition-all ${
                      active
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-card border-border text-muted-foreground hover:border-primary/50"
                    }`}
                  >
                    {tx(qualification)}
                  </button>
                );
              })}
            </div>
            <label htmlFor="helper_social_links" className="text-sm font-semibold block mt-4">
              {tx("Social Media (optional)")}
            </label>
            <input
              id="helper_social_links"
              type="text"
              value={socialLinks}
              maxLength={200}
              disabled={saving || loadFailed}
              onChange={(e) => setSocialLinks(e.target.value)}
              placeholder={tx("@instagram, Facebook profile, LinkedIn…")}
              className="w-full bg-muted border border-border rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-1 focus:ring-primary transition-all mt-2"
              style={{ fontSize: "16px" }}
            />
          </div>
          <Button
            className="w-full mt-2"
            onClick={handleSave}
            disabled={saving || loadFailed}
          >
            {tx(saving ? k("Saving…") : loadFailed ? k("Couldn't load settings — reload to retry") : k("Save Helper Settings"))}
          </Button>
        </div>
      )}
    </div>
  );
}

// ── Payout Setup ──────────────────────────────────────────────────────────────

function PayoutSetup({ userId }: { userId: number }) {
  const tx = useBasics();
  const [loading, setLoading] = useState(false);
  const [stripeAccountStatus, setStripeAccountStatus] = useState<string | null>(
    null
  );
  // Money-movement gate (admin settings consolidation, 2027-01-02): the
  // member Payout Setup is only offered while the server attests money
  // movement is ON via /api/healthz. Fail-closed — until the check
  // verifies "on", no Stripe connect/status call is made and no connect
  // button renders (the server money gate already 403s the onboard POST;
  // this keeps the UI from inviting an action that cannot succeed).
  // null = not yet verified.
  const [moneyMovementOn, setMoneyMovementOn] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    const checkMoneyMovement = async () => {
      try {
        const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
        const res = await fetch(`${base}/api/healthz`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (!active) return;
        if (!res.ok) {
          setMoneyMovementOn(false);
          return;
        }
        const data = await res.json();
        setMoneyMovementOn(data?.money_movement === "on");
      } catch {
        if (active) setMoneyMovementOn(false);
      }
    };
    void checkMoneyMovement();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (moneyMovementOn !== true) return;
    const fetchStripeStatus = async () => {
      setLoading(true);
      try {
        const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
        const res = await fetch(
          `${base}/api/stripe/connect/status/${userId}`,
          { headers: authHeaders() }
        );
        if (res.ok) {
          const data = await res.json();
          // Server returns { connected, payoutsEnabled, detailsSubmitted },
          // not a status string.
          setStripeAccountStatus(
            !data.connected
              ? "not_connected"
              : data.payoutsEnabled
                ? "connected"
                : "pending_requirements"
          );
        } else {
          setStripeAccountStatus("not_connected");
        }
      } catch {
        setStripeAccountStatus("error");
      } finally {
        setLoading(false);
      }
    };
    fetchStripeStatus();
  }, [userId, moneyMovementOn]);

  const handleConnectStripe = async () => {
    if (moneyMovementOn !== true) return;
    setLoading(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/stripe/connect/onboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ userId }),
      });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        toast({
          title: data.error || tx("Failed to connect Stripe"),
          variant: "destructive",
        });
      }
    } catch {
      toast({
        title: tx("Could not connect to Stripe — please try again"),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{tx("Payout Setup")}</h2>
      {moneyMovementOn === null ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : moneyMovementOn === false ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 p-3 bg-muted/40 rounded-xl border border-border">
            <AlertCircle className="w-5 h-5 text-muted-foreground" />
            <span className="text-sm font-semibold">
              {tx("Payouts are not active on Niakofa right now.")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">
            {tx("Neighbors help as volunteers and are never paid for helping. If a help has documented costs — like groceries or gas — the Pay It Forward Fund can cover them. There is no payout account to set up.")}
          </p>
        </div>
      ) : loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          {stripeAccountStatus === "connected" ? (
            <div className="flex items-center gap-2 p-3 bg-green-500/10 rounded-xl border border-green-500/30">
              <CheckCircle2 className="w-5 h-5 text-green-400" />
              <span className="text-sm font-semibold text-green-400">
                {tx("Stripe Connected")}
              </span>
            </div>
          ) : stripeAccountStatus === "pending_requirements" ? (
            <div className="flex items-center gap-2 p-3 bg-yellow-500/10 rounded-xl border border-yellow-500/30">
              <AlertCircle className="w-5 h-5 text-yellow-400" />
              <span className="text-sm font-semibold text-yellow-400">
                {tx("Action Required: Complete Stripe Onboarding")}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={handleConnectStripe}
                disabled={loading}
                className="ml-auto"
              >
                {tx("Continue Setup")}
              </Button>
            </div>
          ) : (
            <Button
              className="w-full"
              onClick={handleConnectStripe}
              disabled={loading}
            >
              {tx("Connect with Stripe")}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            {tx("Connect your Stripe account to receive payouts for completed help requests.")}
          </p>
        </div>
      )}
    </div>
  );
}

// ── Helper Mode (§11 item 2.7 remainder) ─────────────────────────────────────
// The mode toggle itself, in Settings: until now the switch lived only on
// the map TopBar (and only while already ON) and on Profile, so a helper
// who landed in Settings had no way to change mode. This is the same single
// switch every other surface uses — AppContext's setter, including its
// offline-with-active-job confirmation. OFF is framed as REST, per the
// panel burnout refinement: resting is a labeled, respected state.
function HelperModeSettings() {
  const tx = useBasics();
  const { helperModeActive, setHelperModeActive, activeRequestId } = useAppContext();
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${helperModeActive ? "bg-green-400" : "bg-muted-foreground"}`}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold leading-tight">
              {helperModeActive ? tx("You're online") : tx("You're resting")}
            </div>
            <div className="text-xs text-muted-foreground mt-0.5">
              {helperModeActive
                ? tx("Neighbors nearby can see you and ask for your help.")
                : tx("Neighbors can't see you as available. Rest is part of helping — go online again whenever you're ready.")}
            </div>
          </div>
        </div>
        <Switch
          checked={helperModeActive}
          onCheckedChange={setHelperModeActive}
          className="data-[state=checked]:bg-green-500 shrink-0"
          aria-label={tx("Helper online")}
        />
      </div>
      {activeRequestId != null && (
        <p className="text-xs text-muted-foreground px-1">
          {tx("You have an active job. Going offline asks for confirmation first, and the job stays yours — you can return to it from Helping or the map.")}
        </p>
      )}
    </div>
  );
}

function AppearanceSettings() {
  const tx = useBasics();
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{tx("Dark mode uses deep navy. Light mode uses the off-white surface. Electric cyan stays the action color, with navy text on those buttons.")}</p>
      <ColorModeSwitch ariaLabel={tx("Settings color mode")} />
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-xl p-3" style={{ background: "#08182b", color: "#ffffff" }}>
          <div className="font-black">{tx("Dark")}</div>
          <div style={{ color: "#8ea6c0" }}>{tx("Secondary text")}</div>
          <div className="mt-2 inline-block rounded-full px-2 py-1 font-black" style={{ background: "#00cfff", color: "#08182b" }}>{tx("Cyan")}</div>
          <span className="ml-2 font-black" style={{ color: "#ff5a5f" }}>{tx("Alert")}</span>
        </div>
        <div className="rounded-xl border p-3" style={{ background: "#f8fafc", color: "#08182b", borderColor: "#e2e8f0" }}>
          <div className="font-black">{tx("Light")}</div>
          <div style={{ color: "#4a627a" }}>{tx("Secondary text")}</div>
          <div className="mt-2 inline-block rounded-full px-2 py-1 font-black" style={{ background: "#00cfff", color: "#08182b" }}>{tx("Cyan")}</div>
          <span className="ml-2 font-black" style={{ color: "#ff5a5f" }}>{tx("Alert")}</span>
        </div>
      </div>
    </div>
  );
}

// ── Section type ──────────────────────────────────────────────────────────────

type SectionComponent = React.ComponentType<{ userId: number }>;

interface SettingsSection {
  id: string;
  title: string;
  description?: string;
  icon: React.ComponentType<{ className?: string }>;
  component: SectionComponent | null;
  group: "mission" | "account" | "diaspora" | "helper";
}

const GROUP_LABELS: Record<SettingsSection["group"], string> = {
  mission: k("Niakofa Mission"),
  account: k("Account"),
  diaspora: k("Diaspora & Personalization"),
  helper: k("Helper Tools"),
};

// ── Main Settings Page ────────────────────────────────────────────────────────

export default function SettingsPage() {
  const tx = useBasics();
  const [, setLocation] = useLocation();
  const search = useSearch();
  const { currentUser, logout } = useAppContext();

  // The ?section= query param is the source of truth (deep links from
  // profile/bottom nav, browser back/forward, and refresh all agree).
  // Previously it was read once into state: section taps never updated the
  // URL, and an unknown or helper-only section for a non-helper rendered
  // a blank page under a "Settings" header.
  const requestedSection = new URLSearchParams(search).get("section");
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const sections: SettingsSection[] = [
    {
      id: "mission",
      title: tx("Niakofa Mission"),
      icon: HeartHandshake,
      component: NiaMissionSettings,
      description: tx("Help Today, Pay It Forward Tomorrow — giving & pledge preferences"),
      group: "mission",
    },
    {
      id: "appearance",
      title: tx("Appearance"),
      icon: Sun,
      component: AppearanceSettings,
      description: tx("Switch between dark navy and light mode"),
      group: "account",
    },
    {
      id: "notifications",
      title: tx("Notification Preferences"),
      icon: Bell,
      component: NotificationPreferences,
      description: tx("Nearby requests, alerts & pledge reminders"),
      group: "account",
    },
    {
      id: "privacy",
      title: tx("Account Privacy"),
      icon: Lock,
      component: AccountPrivacy,
      description: tx("Profile visibility, live location & activity"),
      group: "account",
    },
    {
      id: "change-password",
      title: tx("Change Password"),
      icon: KeyRound,
      component: ChangePassword,
      description: tx("Update your account password"),
      group: "account",
    },
    {
      id: "spirit-animal",
      title: tx("Spirit Animal"),
      icon: PawPrint,
      component: SpiritAnimalSettings,
      description: tx("Choose your map companion"),
      group: "diaspora",
    },
    {
      id: "language",
      title: tx("Language / Idioma"),
      icon: Globe,
      component: LanguageSwitcher,
      description: tx("App language & Nia's response language"),
      group: "diaspora",
    },
    {
      id: "nia-voice",
      title: tx("Nia's Voice"),
      icon: Mic,
      component: NiaVoiceSettings,
      description: tx("Choose how Nia speaks to you"),
      group: "diaspora",
    },
    {
      id: "delete-account",
      title: tx("Delete Account"),
      icon: Trash2,
      component: null,
      description: tx("Permanently remove your account and data"),
      group: "account",
    },
  ];

  if (currentUser?.helper_status === "approved") {
    sections.splice(2, 0, {
      id: "helper-mode",
      title: tx("Helper Mode"),
      icon: HeartHandshake,
      component: HelperModeSettings,
      description: tx("Go online to help, or rest — you choose when"),
      group: "helper",
    });
  }

  if (currentUser?.is_helper) {
    sections.splice(3, 0,
      {
        id: "helper-settings",
        title: tx("Helper Settings"),
        icon: Sliders,
        component: HelperSettings,
        description: tx("Bio, languages, vehicle, skills, radius & availability"),
        group: "helper",
      },
      {
        id: "payout-setup",
        title: tx("Payout Setup"),
        icon: CreditCard,
        component: PayoutSetup,
        description: tx("Connect Stripe to receive payments"),
        group: "helper",
      }
    );
  }

  const activeEntry = sections.find((s) => s.id === requestedSection) ?? null;
  const activeSection = activeEntry?.id ?? null;
  const CurrentComponent = activeEntry?.component ?? null;

  useEffect(() => {
    if (!currentUser) {
      setLocation("/login", { replace: true });
    } else if (requestedSection && !activeEntry) {
      // Unknown section, or a helper-only deep link for a non-helper:
      // fall back to the section list instead of a blank page.
      setLocation("/settings", { replace: true });
    }
  }, [currentUser, requestedSection, activeEntry, setLocation]);

  useEffect(() => {
    if (activeSection !== "delete-account") setDeleteConfirmed(false);
  }, [activeSection]);

  if (!currentUser) return null;

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Header — sticky, safe-area aware */}
      <div className="sticky top-0 z-10 bg-card/95 backdrop-blur-xl border-b border-border flex items-center px-4 pb-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] gap-2">
        <Button
          variant="ghost"
          size="icon"
          aria-label={tx(activeSection ? k("Back to settings list") : k("Back to profile"))}
          onClick={() =>
            activeSection
              ? setLocation("/settings", { replace: true })
              : setLocation("/profile")
          }
          className="rounded-full shrink-0"
          style={{ touchAction: "manipulation" }}
        >
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <h1 className="text-lg font-black">
          {activeSection ? (activeEntry?.title ?? tx("Settings")) : tx("Settings")}
        </h1>
      </div>

      {/* Body — combined calc() keeps last card clear of nav + notch on all devices */}
      <div className="flex-1 overflow-y-auto p-4 max-w-lg mx-auto w-full" style={{ paddingBottom: "calc(7rem + env(safe-area-inset-bottom))" }}>
        {!activeSection ? (
          /* Section list — grouped under category headers, full-height
             tappable cards with descriptions within each group */
          <div className="space-y-5 pt-2">
            {(["mission", "account", "diaspora", "helper"] as const).map((group) => {
              const groupSections = sections.filter((s) => s.group === group);
              if (groupSections.length === 0) return null;
              return (
                <div key={group} className="space-y-2">
                  <div className="text-[10px] font-black uppercase tracking-widest text-muted-foreground px-1">
                    {tx(GROUP_LABELS[group])}
                  </div>
                  {groupSections.map((section) => {
                    const isDelete = section.id === "delete-account";
                    return (
                      <button
                        key={section.id}
                        style={{ touchAction: "manipulation", minHeight: "68px" }}
                        className={`w-full flex items-center justify-between px-4 py-4 bg-card border rounded-2xl transition-all active:scale-[0.98] text-left ${
                          isDelete
                            ? "border-destructive/30 hover:border-destructive/50"
                            : "border-border hover:border-primary/40 hover:bg-card/80"
                        }`}
                        onClick={() => setLocation(`/settings?section=${section.id}`)}
                      >
                        <div className="flex items-center gap-3 flex-1 min-w-0">
                          <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                            isDelete ? "bg-destructive/10" : "bg-muted"
                          }`}>
                            <section.icon className={`w-5 h-5 ${
                              isDelete ? "text-destructive" : "text-muted-foreground"
                            }`} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className={`text-sm font-bold leading-tight ${isDelete ? "text-destructive" : ""}`}>
                              {section.title}
                            </div>
                            {section.description && (
                              <div className="text-xs text-muted-foreground mt-0.5 truncate">
                                {section.description}
                              </div>
                            )}
                          </div>
                        </div>
                        <ChevronRight className={`w-4 h-4 shrink-0 ml-2 ${isDelete ? "text-destructive/50" : "text-muted-foreground"}`} />
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ) : (
          /* Active subsection */
          <div className="py-2">
            {CurrentComponent && (
              <CurrentComponent userId={currentUser.id} />
            )}

            {activeSection === "delete-account" && (
              <div className="space-y-4">
                <h2 className="text-xl font-bold text-destructive">{tx("Delete Account")}</h2>
                <div className="bg-destructive/10 border border-destructive/30 rounded-2xl p-4">
                  <p className="text-sm text-destructive font-bold mb-1">
                    {tx("This cannot be undone.")}
                  </p>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {tx("Your profile and personal settings will be removed from active use, push subscriptions will be deleted, scheduled payments will be cancelled, and your account will be anonymized before its scheduled purge. Required community and financial history may be retained in anonymous form.")}
                  </p>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {tx("Under GDPR/CCPA regulations, you have the right to request deletion of your personal data. Your data will be removed within 30 days of confirmation. To request deletion, contact:")}
                </p>
                <a
                  href="mailto:privacy@niakofa.com?subject=Account%20Deletion%20Request"
                  className="block bg-card border border-border rounded-2xl p-4 text-sm text-primary font-semibold hover:border-primary/50 transition-colors"
                >
                  📧 privacy@niakofa.com
                </a>
                <label className="flex items-start gap-3 rounded-2xl border border-border bg-muted/40 p-4 text-sm">
                  <input
                    type="checkbox"
                    checked={deleteConfirmed}
                    onChange={(event) => setDeleteConfirmed(event.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-destructive"
                  />
                  <span>{tx("I understand that this signs me out immediately and permanently removes my personal account access.")}</span>
                </label>
                <Button
                  variant="destructive"
                  className="w-full h-12 text-sm font-bold"
                  disabled={!deleteConfirmed || deletingAccount}
                  onClick={async () => {
                    if (!deleteConfirmed || deletingAccount) return;
                    setDeletingAccount(true);
                    try {
                      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
                      const response = await fetch(`${base}/api/users/me`, {
                        method: "DELETE",
                        headers: { ...authHeaders() },
                      });
                      const payload = await response.json().catch(() => ({})) as { error?: string };
                      if (!response.ok) {
                        toast({
                          title: tx(response.status === 409 ? k("Deletion needs support") : k("Could not delete account")),
                          description: payload.error ?? tx("Please try again."),
                          variant: "destructive",
                        });
                        return;
                      }
                      toast({ title: tx("Account deleted"), description: tx("You have been signed out.") });
                      logout();
                    } catch {
                      toast({
                        title: tx("Could not delete account"),
                        description: tx("Check your connection and try again."),
                        variant: "destructive",
                      });
                    } finally {
                      setDeletingAccount(false);
                    }
                  }}
                >
                  {tx(deletingAccount ? k("Deleting…") : k("Delete My Account"))}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
