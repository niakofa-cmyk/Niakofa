import { isLaunchFeatureEnabled } from "@/lib/feature-flags";
import { reportClientSideEffectFailure } from "@/lib/client-error-reporting";

import { clearSessionLanguage } from "@/i18n";
import { useState, useEffect, useRef, useCallback, type FormEvent } from "react";
import "./profile.css";
import { useAnimationPreference, useOsReducedMotion, useIsAnimationSuppressed } from "@/hooks/useAnimationPreference";
import { useLocation } from "wouter";
import { CommunitySocialShell, type CommunityNavKey } from "@/components/community/CommunitySocialShell";
import { usePushNotifications } from "@/lib/usePushNotifications";
import {
  Shield, MapPin, Map as MapIcon, Settings, Wallet, Heart, Star, Archive,
  DollarSign, Gift, Clock, ChevronRight, AlertCircle, CheckCircle2,
  ExternalLink, BookOpen, Bell, Lock, Trash2, X, Phone, FileText,
  Eye, Users, Info, Flag, Plus,
  Camera, Sliders, CreditCard, Activity, Loader2, Building2, Award,
  LayoutDashboard, Anchor,
} from "lucide-react";
import { ReportModal } from "@/components/ReportModal";
import { Button } from "@/components/ui/button";
import { useAppContext } from "@/lib/AppContext";
import { authHeaders } from "@/lib/auth";
import { startBackgroundCheck } from "@/lib/backgroundCheck";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/hooks/use-toast";
import {
  useGetUserTransactions,
  getGetUserTransactionsQueryKey,
  useGetUserOutstandingPledges,
  getGetUserOutstandingPledgesQueryKey,
} from "@workspace/api-client-react";
import type { Transaction, User } from "@workspace/api-client-react";
import { motion, AnimatePresence } from "framer-motion";
import { TrustTierBadge } from "@/components/TrustTierBadge";
import { AccountKindLine, AccountLabelBadges, type AccountLabelsData } from "@/components/AccountLabels";
import { useCivicResources } from "@/hooks/useCivicResources";
import { usePoolHistoryRefresh } from "@/lib/usePoolHistoryRefresh";
import { CommunityPoolFinancialBreakdown } from "@/components/CommunityPoolFinancialBreakdown";
import { ColorModeSwitch } from "@/components/appearance/ColorModeSwitch";
import { RiverPatternBand } from "@/components/community/RiverPatternBand";
import { k, useBasics } from "@/lib/basics";

type ProfileTab = "overview" | "history" | "settings";

function fmtDate(iso: string, tx: ReturnType<typeof useBasics>) {
  const d = new Date(iso);
  const now = new Date();
  const diffH = (now.getTime() - d.getTime()) / 3600000;
  if (diffH < 1) return tx(k("Just now"));
  if (diffH < 24) return tx(k("{{count}} hr ago"), { count: Math.floor(diffH) });
  if (diffH < 48) return tx(k("Yesterday"));
  return d.toLocaleDateString(document.documentElement.lang || "en", { month: "short", day: "numeric" });
}

function txTypeLabel(type: Transaction["type"]): { label: string; action: string; color: string } {
  switch (type) {
    case "earned": return { label: k("Immediate Pay"), action: k("Helped"), color: "text-green-400" };
    case "pledge_received": return { label: k("Niakofa"), action: k("Received"), color: "text-primary" };
    case "pledge_sent": return { label: k("Contributed"), action: k("Contributed"), color: "text-yellow-400" };
    case "goodwill": return { label: k("Goodwill"), action: k("Volunteered"), color: "text-purple-400" };
    case "pool_contribution": return { label: k("Community Pool"), action: k("Contributed"), color: "text-yellow-400" };
    case "pledge_repayment": return { label: k("Repayment"), action: k("Repaid"), color: "text-primary" };
    default: return { label: type, action: k("Activity"), color: "text-muted-foreground" };
  }
}

/** Cents → "$X.XX" for the Community Pool settlement breakdown. */
function fmtCents(cents: unknown): string {
  const value = typeof cents === "number" ? cents : Number(cents);
  return `$${((Number.isFinite(value) ? value : 0) / 100).toFixed(2)}`;
}

function settlementStatusLabel(status: unknown): string {
  switch (status) {
    case "available": return k("Available");
    case "paid_out": return k("Paid out");
    case "failed": return k("Failed");
    default: return k("Pending");
  }
}

// ── Dialogs ──────────────────────────────────────────────────────────────────

function ModalShell({ title, icon: Icon, onClose, children }: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {/* Backdrop — z-[100] beats BottomNav z-50, so the sheet is never obscured */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 bg-black/70 z-[100] backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.div
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 26, stiffness: 220 }}
        className="fixed bottom-0 left-0 right-0 z-[100] bg-card border-t border-border rounded-t-3xl max-h-[85dvh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Pinned header — never scrolls away */}
        <div className="flex items-center justify-between p-5 pb-3 border-b border-border shrink-0">
          <div className="flex items-center gap-2">
            <Icon className="w-5 h-5 text-primary" />
            <h3 className="font-black text-lg">{title}</h3>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} className="rounded-full">
            <X className="w-5 h-5" />
          </Button>
        </div>
        {/*
          overflow-y-auto moved to this inner div (was on the outer sheet) so
          the header stays pinned while the body scrolls, and the extra
          bottom padding (fixed space + real safe-area inset, combined in one
          value since separate padding-bottom classes would just override
          each other) guarantees the last row/button in every card — e.g. the
          last FAQ in "Help center" or the last guideline in "Community
          guidelines" — always has clear space above the home indicator
          instead of ending flush against the edge of the screen.
        */}
        <div className="p-5 pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] overflow-y-auto">{children}</div>
      </motion.div>
    </AnimatePresence>
  );
}

function DeleteAccountDialog({ onClose, userId }: { onClose: () => void; userId: number }) {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <ModalShell title="Delete Account" icon={Trash2} onClose={onClose}>
      <div className="space-y-4">
        <div className="bg-destructive/10 border border-destructive/30 rounded-xl p-4">
          <p className="text-sm text-destructive font-bold mb-1">This cannot be undone.</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Your profile and personal settings will be removed from active
            use, push subscriptions will be deleted, scheduled payments will
            be cancelled, and your account will be anonymized before its
            scheduled purge. Required community and financial history may be
            retained in anonymous form.
          </p>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Under GDPR/CCPA regulations, you have the right to request deletion of your personal data.
          Your data will be removed within 30 days of confirmation. To request deletion, contact:
        </p>
        <a
          href="mailto:privacy@niakofa.com?subject=Account%20Deletion%20Request"
          className="block bg-card border border-border rounded-xl p-3 text-sm text-primary hover:border-primary/50 transition-colors"
        >
          privacy@niakofa.com
        </a>
        <div className="flex items-center gap-2 p-3 bg-muted/50 rounded-xl">
          <input
            type="checkbox"
            id="confirm-delete"
            checked={confirmed}
            onChange={e => setConfirmed(e.target.checked)}
            className="accent-destructive w-4 h-4"
          />
          <label htmlFor="confirm-delete" className="text-xs text-muted-foreground">
            I understand this signs me out immediately and permanently removes my personal account access
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant="destructive"
            disabled={!confirmed}
            onClick={async () => {
              if (!userId) return;
              try {
                const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
                const res = await fetch(`${base}/api/users/me`, {
                  method: "DELETE",
                  headers: { "Content-Type": "application/json", ...authHeaders() },
                });
                if (!res.ok) {
                  const err = await res.json() as { error?: string };
                  toast({ title: err.error ?? "Failed to delete account", variant: "destructive" });
                  return;
                }
                toast({ title: "Account deleted successfully", description: "You will be logged out." });
                localStorage.removeItem("niakofa_token");
                localStorage.removeItem("niakofa_user");
                clearSessionLanguage();
                localStorage.removeItem("niakofa_last_location");
                localStorage.removeItem("niakofa_user_city");
                localStorage.removeItem("niakofa_last_place");
                localStorage.removeItem("niakofa_user_county");
                window.location.href = "/";
              } catch {
                toast({ title: "Could not delete account — please try again", variant: "destructive" });
              }
              onClose();
            }}
          >
            Request Deletion
          </Button>
        </div>
      </div>
    </ModalShell>
  );
}

async function fetchSettings(userId: number) {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const res = await fetch(`${base}/api/users/${userId}/settings`, { headers: authHeaders() });
  if (!res.ok) return null;
  return res.json();
}

async function saveSettings(userId: number, updates: Record<string, boolean | number | string>) {
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
  const res = await fetch(`${base}/api/users/${userId}/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(updates),
  });
  if (!res.ok) throw new Error("Failed to save settings");
  return res.json();
}

function PushEnableButton({ userId }: { userId: number }) {
  const { permission, isSubscribed, isLoading, requestPermissionAndSubscribe, unsubscribe } =
    usePushNotifications(userId);

  if (permission === "unsupported") return null;

  if (isSubscribed) {
    return (
      <div className="flex items-center justify-between p-3 bg-green-500/10 rounded-xl border border-green-500/30">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-green-400" />
          <span className="text-sm font-semibold text-green-400">Push Notifications Active</span>
        </div>
        <button
          onClick={unsubscribe}
          className="text-xs text-muted-foreground hover:text-destructive transition-colors"
        >
          Disable
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={() =>
        requestPermissionAndSubscribe().then(ok => {
          if (ok) toast({ title: "Push notifications enabled!" });
          else if (permission === "denied")
            toast({ title: "Notifications blocked — enable in browser settings", variant: "destructive" });
        })
      }
      disabled={isLoading}
      className="w-full flex items-center gap-3 p-3 bg-primary/10 border border-primary/30 hover:border-primary/60 rounded-xl transition-all text-left"
    >
      <div className="w-9 h-9 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
        {isLoading ? (
          <Loader2 className="w-4 h-4 text-primary animate-spin" />
        ) : (
          <Bell className="w-4 h-4 text-primary" />
        )}
      </div>
      <div>
        <div className="text-sm font-bold">Enable Push Notifications</div>
        <div className="text-[10px] text-muted-foreground">
          Get alerted for nearby requests, pledges &amp; arrivals
        </div>
      </div>
    </button>
  );
}

function NotificationPrefsDialog({ onClose, userId }: { onClose: () => void; userId: number }) {
  const [prefs, setPrefs] = useState({
    notif_nearby_requests: true,
    notif_wallet_updates: true,
    notif_community_activity: false,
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
    fetchSettings(userId).then(data => {
      if (!data) setLoadFailed(true);
      if (data) setPrefs({
        notif_nearby_requests: data.notif_nearby_requests ?? true,
        notif_wallet_updates: data.notif_wallet_updates ?? true,
        notif_community_activity: data.notif_community_activity ?? false,
        notif_pledge_reminders: data.notif_pledge_reminders ?? true,
      });
    }).catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggle = (key: keyof typeof prefs) => setPrefs(p => ({ ...p, [key]: !p[key] }));

  const labels: Record<keyof typeof prefs, string> = {
    notif_nearby_requests: "Nearby help requests",
    notif_wallet_updates: "Wallet & pledge updates",
    notif_community_activity: "Community activity feed",
    notif_pledge_reminders: "Niakofa reminders",
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(userId, prefs);
      toast({ title: "Notification preferences saved" });
      onClose();
    } catch {
      toast({ title: "Failed to save", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Notification Preferences" icon={Bell} onClose={onClose}>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          {/* Push notification enable — must grant permission for any toggles below to reach the device */}
          <PushEnableButton userId={userId} />
          <div className="pt-1 border-t border-border/60">
            <p className="text-[10px] text-muted-foreground mb-2 uppercase tracking-wider font-bold">In-App Notification Types</p>
            {(Object.keys(prefs) as (keyof typeof prefs)[]).map(key => (
              <div key={key} className="flex items-center justify-between p-3 bg-background rounded-xl border border-border mb-2">
                <span className="text-sm">{labels[key]}</span>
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
                Emergency alerts, task updates &amp; messages
                <span className="block text-[11px] text-muted-foreground">
                  Always on, so urgent requests, active help coordination, messages, and calls reach you
                </span>
              </span>
              <Switch checked disabled aria-label="Emergency alerts, task updates and messages (always on)" />
            </div>
          </div>
          <Button className="w-full mt-2" onClick={handleSave} disabled={saving || loadFailed}>
            {saving ? "Saving…" : loadFailed ? "Couldn't load settings — reload to retry" : "Save Preferences"}
          </Button>
        </div>
      )}
    </ModalShell>
  );
}

function AccountPrivacyDialog({ onClose, userId }: { onClose: () => void; userId: number }) {
  const [prefs, setPrefs] = useState({
    privacy_profile_visible: true,
    privacy_live_location: false,
    privacy_activity_sharing: true,
    privacy_anonymous_giving: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    fetchSettings(userId).then(data => {
      if (!data) setLoadFailed(true);
      if (data) setPrefs({
        privacy_profile_visible: data.privacy_profile_visible ?? true,
        privacy_live_location: data.privacy_live_location ?? false,
        privacy_activity_sharing: data.privacy_activity_sharing ?? true,
        privacy_anonymous_giving: data.privacy_anonymous_giving ?? false,
      });
    }).catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggle = (key: keyof typeof prefs) => setPrefs(p => ({ ...p, [key]: !p[key] }));

  const items: { key: keyof typeof prefs; label: string; desc: string }[] = [
    { key: "privacy_profile_visible", label: "Profile discoverable", desc: "Others can find your profile when searching for helpers" },
    { key: "privacy_live_location", label: "Share live location", desc: "Show your real-time position to requesters when helping" },
    { key: "privacy_activity_sharing", label: "Activity sharing", desc: "Show recent help activity on your public profile" },
    { key: "privacy_anonymous_giving", label: "Anonymous giving", desc: "Niakofa contributions appear as anonymous" },
  ];

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(userId, prefs);
      toast({ title: "Privacy settings saved" });
      onClose();
    } catch {
      toast({ title: "Failed to save", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Account Privacy" icon={Lock} onClose={onClose}>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="space-y-3">
          {items.map(item => (
            <div key={item.key} className="p-3 bg-background rounded-xl border border-border">
              <div className="flex items-center justify-between mb-0.5">
                <span className="text-sm font-semibold">{item.label}</span>
                <Switch
                  checked={prefs[item.key]}
                  onCheckedChange={() => toggle(item.key)}
                  disabled={saving || loadFailed}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">{item.desc}</p>
            </div>
          ))}
          <Button className="w-full mt-2" onClick={handleSave} disabled={saving || loadFailed}>
            {saving ? "Saving…" : loadFailed ? "Couldn't load settings — reload to retry" : "Save Settings"}
          </Button>
        </div>
      )}
    </ModalShell>
  );
}

function EmergencyContactsManager() {
  const { currentUser } = useAppContext();
  const [contacts, setContacts] = useState<string[]>([]);
  const [newContact, setNewContact] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!currentUser?.id) return;
    let cancelled = false;
    setLoading(true);
    setLoadFailed(false);
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/users/${currentUser.id}`, { headers: authHeaders() })
      .then(r => {
        if (!r.ok) throw new Error("Emergency contacts could not be loaded.");
        return r.json();
      })
      .then((u: { panic_contacts?: string[] | null }) => {
        if (cancelled) return;
        setContacts(Array.isArray(u?.panic_contacts) ? u.panic_contacts : []);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        // A failed load must not look like "no contacts": saving replaces
        // the whole server list, so adding one number from an empty-looking
        // list would silently wipe the contacts SOS is supposed to text.
        setLoadFailed(true);
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [currentUser?.id, reloadKey]);

  const save = async (updated: string[]) => {
    if (!currentUser?.id || loadFailed) return;
    setSaving(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/verification/panic-contacts/${currentUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ contacts: updated }),
      });
      const data = await res.json().catch(() => null) as { contacts?: string[]; error?: string } | null;
      if (!res.ok || !data?.contacts) throw new Error(data?.error ?? "Failed to save contacts");
      setContacts(data.contacts);
      toast({ title: "Emergency contacts saved" });
    } catch (err) {
      toast({ title: err instanceof Error ? err.message : "Failed to save contacts", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const addContact = () => {
    const trimmed = newContact.trim();
    if (!trimmed || contacts.length >= 5) return;
    // Mirror the server's E.164 normalization so an untextable number is
    // caught here, with the input kept for correction, instead of looking
    // saved and only failing when an SOS tries to text it.
    const digits = trimmed.replace(/\D/g, "");
    const normalized = /[a-zA-Z]/.test(trimmed) ? null
      : trimmed.startsWith("+") && digits.length >= 8 && digits.length <= 15 && !digits.startsWith("0") ? `+${digits}`
      : digits.length === 10 ? `+1${digits}`
      : digits.length === 11 && digits.startsWith("1") ? `+${digits}`
      : null;
    if (!normalized) {
      toast({ title: "Enter a valid phone number, e.g. +1 817 555 0100", variant: "destructive" });
      return;
    }
    if (contacts.includes(normalized)) {
      toast({ title: "That number is already an emergency contact", variant: "destructive" });
      return;
    }
    setNewContact("");
    save([...contacts, normalized]);
  };

  const removeContact = (idx: number) => {
    const updated = contacts.filter((_, i) => i !== idx);
    save(updated);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="space-y-3 text-center" role="alert">
        <p className="text-sm text-muted-foreground leading-relaxed">
          We couldn't load your emergency contacts. Your saved contacts are
          unchanged — please try again before adding or removing anyone.
        </p>
        <button
          onClick={() => setReloadKey(key => key + 1)}
          className="min-h-11 px-4 py-2 bg-primary text-primary-foreground rounded-xl text-sm font-bold"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground leading-relaxed">
        Add up to 5 trusted people who will be notified by SMS when you activate an SOS alert.
        Phone numbers only — include country code (e.g. +1 817 555 0100).
      </p>
      <div className="space-y-2">
        {contacts.length === 0 && (
          <div className="text-center py-4 text-sm text-muted-foreground bg-muted/30 rounded-xl border border-dashed border-border">
            No emergency contacts added yet
          </div>
        )}
        {contacts.map((c, i) => (
          <div key={i} className="flex items-center gap-2 bg-background border border-border rounded-xl px-3 py-2.5">
            <Phone className="w-4 h-4 text-muted-foreground shrink-0" />
            <span className="flex-1 text-sm font-mono">{c}</span>
            <button
              onClick={() => removeContact(i)}
              disabled={saving}
              className="flex items-center justify-center w-11 h-11 shrink-0 rounded-lg text-muted-foreground hover:text-destructive transition-colors disabled:opacity-40"
              aria-label="Remove contact"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ))}
      </div>
      {contacts.length < 5 && (
        <div className="flex gap-2">
          <input
            type="tel"
            placeholder="+1 817 555 0100"
            value={newContact}
            onChange={e => setNewContact(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") addContact(); }}
            style={{ fontSize: "16px" }}
            className="flex-1 min-w-0 min-h-11 bg-background border border-border rounded-xl px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          <button
            onClick={addContact}
            disabled={!newContact.trim() || saving}
            className="flex items-center gap-1.5 min-h-11 px-4 py-2 bg-primary text-primary-foreground rounded-xl text-sm font-bold disabled:opacity-40 transition-opacity"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
            Add
          </button>
        </div>
      )}
      {contacts.length >= 5 && (
        <p className="text-xs text-muted-foreground text-center">Maximum of 5 contacts reached</p>
      )}
    </div>
  );
}

function SafetyDialog({ item, onClose, setShowReportModal }: { item: string; onClose: () => void; setShowReportModal: (v: boolean) => void }) {
  const content: Record<string, { icon: React.ComponentType<{className?: string}>; body: React.ReactNode }> = {
    "Report unsafe behavior": {
      icon: AlertCircle,
      body: (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground leading-relaxed">
            If you felt unsafe during a help exchange, we take that seriously. Our safety team reviews every report within 24 hours.
          </p>
          <button
            onClick={() => { onClose(); setTimeout(() => setShowReportModal(true), 150); }}
            className="w-full flex items-center justify-center gap-2 bg-destructive/10 border border-destructive/30 hover:border-destructive/60 text-destructive font-bold text-sm text-center py-3 rounded-xl transition-colors"
          >
            <Flag className="w-4 h-4" />
            File a Report
          </button>
          <p className="text-[11px] text-muted-foreground text-center">Or use the SOS button on the map screen for immediate assistance</p>
        </div>
      ),
    },
    "Emergency contacts": {
      icon: Phone,
      body: <EmergencyContactsManager />,
    },
    "Community guidelines": {
      icon: FileText,
      body: (
        <div className="space-y-4 text-sm text-muted-foreground leading-relaxed">
          {[
            ["Be honest", "Only request help you genuinely need. Be transparent about your situation."],
            ["Respect boundaries", "Never pressure helpers. Help is given freely — not owed."],
            ["Pay it forward", "Making a pledge is optional. If you choose an amount, the two-year repayment and trust-score lifecycle applies."],
            ["Stay safe", "Meet in public places when possible. Use the SOS button if anything feels wrong."],
            ["No discrimination", "Help is for everyone. We do not tolerate bias of any kind."],
          ].map(([title, desc]) => (
            <div key={title} className="flex gap-3">
              <div className="w-1.5 h-1.5 rounded-full bg-primary mt-1.5 shrink-0" />
              <div>
                <div className="font-bold text-foreground">{title}</div>
                <div className="mt-0.5">{desc}</div>
              </div>
            </div>
          ))}
        </div>
      ),
    },
    "Privacy & data": {
      icon: Eye,
      body: (
        <div className="space-y-3 text-sm text-muted-foreground leading-relaxed">
          <p>Niakofa collects only what's necessary to connect neighbors safely.</p>
          <div className="space-y-2">
            {[
              ["Location data", "Used only when helper mode is active or a request is open. Never sold."],
              ["Transaction history", "Stored securely to support the Niakofa ledger."],
              ["Profile information", "Name and neighborhood visible to matched helpers or requesters only."],
              ["Data deletion", "You may request full deletion at any time — see Delete Account."],
            ].map(([title, desc]) => (
              <div key={title as string} className="p-3 bg-background border border-border rounded-xl">
                <div className="font-semibold text-foreground text-xs uppercase tracking-wider mb-1">{title}</div>
                <div className="text-xs">{desc}</div>
              </div>
            ))}
          </div>
          <a
            href="mailto:privacy@niakofa.com"
            className="block text-primary text-xs text-center hover:underline"
          >
            privacy@niakofa.com
          </a>
        </div>
      ),
    },
    "Help center": {
      icon: Info,
      body: (
        <div className="space-y-3 text-sm">
          {[
            ["How do I request help?", "Tap the + button on the map screen. Describe what you need and set your location. Nearby helpers will be notified."],
            ["How does Niakofa work?", "A Pay It Forward pledge is optional. If you choose an amount, it follows the two-year repayment and trust-score lifecycle; repayments are initiated manually."],
            ["How do I become a helper?", "Toggle Helper Mode on in the top bar of the map screen. You'll start seeing nearby requests."],
            ["Is my location always shared?", "No — only when helper mode is active or you have an open request. You control this in Account Privacy."],
            ["How do I contact support?", "Email help@niakofa.com — we respond within 24 hours."],
          ].map(([q, a]) => (
            <div key={q as string} className="border border-border rounded-xl overflow-hidden">
              <div className="bg-muted/50 p-3 font-bold text-sm">{q}</div>
              <div className="p-3 text-xs text-muted-foreground leading-relaxed">{a}</div>
            </div>
          ))}
        </div>
      ),
    },
  };

  const entry = content[item];
  if (!entry) return null;
  const { icon, body } = entry;
  return (
    <ModalShell title={item} icon={icon} onClose={onClose}>
      {body}
    </ModalShell>
  );
}

// ── Helper Profile Dialogs ──────────────────────────────────────────────────

const SPECIALTY_OPTIONS = [
  { id: "transportation", label: "Transportation" },
  { id: "errands", label: "Errands & Shopping" },
  { id: "medical", label: "Medical Support" },
  { id: "tech", label: "Tech Help" },
  { id: "repairs", label: "Home Repairs" },
  { id: "childcare", label: "Childcare" },
  { id: "meals", label: "Meals & Food" },
  { id: "emergency", label: "Emergency Response" },
  { id: "translation", label: "Translation" },
  { id: "financial", label: "Financial Coaching" },
];

function HelperSettingsDialog({ onClose, userId }: { onClose: () => void; userId: number }) {
  const [radius, setRadius] = useState(5);
  const [specialties, setSpecialties] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // If the saved settings fail to load, the form still holds defaults;
  // saving then would overwrite the member's real preferences with them.
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    fetchSettings(userId).then(data => {
      if (!data) setLoadFailed(true);
      if (data) {
        setRadius(data.service_radius_miles ?? 5);
        try { setSpecialties(JSON.parse(data.specialties ?? "[]")); } catch { setSpecialties([]); }
      }
    }).catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [userId]);

  const toggleSpecialty = (id: string) =>
    setSpecialties(prev => prev.includes(id) ? prev.filter(s => s !== id) : [...prev, id]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(userId, { service_radius_miles: radius, specialties: JSON.stringify(specialties) });
      toast({ title: "Helper settings saved" });
      onClose();
    } catch {
      toast({ title: "Failed to save", variant: "destructive" });
    } finally { setSaving(false); }
  };

  return (
    <ModalShell title="Helper Settings" icon={Sliders} onClose={onClose}>
      {loading ? (
        <div className="flex justify-center py-8">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="space-y-5">
          <div>
            <div className="flex justify-between items-center mb-2">
              <span className="text-sm font-bold">Service Radius</span>
              <span className="text-primary font-black text-sm">{radius} mile{radius !== 1 ? "s" : ""}</span>
            </div>
            <input
              type="range" min={1} max={50} step={1} value={radius}
              onChange={e => setRadius(parseInt(e.target.value))}
              disabled={saving || loadFailed}
              className="w-full accent-primary h-2"
            />
            <div className="flex justify-between text-[10px] text-muted-foreground mt-1">
              <span>1 mile</span><span>50 miles</span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
              You'll receive requests from within this radius of your current location.
            </p>
          </div>
          <div>
            <div className="text-sm font-bold mb-2">Specialties</div>
            <div className="flex flex-wrap gap-2">
              {SPECIALTY_OPTIONS.map(opt => (
                <button
                  key={opt.id}
                  onClick={() => toggleSpecialty(opt.id)}
                  disabled={saving || loadFailed}
                  className={`text-xs px-3 min-h-11 rounded-full border font-semibold transition-all ${
                    specialties.includes(opt.id)
                      ? "bg-primary/20 border-primary/60 text-primary"
                      : "bg-muted/50 border-border text-muted-foreground hover:border-primary/40"
                  }`}
                >{opt.label}</button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground mt-2 leading-relaxed">
              Requesters can filter helpers by specialty. Select all that apply.
            </p>
          </div>
          <Button className="w-full" onClick={handleSave} disabled={saving || loadFailed}>
            {saving ? "Saving…" : loadFailed ? "Couldn't load settings — reload to retry" : "Save Helper Settings"}
          </Button>
        </div>
      )}
    </ModalShell>
  );
}

function PayoutSetupDialog({ onClose, userId, isHelper }: { onClose: () => void; userId: number; isHelper: boolean }) {
  const [status, setStatus] = useState<{
    connected: boolean; chargesEnabled?: boolean; payoutsEnabled?: boolean; detailsSubmitted?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [onboarding, setOnboarding] = useState(false);

  useEffect(() => {
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/stripe/connect/status/${userId}`, { headers: authHeaders() })
      .then(r => r.json()).then(setStatus).finally(() => setLoading(false));
  }, [userId]);

  const handleSetupPayouts = async () => {
    setOnboarding(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/stripe/connect/onboard`, {
        method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ userId }),
      });
      if (!res.ok) {
        const err = await res.json() as { setup?: string };
        toast({ title: err.setup ?? "Stripe not configured by admin", variant: "destructive" });
        return;
      }
      const data = await res.json() as { url: string };
      window.open(data.url, "_blank", "noopener noreferrer");
    } catch {
      toast({ title: "Could not start Stripe setup — please try again", variant: "destructive" });
    } finally { setOnboarding(false); }
  };

  return (
    <ModalShell title="Payout Setup" icon={CreditCard} onClose={onClose}>
      {loading ? (
        <div className="flex justify-center py-8">
          <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
        </div>
      ) : !isHelper ? (
        <div className="bg-muted/50 border border-border rounded-xl p-4 text-center">
          <Info className="w-7 h-7 mx-auto mb-2 text-muted-foreground" />
          <div className="font-bold text-sm">Enable Helper Mode First</div>
          <div className="text-xs text-muted-foreground mt-1">Toggle Helper Mode on to start receiving jobs and set up payouts.</div>
        </div>
      ) : status?.payoutsEnabled ? (
        <div className="bg-green-500/10 border border-green-500/30 rounded-xl p-4 flex items-center gap-3">
          <CheckCircle2 className="w-6 h-6 text-green-500" />
          <div>
            <div className="font-black text-green-400">Payouts Active</div>
            <div className="text-xs text-muted-foreground mt-0.5">Money you have received transfers directly to your bank account via Stripe.</div>
          </div>
        </div>
      ) : status?.connected ? (
        <div className="space-y-3">
          <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-xl p-4">
            <div className="font-black text-yellow-400 mb-1">Almost there</div>
            <div className="text-xs text-muted-foreground mb-2">Your Stripe account needs more information before payouts can be enabled.</div>
            {[
              { label: "Account connected", done: true },
              { label: "Details submitted", done: status.detailsSubmitted },
              { label: "Payouts enabled", done: status.payoutsEnabled },
            ].map(item => (
              <div key={item.label} className="flex items-center gap-2 text-xs mt-1">
                {item.done ? <CheckCircle2 className="w-3.5 h-3.5 text-green-500" /> : <Clock className="w-3.5 h-3.5 text-muted-foreground" />}
                <span className={item.done ? "text-green-400" : "text-muted-foreground"}>{item.label}</span>
              </div>
            ))}
          </div>
          <Button className="w-full" onClick={handleSetupPayouts} disabled={onboarding}>
            {onboarding ? "Opening Stripe…" : "Complete Setup on Stripe"}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="bg-primary/10 border border-primary/30 rounded-xl p-4">
            <div className="font-black text-primary mb-1">Set Up Real Payments</div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Connect your bank account via Stripe to receive real payments from immediate-pay jobs and Niakofa contributions.
            </p>
          </div>
          <div className="space-y-2">
            {["Takes ~5 minutes to complete", "Powered by Stripe — bank-level security",
              "Payouts directly to your bank account", "No upfront fees from Niakofa"].map(item => (
              <div key={item} className="flex items-center gap-2 text-xs text-muted-foreground">
                <CheckCircle2 className="w-3.5 h-3.5 text-primary" /><span>{item}</span>
              </div>
            ))}
          </div>
          <Button className="w-full h-12 font-black" onClick={handleSetupPayouts} disabled={onboarding}>
            {onboarding
              ? <span className="flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Opening Stripe…</span>
              : "Set Up Payouts via Stripe"
            }
          </Button>
          <p className="text-[10px] text-muted-foreground text-center">Requires STRIPE_SECRET_KEY to be configured by the app administrator.</p>
        </div>
      )}
    </ModalShell>
  );
}

// ── Civic Resources Types ────────────────────────────────────────────────────

const CATEGORY_LABELS: Record<string, string> = {
  social_services: "Social Services",
  shelter: "Shelter",
  food: "Food",
  medical: "Medical",
  housing: "Housing",
};

// ── Accessibility Card ─────────────────────────────────────────────────────
// Lets users override the OS "Reduce Motion" setting for bird animations.
// Many iOS users have "Reduce Motion" enabled for system UI (stops parallax
// and transition animations), but still want to see the Sankofa bird's
// Phase 3 flight effects. This toggle writes to localStorage and to the
// html[data-bird-anim="enabled"] attribute that gates the CSS suppression block.
function AccessibilityCard() {
  const { animEnabled, toggleAnim } = useAnimationPreference();
  // Detect OS Reduce Motion in real time so the description stays accurate
  // even if the user changes the system setting while the page is open.
  const osReducedMotion = useOsReducedMotion();

  // Build a contextual description so the toggle's purpose is always clear.
  let description: string;
  if (animEnabled) {
    description = "Full animations enabled — tap to respect your OS Reduce Motion setting";
  } else if (osReducedMotion) {
    description =
      "Your OS Reduce Motion is on — bird animations are suppressed. Tap to override and show full animations.";
  } else {
    description =
      "Animations are active (your OS Reduce Motion is off). This toggle only matters when OS Reduce Motion is enabled.";
  }

  return (
    <div className="bg-card border border-border rounded-2xl overflow-hidden">
      <div className="p-4 border-b border-border">
        <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
          <Eye className="w-4 h-4 text-primary" /> Accessibility
        </div>
        <p className="text-xs text-muted-foreground mt-1">Motion and animation preferences</p>
      </div>
      <div className="divide-y divide-border">
        <div className="flex items-center justify-between gap-4 p-4">
          <div className="flex-1 min-w-0">
            <div className="text-sm font-semibold">Bird flight animations</div>
            <div className="text-xs text-muted-foreground mt-0.5">{description}</div>
          </div>
          <Switch
            checked={animEnabled}
            onCheckedChange={toggleAnim}
            aria-label="Enable bird flight animations regardless of OS Reduce Motion setting"
          />
        </div>
      </div>
    </div>
  );
}

// ── Recent Helpers Section ─────────────────────────────────────────────────

interface CompletedRequest {
  id: number;
  title: string;
  helper_id: number | null;
  helper_name: string | null;
  helper_avatar?: string | null;
  completed_at: string | null;
  category: string;
}

function RecentHelpersSection({
  transactions,
  onNavigate,
}: {
  transactions: Transaction[];
  onNavigate: (path: string) => void;
}) {
  const translate = useBasics();
  const [helpers, setHelpers] = useState<CompletedRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const { currentUser } = useAppContext();
  const userId = currentUser?.id;
  // hasLoadedRef: spinner only shows on the very first load (no data yet).
  // Subsequent re-fetches (userId stable, component remounts) run silently
  // in the background without blanking the existing list — prevents flash-empty.
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    if (!userId) return;
    // Only show spinner if we've never loaded data for this user yet
    if (!hasLoadedRef.current) setLoading(true);
    const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
    fetch(`${base}/api/requests?requester_id=${userId}&status=completed&limit=6`, {
      headers: authHeaders(),
    })
      .then(r => (r.ok ? r.json() : []))
      .then((rows: CompletedRequest[]) => {
        // Deduplicate by helper_id, only include rows where a helper completed the job
        const seen = new Set<number>();
        const unique: CompletedRequest[] = [];
        for (const r of rows) {
          if (r.helper_id && !seen.has(r.helper_id)) {
            seen.add(r.helper_id);
            unique.push(r);
          }
        }
        setHelpers(unique.slice(0, 5));
        hasLoadedRef.current = true;
      })
      .catch((error: unknown) => {
        reportClientSideEffectFailure("pages.profile.helpers")(error);
        // Network blip: keep whatever we already had visible rather than
        // flashing to an empty list. helpers starts as [] so on a genuine
        // first-load failure the section just shows the empty state, same as
        // before — nothing disappears that was previously rendered.
      })
      .finally(() => setLoading(false));
  }, [userId]);

  // Count of "helped me" transactions (pledge_received = pay-it-forward chain coming back)
  const helpReceived = transactions.filter(t => t.type === "pledge_received").length;

  return (
    <div className="bg-card border border-border rounded-2xl p-4">
      <h3 className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
        <Users className="w-3.5 h-3.5" /> {translate(k("Helpers Who’ve Helped You"))}
      </h3>

      {loading && (
        <div className="flex items-center justify-center py-4 gap-2 text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span className="text-xs">{translate(k("Loading…"))}</span>
        </div>
      )}

      {!loading && helpers.length === 0 && (
        <div className="bg-muted/40 border border-border/60 rounded-xl p-4 text-center">
          <Heart className="w-6 h-6 mx-auto mb-2 text-primary" />
          <div className="font-bold text-sm">{translate(k("No completed requests yet"))}</div>
          <div className="text-xs text-muted-foreground mt-1 leading-relaxed">
            {translate(k("Helpers who complete your requests will appear here."))}
          </div>
        </div>
      )}

      {!loading && helpers.length > 0 && (
        <div className="space-y-2">
          {helpers.map(r => (
            <button
              key={r.id}
              onClick={() => r.helper_id && onNavigate(`/helper/${r.helper_id}`)}
              className="w-full flex items-center gap-3 p-2.5 rounded-xl bg-muted/30 hover:bg-muted/60 border border-border/50 hover:border-primary/30 transition-all text-left group"
            >
              <div className="w-9 h-9 rounded-full bg-muted border border-border flex items-center justify-center shrink-0 overflow-hidden">
                {r.helper_avatar ? (
                    <img src={r.helper_avatar} alt={r.helper_name ?? translate(k("Helper"))} className="w-full h-full object-cover" />
                ) : (
                  <span className="text-xs font-black text-muted-foreground">
                    {r.helper_name?.[0] ?? "?"}
                  </span>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-bold text-sm truncate group-hover:text-primary transition-colors">
                  {r.helper_name ?? translate(k("Anonymous Helper"))}
                </div>
                <div className="text-[10px] text-muted-foreground truncate capitalize">
                  {r.category.replace(/_/g, " ")} · {r.completed_at ? fmtDate(r.completed_at, translate) : translate(k("Completed"))}
                </div>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary transition-colors shrink-0" />
            </button>
          ))}
          {helpReceived > 0 && (
            <div className="text-[10px] text-muted-foreground text-center pt-1">
              {helpReceived === 1
                ? translate(k("You’ve received help once through Niakofa"))
                : translate(k("You’ve received help {{count}} times through Niakofa"), { count: helpReceived })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Main Component ─────────────────────────────────────────────────────────

function AccountDetailsCard({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const [name, setName] = useState(user.name);
  const [username, setUsername] = useState(user.username ?? "");
  const [city, setCity] = useState(user.city ?? "");
  const [neighborhood, setNeighborhood] = useState(user.neighborhood ?? "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setName(user.name);
    setUsername(user.username ?? "");
    setCity(user.city ?? "");
    setNeighborhood(user.neighborhood ?? "");
  }, [user]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/users/${user.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          name: name.trim(),
          username: username.trim().replace(/^@/, ""),
          city: city.trim(),
          neighborhood: neighborhood.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setNotice(data.error ?? "Could not save your account details.");
        return;
      }
      const check = await fetch(`${base}/api/users/handle/${encodeURIComponent(data.username)}`, { headers: authHeaders() });
      const linked = check.ok ? await check.json() : null;
      setNotice(linked?.id === user.id
        ? `@${data.username} is linked to this Niakofa account.`
        : "Saved, but that username does not resolve to this account.");
      onSaved(data);
      toast({ title: "Account details saved" });
    } catch {
      setNotice("Could not save your account details.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="nia-profile__account-details space-y-3 p-4" data-testid="form-account-details">
      <div>
        <h3 className="text-sm font-black">Account details</h3>
        <p className="mt-1 text-xs text-muted-foreground">Name, @username, and place are saved on your account. Cards and payouts stay in Billing.</p>
      </div>
      <label className="block text-xs font-bold">Name
        <input value={name} onChange={(event) => setName(event.target.value)} required className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" data-testid="input-account-name" />
      </label>
      <label className="block text-xs font-bold">Username
        <input value={username} onChange={(event) => setUsername(event.target.value)} required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" placeholder="yourname" data-testid="input-account-username" />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs font-bold">City
          <input value={city} onChange={(event) => setCity(event.target.value)} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <label className="block text-xs font-bold">Neighborhood
          <input value={neighborhood} onChange={(event) => setNeighborhood(event.target.value)} className="mt-1 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm" />
        </label>
      </div>
      {notice && <p className="text-xs text-muted-foreground" role="status">{notice}</p>}
      <Button type="submit" disabled={saving} className="w-full">{saving ? "Saving…" : "Save account details"}</Button>
    </form>
  );
}

export default function ProfileScreen() {
  const translate = useBasics();
  const [, setLocation] = useLocation();
  const { currentUser, setCurrentUser, helperModeActive, setHelperModeActive, myLocation, logout } = useAppContext();
  const suppressed = useIsAnimationSuppressed();
  const [tab, setTab] = useState<ProfileTab>("overview");
  const [communitySearch, setCommunitySearch] = useState("");

  // Settings dialog state
  const [openDialog, setOpenDialog] = useState<string | null>(null);
  const [showReportModal, setShowReportModal] = useState(false);
  const [isVerifyingIdentity, setIsVerifyingIdentity] = useState(false);
  const [isStartingBackgroundCheck, setIsStartingBackgroundCheck] = useState(false);
  const [backgroundCheckInvitationUrl, setBackgroundCheckInvitationUrl] = useState<string | null>(null);
  const [backgroundCheckStatusOverride, setBackgroundCheckStatusOverride] = useState<string | null>(null);
  const userId = currentUser?.id;
  usePoolHistoryRefresh(userId);

  const startIdentityVerification = useCallback(async () => {
    if (!userId) return;
    setIsVerifyingIdentity(true);
    try {
      const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
      const res = await fetch(`${base}/api/verification/identity/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ user_id: userId }),
      });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        toast({ title: data.error ?? "Verification unavailable", variant: "destructive" });
      }
    } catch {
      toast({ title: "Verification failed — please try again", variant: "destructive" });
    } finally {
      setIsVerifyingIdentity(false);
    }
  }, [userId]);

  const startBackgroundCheckFromProfile = useCallback(async () => {
    if (!userId) return;
    setIsStartingBackgroundCheck(true);
    try {
      const result = await startBackgroundCheck();
      if (result.status) setBackgroundCheckStatusOverride(result.status);
      setBackgroundCheckInvitationUrl(result.invitationUrl ?? null);
      toast({ title: "Background check", description: result.message });
    } catch (err) {
      toast({
        title: err instanceof Error ? err.message : "Could not start background check",
        variant: "destructive",
      });
    } finally {
      setIsStartingBackgroundCheck(false);
    }
  }, [userId]);

  const { data: transactions = [], isLoading: txLoading, isError: txError, refetch: refetchTransactions } = useGetUserTransactions(userId ?? 0, {
    query: { enabled: !!userId, queryKey: getGetUserTransactionsQueryKey(userId ?? 0), staleTime: 30000 }
  });

  // Running repayment balance widget — same hook wallet.tsx uses to compute
  // per-request outstanding (pledge_amount - pledge_paid); aggregated here
  // into one overall "$X of $Y repaid" figure.
  const { data: outstandingPledgeRequests = [] } = useGetUserOutstandingPledges(userId ?? 0, {
    query: { enabled: !!userId, queryKey: getGetUserOutstandingPledgesQueryKey(userId ?? 0), staleTime: 30000 }
  });
  const outstandingPledgeTotals = (() => {
    const pledgedTotal = outstandingPledgeRequests.reduce((sum, r) => sum + (r.pledge_amount ?? 0), 0);
    const paidTotal = outstandingPledgeRequests.reduce((sum, r) => sum + (r.pledge_paid ?? 0), 0);
    const pct = pledgedTotal > 0 ? Math.min(100, Math.round((paidTotal / pledgedTotal) * 100)) : 0;
    return { pledgedTotal, paidTotal, pct };
  })();

  const { data: civicData, loading: civicLoading, hasLocation: hasCivicLocation } = useCivicResources(myLocation);

  // Avatar upload
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);

  const handleAvatarClick = () => avatarInputRef.current?.click();

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentUser) return;
    const reader = new FileReader();
    reader.onloadend = async () => {
      const dataUrl = reader.result as string;
      setAvatarPreview(dataUrl);
      setAvatarUploading(true);
      try {
        const base = (import.meta.env.BASE_URL ?? "/").replace(/\/$/, "");
        const res = await fetch(`${base}/api/users/${currentUser.id}/avatar`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({ dataUrl }),
        });
        if (res.ok) {
          toast({ title: "Profile photo updated" });
        } else {
          setAvatarPreview(null);
          toast({ title: "Photo upload failed", variant: "destructive" });
        }
      } catch {
        setAvatarPreview(null);
        toast({ title: "Photo upload failed", variant: "destructive" });
      } finally {
        setAvatarUploading(false);
      }
    };
    reader.readAsDataURL(file);
  };

  if (!currentUser) return null;

  const wallet = currentUser.benevolence_wallet ?? 0;
  const goodwill = currentUser.goodwill_score ?? 0;

  const closeDialog = () => setOpenDialog(null);

  return (
    <CommunitySocialShell
      active="profile"
      onNavigate={(key: CommunityNavKey) => setLocation(key === "home" ? "/community" : `/community/${key}`)}
      onRoute={setLocation}
      onCreate={() => setLocation("/community/moments?composer=1")}
      onSearch={setCommunitySearch}
      searchValue={communitySearch}
    >
      <div className="nia-profile nia-profile--embedded flex flex-col">
      <div className="nia-profile__container flex-1 w-full px-4 py-4 space-y-4">
        <nav className="nia-profile__tabs flex gap-2" aria-label={translate(k("Profile sections"))}>
          {(["overview", "history", "settings"] as ProfileTab[]).map(t => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              aria-current={tab === t ? "page" : undefined}
              className={`flex-1 flex items-center justify-center px-3 py-2.5 text-xs font-black uppercase tracking-wider transition-all active:scale-[0.98] ${
                tab === t
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/80 text-muted-foreground border border-border/60 hover:text-foreground hover:bg-muted"
              }`}
            >
              {translate(t === "overview" ? k("Overview") : t === "history" ? k("History") : k("Settings"))}
            </button>
          ))}
        </nav>

        {/* ── OVERVIEW TAB ── */}
        {tab === "overview" && (
          <>
            <div className="nia-profile__hero flex items-center gap-4 p-5 pb-8">
              <RiverPatternBand className="nk-river-pattern-band nk-river-pattern-band--profile-hero" />
              <div className="relative">
                <button onClick={handleAvatarClick} className="relative group rounded-full" title={translate(k("Change profile photo"))} aria-label={translate(k("Change profile photo"))}>
                  <div className="nia-profile__avatar w-20 h-20 rounded-full border-4 flex items-center justify-center overflow-hidden">
                    {avatarPreview || currentUser.avatar_url
                      ? <img src={avatarPreview ?? currentUser.avatar_url!} alt={currentUser.name} className="w-full h-full object-cover" />
                      : <span className="text-2xl font-bold" aria-hidden="true">{currentUser.name.trim().charAt(0).toUpperCase()}</span>
                    }
                  </div>
                  <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 rounded-full transition-all flex items-center justify-center">
                    {avatarUploading
                      ? <Loader2 className="w-5 h-5 text-white animate-spin opacity-0 group-hover:opacity-100" />
                      : <Camera className="w-5 h-5 text-white opacity-0 group-hover:opacity-100 transition-all drop-shadow-lg" />
                    }
                  </div>
                </button>
                {helperModeActive && (
                  <div className="absolute -top-1 -right-1 w-5 h-5 bg-green-500 rounded-full border-2 border-background flex items-center justify-center pointer-events-none">
                    <div className={`w-2 h-2 bg-white rounded-full${suppressed ? "" : " animate-pulse"}`} />
                  </div>
                )}
                <input
                  ref={avatarInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden sr-only"
                  onChange={handleAvatarChange}
                />
              </div>
              <div>
                <div className="nia-profile__eyebrow mb-1">{translate(k("A member of Niakofa"))}</div>
                <h2 className="nia-profile__identity text-2xl font-black tracking-tight" data-testid="text-profile-name">{currentUser.name}</h2>
                <p className="text-sm font-bold text-primary" data-testid="text-profile-username">{currentUser.username ? `@${currentUser.username}` : translate(k("Set your @username"))}</p>
                {/* Account labels (spec 2027-01-02): the kind line is the
                    identity line — plain text, never a badge — followed
                    by role badges and earned markers from the server's
                    one source of truth (session payload). */}
                <AccountKindLine labels={(currentUser as User & { account_labels?: AccountLabelsData }).account_labels} className="text-sm font-bold" />
                <AccountLabelBadges labels={(currentUser as User & { account_labels?: AccountLabelsData }).account_labels} className="flex flex-wrap gap-1.5 mt-1" />
                <p className="text-muted-foreground flex items-center gap-1 text-sm">
                  {(currentUser.neighborhood || currentUser.city) && <MapPin className="w-3.5 h-3.5" />}
                  {currentUser.neighborhood || currentUser.city || translate(k("Community member"))}
                </p>
                <div className="flex items-center flex-wrap gap-1.5 mt-1">
                  <TrustTierBadge
                    trustScore={currentUser.trust_score ?? 0}
                    helpCount={currentUser.help_count ?? 0}
                    size="sm"
                  />
                </div>
              </div>
            </div>

            {/* Stats */}
            <div className={`grid gap-3 ${isLaunchFeatureEnabled("rewards") ? "grid-cols-3" : "grid-cols-1"}`} aria-label={translate(k("Your Community activity"))}>
              {isLaunchFeatureEnabled("rewards") && <div className="nia-profile__stat p-4 flex flex-col items-center text-center">
                <Shield className="w-4 h-4 text-blue-500 mb-1.5" />
                <div className="nia-profile__stat-value text-xl font-black" data-testid="text-profile-trust">{currentUser.trust_score != null ? `${currentUser.trust_score.toFixed(0)}%` : "—"}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Trust</div>
              </div>}
              <div className="nia-profile__stat p-4 flex flex-col items-center text-center">
                <Heart className="w-4 h-4 text-primary mb-1.5" />
                <div className="nia-profile__stat-value text-xl font-black" data-testid="text-profile-help-count">{currentUser.help_count}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">{translate(k("Helped"))}</div>
              </div>
              {isLaunchFeatureEnabled("rewards") && <div className="nia-profile__stat p-4 flex flex-col items-center text-center">
                <Star className="w-4 h-4 text-amber-500 mb-1.5" />
                <div className="nia-profile__stat-value text-xl font-black" data-testid="text-profile-goodwill">{goodwill}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Goodwill</div>
              </div>}
            </div>

            <section
              className="nia-profile__appearance space-y-3 rounded-2xl border border-border bg-card p-4"
              aria-labelledby="profile-overview-appearance-heading"
              data-testid="profile-appearance"
            >
              <h3 id="profile-overview-appearance-heading" className="flex items-center gap-2 text-sm font-black">
                <Settings className="w-4 h-4 text-muted-foreground" />
                {translate(k("Appearance"))}
              </h3>
              <ColorModeSwitch ariaLabel={translate(k("Profile color mode"))} />
            </section>

            <AccountDetailsCard user={currentUser} onSaved={setCurrentUser} />

            <button
              onClick={() => setLocation("/wallet")}
              className="w-full bg-card border border-border rounded-2xl p-4 flex items-center justify-between"
              data-testid="link-profile-billing"
            >
              <div className="text-left">
                <div className="text-xs font-black uppercase tracking-wider text-muted-foreground">{translate(k("Billing"))}</div>
                <div className="font-black">{translate(k("Wallet ${{amount}}"), { amount: wallet.toFixed(2) })}</div>
                <div className="text-xs text-muted-foreground">{translate(k("Payouts and repayment stay on the wallet. Card numbers are not stored here."))}</div>
              </div>
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </button>

            {isLaunchFeatureEnabled("familyLegacy") && (
            <section aria-labelledby="profile-heritage-heading">
              <div className="flex items-end justify-between mb-2">
                <div>
                  <div className="nia-profile__eyebrow">Beyond the profile</div>
                  <h3 id="profile-heritage-heading" className="text-lg font-bold tracking-tight">Family &amp; Legacy</h3>
                </div>
                <span className="text-xs text-muted-foreground">Keep what matters close</span>
              </div>
              <div className="nia-profile__heritage">
                <button className="nia-profile__heritage-link" onClick={() => setLocation("/diaspora/family")} data-testid="link-profile-family">
                  <span className="nia-profile__heritage-mark"><Users className="w-5 h-5" /></span>
                  <span className="flex-1">
                    <span className="block font-bold">Family</span>
                    <span className="block mt-1 text-xs text-muted-foreground">Your family spaces and connections</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
                <button className="nia-profile__heritage-link" onClick={() => setLocation("/diaspora/timeline")} data-testid="link-profile-legacy">
                  <span className="nia-profile__heritage-mark"><BookOpen className="w-5 h-5" /></span>
                  <span className="flex-1">
                    <span className="block font-bold">Legacy</span>
                    <span className="block mt-1 text-xs text-muted-foreground">Stories and moments across generations</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
            </section>
            )}

            <section aria-label="Explore Community" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                className="nia-profile__heritage-link"
                onClick={() => setLocation("/")}
                data-testid="link-profile-map"
              >
                <span className="nia-profile__heritage-mark" style={{ color: "var(--profile-orange)", background: "color-mix(in srgb, var(--profile-orange) 11%, transparent)" }}>
                  <MapIcon className="w-5 h-5" />
                </span>
                <span className="flex-1">
                  <span className="block font-bold">Map</span>
                  <span className="block mt-1 text-xs text-muted-foreground">See neighbors and requests near you</span>
                </span>
                <ChevronRight className="w-4 h-4 text-muted-foreground" />
              </button>
              <button
                className="nia-profile__heritage-link"
                onClick={() => setLocation("/community/moments")}
                data-testid="link-profile-moments"
              >
                <span className="nia-profile__heritage-mark" style={{ color: "var(--profile-pink)", background: "color-mix(in srgb, var(--profile-pink) 11%, transparent)" }}>
                  <Camera className="w-5 h-5" />
                </span>
                <span className="flex-1">
                  <span className="block font-bold">Moments</span>
                  <span className="block mt-1 text-xs text-muted-foreground">Visit community stories and Sparks</span>
                </span>
                <ChevronRight className="w-4 h-4 text-muted-foreground" />
              </button>
              <button
                className="nia-profile__heritage-link"
                onClick={() => setLocation(`/community/creators/${currentUser.id}?view=archive`)}
                data-testid="link-profile-moment-archive"
              >
                <span className="nia-profile__heritage-mark" style={{ color: "var(--profile-pink)", background: "color-mix(in srgb, var(--profile-pink) 11%, transparent)" }}>
                  <Archive className="w-5 h-5" />
                </span>
                <span className="flex-1">
                  <span className="block font-bold">My Moments Archive</span>
                  <span className="block mt-1 text-xs text-muted-foreground">Private copies only you can browse</span>
                </span>
                <ChevronRight className="w-4 h-4 text-muted-foreground" />
              </button>
              <button
                className="nia-profile__heritage-link"
                onClick={() => setLocation("/community/exchange")}
                data-testid="link-profile-exchange"
              >
                <span className="nia-profile__heritage-mark" style={{ color: "var(--profile-orange)", background: "color-mix(in srgb, var(--profile-orange) 11%, transparent)" }}>
                  <Gift className="w-5 h-5" />
                </span>
                <span className="flex-1">
                  <span className="block font-bold">Exchange</span>
                  <span className="block mt-1 text-xs text-muted-foreground">Offers, needs and local exchange</span>
                </span>
                <ChevronRight className="w-4 h-4 text-muted-foreground" />
              </button>
            </section>

            {/* Achievement Badges — §3.3.1 Gamification */}
            {(() => {
              const hc = currentUser.help_count ?? 0;
              const ts = currentUser.trust_score ?? 0;
              const gs = currentUser.goodwill_score ?? 0;
              const earned = [
                hc >= 1   && { id: "first",    label: "First Help",       desc: "Completed your first request" },
                hc >= 5   && { id: "five",     label: "5 Helped",         desc: "Helped 5 neighbors" },
                hc >= 25  && { id: "pillar",   label: "Community Pillar", desc: "25 completed requests" },
                hc >= 100 && { id: "legend",   label: "Legend",           desc: "100 requests fulfilled" },
                ts >= 80  && { id: "trusted",  label: "Trusted",          desc: "Trust score above 80%" },
                ts >= 95  && { id: "guardian", label: "Guardian",         desc: "Trust score above 95%" },
                gs >= 10  && { id: "goodwill", label: "Goodwill Hero",    desc: "10+ goodwill points earned" },
                currentUser.is_helper && { id: "helper", label: "Helper",  desc: "Registered community helper" },
              ].filter(Boolean) as { id: string; label: string; desc: string }[];
              if (!isLaunchFeatureEnabled("rewards") || earned.length === 0) return null;
              return (
                <div className="bg-card border border-border rounded-2xl p-4">
                  <h3 className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
                    <Star className="w-3.5 h-3.5 text-yellow-400" /> Achievements
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {earned.map(b => (
                      <div
                        key={b.id}
                        title={b.desc}
                        className="flex items-center gap-1.5 bg-primary/10 border border-primary/20 rounded-full px-3 py-1.5 cursor-default"
                      >
                        <Star className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                        <span className="text-xs font-bold">{b.label}</span>
                      </div>
                    ))}
                  </div>
                  {earned.length < 4 && (
                    <p className="text-[10px] text-muted-foreground mt-3">Keep helping to unlock more achievements</p>
                  )}
                </div>
              );
            })()}

            {/* Dashboard — mobile's entry point to the distinct Dashboard page
                (desktop reaches it directly via the sidebar) */}
            <button
              onClick={() => setLocation("/dashboard")}
              className="w-full bg-card border border-border rounded-2xl p-4 flex items-center justify-between hover:border-primary/40 transition-colors"
            >
              <div className="flex items-center gap-3">
                <LayoutDashboard className="w-5 h-5 text-primary" />
                <div className="text-left">
                  <div className="font-black text-sm">My Dashboard</div>
                  <div className="text-xs text-muted-foreground">Stats, quick access & recent activity</div>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-muted-foreground" />
            </button>

            {/* Wallet Summary */}
            <button
              onClick={() => setLocation("/wallet")}
              className="w-full bg-gradient-to-r from-primary/20 to-primary/5 border border-primary/30 rounded-2xl p-4 flex items-center justify-between"
            >
              <div className="flex items-center gap-3">
                <Wallet className="w-5 h-5 text-primary" />
                <div className="text-left">
                  <div className="font-black">Benevolence Wallet</div>
                  <div className="text-2xl font-black text-primary">${wallet.toFixed(2)}</div>
                </div>
              </div>
              <div className="flex items-center gap-2 text-muted-foreground">
                <span className="text-sm">View</span>
                <ChevronRight className="w-4 h-4" />
              </div>
            </button>

            {/* Running Repayment Balance — same outstanding-pledges hook wallet.tsx
                uses, aggregated into one "$X of $Y repaid" line so a user can see
                their overall standing without opening the wallet page. */}
            {outstandingPledgeTotals.pledgedTotal > 0 && (
              <button
                onClick={() => setLocation("/wallet")}
                className="w-full bg-card border border-border rounded-2xl p-4 space-y-2 text-left"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <DollarSign className="w-3.5 h-3.5 text-primary" /> Pledge Repayment
                  </span>
                  <span className="text-[10px] font-black text-muted-foreground">
                    {outstandingPledgeTotals.pct}%
                  </span>
                </div>
                <div className="w-full h-2 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary rounded-full transition-all"
                    style={{ width: `${outstandingPledgeTotals.pct}%` }}
                  />
                </div>
                <div className="text-sm">
                  <span className="font-black text-primary">${outstandingPledgeTotals.paidTotal.toFixed(2)}</span>
                  <span className="text-muted-foreground"> of ${outstandingPledgeTotals.pledgedTotal.toFixed(2)} repaid</span>
                </div>
              </button>
            )}

            {/* Helper Performance Dashboard — §3.1.3, §4.7 */}
            {currentUser.is_helper && (
              <div className="bg-card border border-border rounded-2xl p-4">
                <h3 className="text-xs font-black uppercase tracking-widest text-muted-foreground mb-3 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-primary" /> Helper Performance
                </h3>

                {/* Anchor Helper badge — 50+ helps, 97%+ trust score */}
                {isLaunchFeatureEnabled("rewards") && (currentUser.help_count ?? 0) >= 50 && (currentUser.trust_score ?? 0) >= 97 && (
                  <div className="mb-3 flex items-center gap-2 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                    <Anchor className="w-5 h-5 text-amber-500" aria-hidden="true" />
                    <div className="flex-1">
                      <div className="text-xs font-black text-amber-400">Anchor Helper</div>
                      <div className="text-[10px] text-muted-foreground">Elite community pillar · Mentor status</div>
                    </div>
                    <Award className="w-3.5 h-3.5 text-amber-400" />
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="bg-muted/40 rounded-xl p-3 text-center">
                    <div className="text-xl font-black">{currentUser.help_count ?? 0}</div>
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Completed</div>
                  </div>
                  {isLaunchFeatureEnabled("rewards") && <div className="bg-muted/40 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-primary">{(currentUser.trust_score ?? 0).toFixed(0)}%</div>
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Trust Score</div>
                  </div>}
                  {isLaunchFeatureEnabled("rewards") && <div className="bg-muted/40 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-yellow-400">{currentUser.goodwill_score ?? 0}</div>
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Goodwill Pts</div>
                  </div>}
                  <div className="bg-muted/40 rounded-xl p-3 text-center">
                    <div className="text-xl font-black text-green-400">${(currentUser.benevolence_wallet ?? 0).toFixed(0)}</div>
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mt-0.5">Earned</div>
                  </div>
                </div>
                {/* Trust tier progress */}
                {isLaunchFeatureEnabled("rewards") && (() => {
                  const hc = currentUser.help_count ?? 0;
                  const milestones = [5, 25, 100, 250];
                  const next = milestones.find(m => m > hc);
                  const prev = milestones.filter(m => m <= hc).at(-1) ?? 0;
                  if (!next) return <p className="text-[10px] text-primary font-bold mt-3 text-center">Highest helper milestone reached</p>;
                  const pct = Math.round(((hc - prev) / (next - prev)) * 100);
                  return (
                    <div className="mt-3">
                      <div className="flex justify-between text-[10px] text-muted-foreground mb-1">
                        <span>{hc} helps completed</span>
                        <span>{next - hc} more to next milestone</span>
                      </div>
                      <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                        <div className="h-full bg-primary rounded-full transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            {/* Helper Mode */}
            {/* Bug fixed: this toggle used to render unconditionally for every
                user, regardless of helper_status. The server has always
                required helper_status === "approved" to accept "active: true"
                (PATCH /users/:id/helper-mode) — going through the helper
                application + admin review first is by design, not optional.
                Anyone who hadn't been through that (the vast majority of new
                users, since helper_status defaults to "offline") saw a
                toggle that would always be rejected, with no indication why.
                Now the card itself reflects the real state instead of
                offering a control that's guaranteed to fail. */}
            {currentUser.helper_status === "approved" ? (
              <div className="bg-card border border-border rounded-2xl p-4 flex items-center justify-between">
                <div>
                  <div className="font-bold flex items-center gap-2">
                    Helper Mode
                    {helperModeActive && <span className={`w-2 h-2 rounded-full bg-green-500${suppressed ? "" : " animate-pulse"}`} />}
                  </div>
                  <p className="text-sm text-muted-foreground">Receive nearby help requests</p>
                </div>
                <Switch
                  checked={helperModeActive}
                  onCheckedChange={setHelperModeActive}
                  className="data-[state=checked]:bg-green-500 scale-125"
                />
              </div>
            ) : currentUser.helper_status === "pending" ? (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="font-bold flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  Helper Application Under Review
                </div>
                <p className="text-sm text-muted-foreground mt-1">
                  We'll notify you as soon as it's approved — then you can go online and start
                  receiving nearby help requests.
                </p>
              </div>
            ) : (
              <div className="bg-card border border-border rounded-2xl p-4">
                <div className="font-bold">Become a Helper</div>
                <p className="text-sm text-muted-foreground mt-1 mb-3">
                  Apply to start receiving nearby help requests — helping is voluntary and
                  unpaid, and a quick approval step comes first so requesters and other helpers can trust who they're working with.
                </p>
                <Button onClick={() => setLocation("/helper-onboarding")} className="w-full">
                  Apply to Become a Helper
                </Button>
              </div>
            )}

            {/* Recent Helpers — derived from transaction history */}
            <RecentHelpersSection transactions={transactions} onNavigate={setLocation} />

            <div className="bg-card/50 border border-border/50 rounded-2xl p-4">
              <p className="text-xs text-muted-foreground leading-relaxed text-center">
                This isn't charity — it's neighbors helping neighbors. Help when you can. Ask when you need. Make a Pay It Forward pledge only if you choose to.
              </p>
            </div>
          </>
        )}

        {/* ── HISTORY TAB — real transactions ── */}
        {tab === "history" && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground font-bold uppercase tracking-widest">
              <Clock className="w-3.5 h-3.5" /> {translate(k("Your Timeline"))}
            </div>

            {txLoading && (
              <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
                <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                <span className="text-sm">{translate(k("Loading history…"))}</span>
              </div>
            )}

            {txError && (
              <div role="alert" className="nia-profile__panel px-5 py-8 text-center">
                <AlertCircle className="w-6 h-6 mx-auto mb-2 text-destructive" />
                <p className="font-semibold text-sm">{translate(k("Your activity could not be loaded."))}</p>
                <button onClick={() => void refetchTransactions()} className="mt-3 text-sm font-bold text-primary underline underline-offset-4">
                  {translate(k("Try again"))}
                </button>
              </div>
            )}

            {!txLoading && !txError && transactions.length === 0 && (
              <div className="text-center py-12 text-muted-foreground">
                <Heart className="w-8 h-8 mx-auto mb-3 text-primary/30" />
                <div className="font-bold text-sm">{translate(k("No activity yet"))}</div>
                <div className="text-xs mt-1">{translate(k("Complete a job or make a pledge to see it here"))}</div>
              </div>
            )}

            {transactions.map(tx => {
              const isPoolRefund = tx.type === "pool_contribution" && tx.metadata?.["kind"] === "pool_contribution_refund";
              const { label, action, color } = isPoolRefund
                ? { label: k("Pool refund"), action: k("Refunded"), color: "text-red-400" }
                : txTypeLabel(tx.type);
              return (
                <div key={tx.id} className="bg-card border border-border rounded-xl p-4 flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                    tx.type === "earned" ? "bg-green-500/10" :
                    tx.type === "pledge_received" ? "bg-primary/10" :
                    tx.type === "pledge_sent" ? "bg-yellow-500/10" :
                    tx.type === "pool_contribution" ? "bg-yellow-500/10" :
                    "bg-purple-500/10"
                  }`}>
                    {tx.type === "earned" ? <Heart className="w-4 h-4 text-green-400" /> :
                     tx.type === "pledge_received" ? <Heart className="w-4 h-4 text-primary" /> :
                     tx.type === "pledge_sent" ? <DollarSign className="w-4 h-4 text-yellow-400" /> :
                     tx.type === "pool_contribution" ? <DollarSign className="w-4 h-4 text-yellow-400" /> :
                     <Gift className="w-4 h-4 text-purple-400" />}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-0.5">
                      <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground">{translate(action)}</span>
                      <span className="text-[10px] text-muted-foreground/60">{fmtDate(tx.created_at, translate)}</span>
                    </div>
                    <div className="font-semibold text-sm truncate">{tx.description ?? label}</div>
                    <div className="flex items-center gap-2 mt-1">
                      <span className={`text-[10px] font-bold flex items-center gap-0.5 ${color}`}>
                        {tx.type === "goodwill"
                           ? <><Gift className="w-2.5 h-2.5" /> {translate(k("Goodwill"))}</>
                          : tx.type === "pledge_received"
                           ? <><Heart className="w-2.5 h-2.5" /> {translate(k("Niakofa"))}</>
                          : <><DollarSign className="w-2.5 h-2.5" />{tx.amount > 0 ? `+$${tx.amount.toFixed(2)}` : `-$${Math.abs(tx.amount).toFixed(2)}`}</>
                        }
                      </span>
                    </div>
                    {tx.type === "pool_contribution" && tx.metadata && !isPoolRefund && (
                      <CommunityPoolFinancialBreakdown
                        grossAmountCents={Number(tx.metadata["gross_amount_cents"] ?? 0)}
                        stripeFeeCents={Number(tx.metadata["stripe_fee_cents"] ?? 0)}
                        climateContributionCents={Number(tx.metadata["climate_contribution_cents"] ?? 0)}
                        netAmountCents={Number(tx.metadata["net_amount_cents"] ?? 0)}
                        stripeVerificationStatus={String(tx.metadata["stripe_verification_status"] ?? "unverified")}
                        settlementStatus={String(tx.metadata["settlement_status"] ?? "pending")}
                        availableOn={tx.metadata["available_on"] as string | null | undefined}
                        paidOutAt={tx.metadata["paid_out_at"] as string | null | undefined}
                        paidOutReference={tx.metadata["paid_out_reference"] as string | null | undefined}
                      />
                    )}
                    {isPoolRefund && tx.metadata && (
                      <div className="mt-2 pt-2 border-t border-border/60 space-y-0.5 text-[11px] text-muted-foreground">
                        <div className="flex justify-between">
                          <span>{translate(k("Net removed from Pool"))}</span>
                          <span>{fmtCents(tx.metadata["net_reversed_cents"])}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>{translate(k("Status"))}</span>
                          <span>{translate(settlementStatusLabel(tx.metadata["settlement_status"]))}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* ── SETTINGS TAB ── */}
        {tab === "settings" && (
          <div className="space-y-3">

            {/* Accessibility — bird animation override */}
            <AccessibilityCard />

            {/* Identity Verification */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-green-400" /> Identity Verification
                </div>
                <p className="text-xs text-muted-foreground mt-1">Verified profiles build trust with the community</p>
              </div>
              <div className="p-4 space-y-3">
                {(() => {
                  // Real signals only: there is no phone/email verification
                  // flag on the account, so those rows report what's on
                  // file instead of claiming "Verified". Background check
                  // status is not_started/pending/passed/failed — it is
                  // never "completed", so passed helpers previously never
                  // saw this row done. Government ID starts Stripe
                  // Identity; Background check starts the Checkr/manual
                  // flow — approved helpers who skipped onboarding need
                  // this entry point, onboarding is closed to them.
                  const u = currentUser as typeof currentUser & {
                    phone_masked?: string | null;
                    identity_verified?: boolean;
                    background_check_status?: string | null;
                  };
                  const bg = backgroundCheckStatusOverride ?? u.background_check_status ?? "not_started";
                  const items: { label: string; done: boolean; desc: string; action?: "identity" | "background" }[] = [
                    {
                      label: "Phone number",
                      done: !!u.phone_masked,
                      desc: u.phone_masked ? `${u.phone_masked} on file` : "Not added yet",
                    },
                    {
                      label: "Email address",
                      done: !!u.email,
                      desc: u.email ? `${u.email} — account email` : "Not added yet",
                    },
                    {
                      label: "Government ID",
                      done: u.identity_verified === true,
                      desc: u.identity_verified ? "Verified" : "One way to clear sensitive categories, with Verified Helper tier",
                      action: "identity",
                    },
                    {
                      label: "Background check",
                      done: bg === "passed",
                      desc: bg === "passed"
                        ? "Passed"
                        : bg === "pending"
                          ? "In progress"
                          : bg === "failed"
                            ? "Not passed — you can try again"
                            : "Alternative to ID verification for sensitive categories",
                      action: bg === "not_started" || bg === "failed" ? "background" : undefined,
                    },
                  ];
                  return <>
                    {items.map(item => (
                    <div key={item.label} className="flex items-center justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-semibold">{item.label}</div>
                        <div className="text-[10px] text-muted-foreground break-all">{item.desc}</div>
                      </div>
                      {item.done
                        ? <CheckCircle2 className="w-4 h-4 text-green-400 shrink-0" />
                        : item.action === "identity"
                          ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-xs min-h-11 shrink-0"
                              onClick={startIdentityVerification}
                              disabled={isVerifyingIdentity}
                            >
                              {isVerifyingIdentity ? "Starting…" : "Verify"}
                            </Button>
                          )
                          : item.action === "background"
                            ? (
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs min-h-11 shrink-0"
                                onClick={startBackgroundCheckFromProfile}
                                disabled={isStartingBackgroundCheck}
                              >
                                {isStartingBackgroundCheck ? "Starting…" : bg === "failed" ? "Try again" : "Start"}
                              </Button>
                            )
                            : <Clock className="w-4 h-4 text-muted-foreground shrink-0" aria-hidden="true" />
                      }
                    </div>
                    ))}
                    {backgroundCheckInvitationUrl && (
                      <a
                        href={backgroundCheckInvitationUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex min-h-11 items-center justify-center rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground"
                      >
                        Complete Background Check
                      </a>
                    )}
                  </>;
                })()}
              </div>
            </div>

            {/* County / Civic Connection — live, location-aware */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-primary" /> County / Civic Connection
                </div>
                {civicData ? (
                  <div className="flex items-center gap-1.5 mt-1">
                    <MapPin className="w-3 h-3 text-primary shrink-0" />
                    <p className="text-xs text-primary font-semibold truncate">
                      {civicData.city && civicData.county
                        ? `${civicData.city}, ${civicData.county}, ${civicData.state}`
                        : civicData.county
                        ? `${civicData.county}, ${civicData.state}`
                        : civicData.place_name}
                    </p>
                    {civicLoading && (
                      <Loader2 className="w-3 h-3 text-muted-foreground animate-spin shrink-0" aria-label="Refreshing civic resources" />
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mt-1">
                    {!hasCivicLocation
                      ? "Waiting for location access…"
                      : civicLoading
                        ? "Finding local resources…"
                        : "Local assistance programs and resources"}
                  </p>
                )}
              </div>
              <div className="p-4 space-y-2">
                {civicLoading && !civicData && (
                  <div className="flex items-center justify-center py-6 gap-2 text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span className="text-sm">Finding resources near you…</span>
                  </div>
                )}
                {!civicLoading && !civicData && (
                  <div className="text-center py-4">
                    <BookOpen className="w-6 h-6 mx-auto mb-2 text-muted-foreground/40" />
                    <p className="text-sm text-muted-foreground font-semibold">
                      {hasCivicLocation ? "No local resources yet" : "Location is needed to show local resources"}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      {/* Name the actual detected area when we have one, instead
                          of implying these are unmatched-but-nearby results. */}
                      {!hasCivicLocation
                        ? "Allow location access so Niakofa can keep civic resources in the right jurisdiction."
                        : "We don't have resources for your area yet. Email "}
                      {hasCivicLocation && (
                        <>
                          <a href="mailto:resources@niakofa.com" className="text-primary hover:underline">
                            resources@niakofa.com
                          </a>{" "}
                          to add your county.
                        </>
                      )}
                    </p>
                  </div>
                )}
                {civicData && civicData.resources.length === 0 && (
                  <div className="text-center py-4">
                    <BookOpen className="w-6 h-6 mx-auto mb-2 text-muted-foreground/40" />
                    <p className="text-sm text-muted-foreground font-semibold">No local resources yet</p>
                    <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                      {civicData.city && civicData.state
                        ? `We don't have resources for ${civicData.city}, ${civicData.state} yet. Email `
                        : civicData.state
                          ? `We don't have resources for ${civicData.state} yet. Email `
                          : "We don't have resources for your area yet. Email "}
                      <a href="mailto:resources@niakofa.com" className="text-primary hover:underline">
                        resources@niakofa.com
                      </a>{" "}
                      to add your county.
                    </p>
                  </div>
                )}
                {civicData && civicData.resources.length > 0 && (
                  <>
                    {civicData.resources.map(org => (
                      <a
                        key={org.id}
                        href={org.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full flex items-start justify-between p-3 rounded-xl bg-background hover:bg-muted transition-colors text-sm gap-2"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-semibold truncate">{org.org_name}</div>
                          {org.description && (
                            <div className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2 leading-relaxed">{org.description}</div>
                          )}
                          <div className="flex items-center gap-2 mt-1 flex-wrap">
                            {org.category && (
                              <span className="text-[10px] bg-primary/10 text-primary px-2 py-0.5 rounded-full font-semibold">
                                {CATEGORY_LABELS[org.category] ?? org.category}
                              </span>
                            )}
                            {org.phone && (
                              <span className="text-[10px] text-muted-foreground flex items-center gap-0.5">
                                <Phone className="w-2.5 h-2.5" /> {org.phone}
                              </span>
                            )}
                          </div>
                        </div>
                        <ExternalLink className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                      </a>
                    ))}
                    <p className="text-[10px] text-muted-foreground pt-1">
                      Resources matched to your detected location. Links open in your browser.
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Invite a Neighbor — referral */}
            <div className="bg-gradient-to-br from-primary/15 to-background border border-primary/30 rounded-2xl p-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
                  <Users className="w-5 h-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-black text-sm text-foreground">Invite a Neighbor</p>
                  <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                    Niakofa grows through word of mouth. Share with someone who could use a hand — or wants to give one.
                  </p>
                  <div className="flex gap-2 mt-3">
                    <button
                      aria-label="Share invite link"
                      onClick={async () => {
                        const url = `${window.location.origin}/login?ref=${currentUser.id}`;
                        if (navigator.share) {
                          try {
                            await navigator.share({
                              title: "Join Niakofa — Community Help",
                              text: `${currentUser.name} invited you to Niakofa. Get help from neighbors or become a helper. It's free.`,
                              url,
                            });
                          } catch (error: unknown) {
                            reportClientSideEffectFailure("pages.profile.share")(error);
                          }
                        } else {
                          try {
                            await navigator.clipboard.writeText(url);
                            toast({ title: "Invite link copied!", description: "Share it with a neighbor." });
                          } catch (error: unknown) {
                            reportClientSideEffectFailure("pages.profile.clipboard")(error);
                            toast({ title: "Couldn't copy the invite link", description: "Please try again or share it another way.", variant: "destructive" });
                          }
                        }
                      }}
                      className="flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-black px-4 py-2.5 rounded-xl active:scale-95 transition-all shadow-[0_0_12px_rgba(0,212,255,0.25)]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Share Invite Link
                    </button>
                    <button
                      aria-label="Copy invite link to clipboard"
                      onClick={async () => {
                        const url = `${window.location.origin}/login?ref=${currentUser.id}`;
                        try {
                          await navigator.clipboard.writeText(url);
                          toast({ title: "Link copied!" });
                        } catch (error: unknown) {
                          reportClientSideEffectFailure("pages.profile.clipboard")(error);
                          toast({ title: "Couldn't copy the link", description: "Please try again or share it another way.", variant: "destructive" });
                        }
                      }}
                      className="flex items-center gap-1.5 bg-muted text-muted-foreground text-xs font-bold px-3 py-2.5 rounded-xl border border-border active:scale-95 transition-all"
                    >
                      Copy link
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Support & Safety */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-yellow-400" /> Support & Safety
                </div>
              </div>
              <div className="divide-y divide-border">
                {[
                  "Report unsafe behavior",
                  "Emergency contacts",
                  "Community guidelines",
                  "Privacy & data",
                  "Help center",
                ].map(item => (
                  <button
                    key={item}
                    onClick={() => setOpenDialog(item)}
                    className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                  >
                    <span>{item}</span>
                    <ChevronRight className="w-4 h-4 text-muted-foreground" />
                  </button>
                ))}
              </div>
            </div>

            {/* Account */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <Settings className="w-4 h-4 text-muted-foreground" /> Account
                </div>
              </div>
              <div className="divide-y divide-border">
                <section className="space-y-3 p-4" aria-labelledby="profile-appearance-heading">
                  <h3 id="profile-appearance-heading" className="flex items-center gap-2 text-sm font-semibold">
                    <Settings className="w-4 h-4 text-muted-foreground" />
                    Appearance
                  </h3>
                  <ColorModeSwitch ariaLabel="Profile color mode" />
                </section>
                <button
                  onClick={() => setLocation("/settings?section=notifications")}
                  className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-muted-foreground" />
                    <span>Notification preferences</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
                <button
                  onClick={() => setLocation("/settings?section=privacy")}
                  className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-muted-foreground" />
                    <span>Account privacy</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
                <button
                  onClick={() => setLocation("/settings?section=delete-account")}
                  className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors text-destructive"
                >
                  <div className="flex items-center gap-2">
                    <Trash2 className="w-4 h-4" />
                    <span>Delete account</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
            </div>

            {/* Admin — trust & safety review queue. Entry hidden from
                non-admins; the /admin route and API still enforce admin
                standing server-side for anyone who navigates there. */}
            {currentUser.is_admin === true && (
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <Shield className="w-4 h-4 text-destructive" /> Admin
                </div>
                <p className="text-xs text-muted-foreground mt-1">Trust &amp; safety review queue</p>
              </div>
              <div className="divide-y divide-border">
                <button
                  onClick={() => setLocation("/admin")}
                  className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Flag className="w-4 h-4 text-muted-foreground" />
                    <span>Reports &amp; disputes queue</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
            </div>
            )}

            {/* Business Account */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <div className="p-4 border-b border-border">
                <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-blue-500" /> Business Account
                </div>
                <p className="text-xs text-muted-foreground mt-1">Post requests on behalf of your organization</p>
              </div>
              <div className="divide-y divide-border">
                <button
                  onClick={() => setLocation("/business/apply")}
                  className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Building2 className="w-4 h-4 text-muted-foreground" />
                    <span>Apply / Manage Business</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
            </div>

            {/* Sign Out */}
            <div className="bg-card border border-border rounded-2xl overflow-hidden">
              <button
                onClick={() => {
                  toast({ title: "Signed out" });
                  logout();
                }}
                className="w-full flex items-center gap-3 p-4 text-sm text-destructive hover:bg-destructive/5 transition-colors"
              >
                <Lock className="w-4 h-4" />
                <span className="font-semibold">Sign Out</span>
              </button>
            </div>

            {/* Helper Profile — service radius, specialties, payout setup */}
            {currentUser.is_helper && (
              <div className="bg-card border border-border rounded-2xl overflow-hidden">
                <div className="p-4 border-b border-border">
                  <div className="font-black text-sm uppercase tracking-wider flex items-center gap-2">
                    <Activity className="w-4 h-4 text-primary" /> Helper Profile
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">Service radius, specialties, and payout setup</p>
                </div>
                <div className="divide-y divide-border">
                  <button
                    onClick={() => setLocation("/settings?section=helper-settings")}
                    className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      <Sliders className="w-4 h-4 text-muted-foreground" />
                      <span>Service radius &amp; specialties</span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-muted-foreground" />
                  </button>
                  <button
                    onClick={() => setLocation("/settings?section=payout-setup")}
                    className="w-full flex items-center justify-between p-4 text-sm hover:bg-muted/50 transition-colors"
                  >
                    <div className="flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-muted-foreground" />
                      <span>Payout setup (Stripe Connect)</span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-muted-foreground" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Dialogs ── */}
      {openDialog === "delete_account" && <DeleteAccountDialog onClose={closeDialog} userId={userId ?? 0} />}
      {openDialog === "notification_prefs" && <NotificationPrefsDialog onClose={closeDialog} userId={currentUser.id} />}
      {openDialog === "account_privacy" && <AccountPrivacyDialog onClose={closeDialog} userId={currentUser.id} />}
      {openDialog === "helper_settings" && currentUser.is_helper && (
        <HelperSettingsDialog onClose={closeDialog} userId={currentUser.id} />
      )}
      {openDialog === "payout_setup" && (
        <PayoutSetupDialog onClose={closeDialog} userId={currentUser.id} isHelper={currentUser.is_helper} />
      )}
      {openDialog && !["delete_account", "notification_prefs", "account_privacy", "helper_settings", "payout_setup"].includes(openDialog) && (
        <SafetyDialog item={openDialog} onClose={closeDialog} setShowReportModal={setShowReportModal} />
      )}
      {showReportModal && currentUser && (
        <ReportModal
          reportedUserId={undefined}
          reportedName={undefined}
          onClose={() => setShowReportModal(false)}
        />
      )}
    </div>
    </CommunitySocialShell>
  );
}
