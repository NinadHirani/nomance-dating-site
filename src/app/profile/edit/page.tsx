"use client";

import type { ProfileRow } from "@/types/models";
import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { approximateLocation, isAdultBirthDate, latestAdultBirthDate, readDemoProfile, writeDemoProfile } from "@/lib/profile-safety";
import { isDemoContext } from "@/lib/demo-mode";
import { getActiveUser, DEMO_USER, type CurrentUser } from "@/lib/auth-helper";
import { Navbar } from "@/components/navbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles, ImageIcon, Info, Heart, ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { PhotoUpload } from "@/components/profile-photos";

const INTENTS = [
  { value: "life_partner", label: "Life Partner" },
  { value: "long_term", label: "Long-term Dating" },
  { value: "short_term_open", label: "Short-term / Open" },
  { value: "friendship", label: "Friendship" },
  { value: "still_figuring_it_out", label: "Still figuring it out" },
];

const AVAILABLE_VALUES = [
  "Kindness", "Ambition", "Family", "Adventure", "Creativity", 
  "Honesty", "Growth", "Freedom", "Stability", "Humor"
];

/** The editable fields of the profile form. */
interface EditableProfile {
  full_name: string;
  username: string;
  bio: string;
  intent: string;
  gender: string;
  birth_date: string;
  values: string[];
  avatar_url: string;
  photos: string[];
  location_lat: number | null;
  location_lng: number | null;
}

export default function EditProfilePage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [profile, setProfile] = useState<EditableProfile>({
    full_name: "",
    username: "",
    bio: "",
    intent: "life_partner",
    gender: "other",
    birth_date: "",
    values: [],
    avatar_url: "",
    photos: [],
    location_lat: null,
    location_lng: null,
  });

  useEffect(() => {
    fetchProfile();
  }, []);

  const fetchProfile = async () => {
    try {
      setLoading(true);
      setLoadFailed(false);
      const activeUser = await getActiveUser();
      if (!activeUser) {
        router.push("/auth");
        return;
      }
      setUser(activeUser);

      const demo = isDemoContext(activeUser);
      const cachedProfile = demo ? readDemoProfile(localStorage, activeUser.id) : null;

      if (!demo) {
        const { data, error } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", activeUser.id)
          .single();
        if (error || !data) {
          setLoadFailed(true);
          toast.error("Could not load your profile. Reload before editing.");
          return;
        }
        const savedPhotos = Array.isArray(data.photos) ? data.photos : [];
        setPhotos(savedPhotos);
        setProfile({
          full_name: data.full_name || "",
          username: data.username || "",
          bio: data.bio || "",
          intent: data.intent || "life_partner",
          gender: data.gender || "other",
          birth_date: data.birth_date || "",
          values: Array.isArray(data.values) ? data.values : [],
          avatar_url: data.avatar_url || "",
          photos: savedPhotos,
          ...approximateLocation(data.location_lat, data.location_lng),
        });
        return;
      }

      // Fallback: cached local edits, then (demo mode only) demo data; real
      // users get their auth identity with blank fields, never invented
      // values like a preset bio or seeded "values".
      const base: Partial<ProfileRow> = cachedProfile || DEMO_USER;
      setPhotos(Array.isArray(base.photos) ? base.photos : []);
      setProfile({
        full_name: base.full_name || "",
        username: base.username || "",
        bio: base.bio || "",
        intent: base.intent || "life_partner",
        gender: base.gender || "other",
        birth_date: base.birth_date || "",
        values: Array.isArray(base.values) ? base.values : [],
        avatar_url: base.avatar_url || "",
        photos: Array.isArray(base.photos) ? base.photos : [],
        location_lat: null,
        location_lng: null,
      });

    } catch (error: unknown) {
      console.error("Error fetching profile:", error);
      setLoadFailed(true);
      toast.error("Failed to load profile. Reload before editing.");
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      toast.error("User not authenticated");
      return;
    }

    if (loadFailed) {
      toast.error("Reload your profile before saving.");
      return;
    }
    if (!isAdultBirthDate(profile.birth_date)) {
      toast.error("Nomance is an adult-only pilot. Enter a valid date of birth.");
      return;
    }
    try {
      setSaving(true);

      const profileData = {
        id: user.id,
        full_name: profile.full_name || null,
        username: profile.username || null,
        bio: profile.bio || null,
        intent: profile.intent || null,
        gender: profile.gender || null,
        birth_date: profile.birth_date || null,
        values: profile.values || [],
        photos: profile.photos || [],
        avatar_url: profile.avatar_url || null,
        ...approximateLocation(profile.location_lat, profile.location_lng),
        last_active: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };

      if (isDemoContext(user)) {
        writeDemoProfile(localStorage, profileData);
        toast.success("Fictional demo profile saved locally.");
      } else {
        const { error } = await supabase.from("profiles").upsert(profileData);
        if (error) throw error;
        toast.success("Profile updated successfully!");
      }
      router.push("/profile");
    } catch {
      toast.error("Profile could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const toggleValue = (value: string) => {
    setProfile((prev) => ({
      ...prev,
      values: prev.values.includes(value)
        ? prev.values.filter((v: string) => v !== value)
        : [...prev.values, value].slice(0, 5)
    }));
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="h-screen bg-background text-foreground overflow-hidden relative">
      <Navbar />

      <main className="absolute inset-0 overflow-y-auto overflow-x-hidden z-10">
        <div className="container mx-auto px-4 pt-24 pb-40 max-w-3xl">
          <div className="flex items-center gap-4 mb-12">
            <Button
              variant="ghost"
              size="icon" aria-label="Back to profile"
              className="rounded-full"
              onClick={() => router.push("/profile")}
            >
              <ChevronLeft className="w-6 h-6" />
            </Button>
            <div>
              <h1 className="text-4xl font-black italic tracking-tighter text-foreground">Edit Profile</h1>
              <p className="text-sm text-muted-foreground mt-2">Update your information and stand out</p>
            </div>
          </div>

        <form onSubmit={handleUpdateProfile} className="space-y-8">
          {loadFailed && <p role="alert" className="text-destructive">Profile could not be loaded. Reload the page before saving.</p>}
          {user && isDemoContext(user) && <p className="text-sm text-muted-foreground">Demo mode: use fictional details. Uploads and location access are disabled.</p>}
          <section className="space-y-6">
            <div className="flex items-center gap-2 text-sm font-semibold text-muted-foreground uppercase tracking-wider">
              <ImageIcon className="w-4 h-4" />
              Profile Photos
            </div>
            
            {user && !isDemoContext(user) && !loadFailed && (
              <PhotoUpload
                userId={user.id}
                initialPhotos={photos}
                onPhotosChange={(newPhotos) => {
                  setPhotos(newPhotos);
                  setProfile(prev => ({...prev, photos: newPhotos, avatar_url: newPhotos[0] ?? ""}));
                }}
              />
            )}
            
            <div className="flex items-center gap-2 text-muted-foreground text-xs bg-secondary/20 p-3 rounded-xl">
              <Info className="w-4 h-4 text-primary" />
              <span>Drag to reorder. The first photo is your main profile image.</span>
            </div>
          </section>

          <Card className="rounded-3xl border-border shadow-sm overflow-hidden">
            <CardHeader className="bg-secondary/10 border-b border-border/50">
              <CardTitle className="text-2xl font-black italic tracking-tighter">Basic Information</CardTitle>
              <CardDescription>Update your personal details, username, and bio.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">Full Name</label>
                  <Input
                    placeholder="Enter your name"
                    value={profile.full_name}
                    onChange={(e) => setProfile({...profile, full_name: e.target.value})}
                    className="rounded-xl border-border focus:ring-primary h-11"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">Username</label>
                  <Input
                    type="text"
                    placeholder="e.g., john_doe"
                    value={profile.username || ""}
                    onChange={(e) => {
                      const rawValue = e.target.value;
                      const cleanValue = rawValue.toLowerCase().replace(/[^a-z0-9_]/g, '');
                      console.log("Username changed:", rawValue, "->", cleanValue);
                      setProfile({...profile, username: cleanValue});
                    }}
                    className="rounded-xl border-border focus:ring-primary h-11"
                  />
                  <p className="text-xs text-muted-foreground">Others can find you by @{profile.username || 'username'}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label htmlFor="edit-birth-date" className="text-sm font-semibold text-foreground">Birth Date (18+)</label>
                  <Input
                    id="edit-birth-date"
                    type="date"
                    max={latestAdultBirthDate()}
                    value={profile.birth_date}
                    onChange={(e) => setProfile({...profile, birth_date: e.target.value})}
                    className="rounded-xl border-border focus:ring-primary h-11"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-semibold text-foreground">Gender</label>
                  <Select
                    value={profile.gender}
                    onValueChange={(value) => setProfile({...profile, gender: value})}
                  >
                    <SelectTrigger className="rounded-xl h-11 border-border">
                      <SelectValue placeholder="Select gender" />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl border-border">
                      <SelectItem value="man">Man</SelectItem>
                      <SelectItem value="woman">Woman</SelectItem>
                      <SelectItem value="non-binary">Non-binary</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-semibold text-foreground">What Are You Looking For?</label>
                <Select
                  value={profile.intent}
                  onValueChange={(value) => setProfile({...profile, intent: value})}
                >
                  <SelectTrigger className="rounded-xl h-11 border-border">
                    <SelectValue placeholder="Select your intention" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl border-border">
                    {INTENTS.map((intent) => (
                      <SelectItem key={intent.value} value={intent.value}>
                        {intent.label}
                      </SelectItem>
                    ))}
                    {profile.intent && !INTENTS.some((i) => i.value === profile.intent) && (
                      <SelectItem key="stored-intent" value={profile.intent}>
                        {String(profile.intent).replace(/_/g, " ")}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2 pt-4">
                <div className="flex items-center justify-between">
                  <label className="text-sm font-semibold text-foreground">Your Bio (Aura)</label>
                  <span className="text-xs text-muted-foreground">{(profile.bio || "").length}/500</span>
                </div>
                <Textarea
                  placeholder="Tell the world about yourself... What makes you unique? What are your passions and interests?"
                  className="rounded-xl border-border min-h-[140px] resize-none focus:ring-primary"
                  maxLength={500}
                  value={profile.bio || ""}
                  onChange={(e) => {
                    const bioValue = e.target.value;
                    console.log("Bio changed, length:", bioValue.length);
                    setProfile({...profile, bio: bioValue});
                  }}
                />
                <p className="text-xs text-muted-foreground">Be authentic and genuine. Your bio helps others understand who you are.</p>
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-border shadow-sm overflow-hidden">
            <CardHeader className="bg-secondary/10 border-b border-border/50">
              <CardTitle className="text-2xl font-black italic tracking-tighter">Values & Beliefs</CardTitle>
              <CardDescription>Select up to 5 core values that define you.</CardDescription>
            </CardHeader>
            <CardContent className="pt-6">
              <div className="flex flex-wrap gap-2">
                {AVAILABLE_VALUES.map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => toggleValue(val)}
                    className={`px-4 py-2 rounded-full text-sm font-medium transition-all border-2 ${
                      profile.values.includes(val)
                        ? "bg-primary border-primary text-primary-foreground shadow-md shadow-primary/20"
                        : "bg-background border-border text-muted-foreground hover:border-primary/50"
                    }`}
                  >
                    {val}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-border shadow-sm overflow-hidden">
            <CardHeader className="bg-secondary/10 border-b border-border/50">
              <CardTitle className="text-xl">Location</CardTitle>
              <CardDescription>Optional: share a coarse area (0.25-degree grid), not exact GPS. Other profiles may access the coarse area.</CardDescription>
            </CardHeader>
            <CardContent className="pt-6 space-y-4">
              {profile.location_lat !== null && profile.location_lng !== null ? (
                <div className="bg-green-500/10 border border-green-500/20 p-4 rounded-2xl text-sm text-green-700">
                  ✓ Approximate area selected
                </div>
              ) : (
                <p className="text-sm text-muted-foreground mb-4">No approximate area set. Sharing is optional.</p>
              )}

              <Button
                type="button"
                disabled={!user || isDemoContext(user) || loadFailed}
                onClick={() => {
                  if (navigator.geolocation) {
                    navigator.geolocation.getCurrentPosition(
                      (pos) => {
                        setProfile((prev) => ({
                          ...prev,
                          ...approximateLocation(pos.coords.latitude, pos.coords.longitude),
                        }));
                        toast.success("Approximate area selected. Save your profile to apply it.");
                      },
                      (err) => {
                        toast.error("Location permission denied");
                      }
                    );
                  } else {
                    toast.error("Geolocation not supported");
                  }
                }}
                variant="outline"
                className="w-full text-primary border-primary hover:bg-primary/10"
              >
                {profile.location_lat !== null ? "Update Approximate Area" : "Share Approximate Area"}
              </Button>
              <Button type="button" variant="ghost" disabled={loadFailed} onClick={() => setProfile(prev => ({...prev, location_lat:null, location_lng:null}))}>
                Clear approximate area
              </Button>
            </CardContent>
          </Card>

          <div className="flex gap-4 pt-4">
            <Button 
              type="submit" 
              className="flex-1 h-14 rounded-2xl bg-primary text-primary-foreground font-bold text-lg shadow-lg shadow-primary/20 hover:scale-[1.01] active:scale-[0.99] transition-all"
              disabled={saving || loadFailed || !isAdultBirthDate(profile.birth_date)}
            >
              {saving ? <Loader2 className="w-5 h-5 animate-spin mr-2" /> : <Sparkles className="w-5 h-5 mr-2" />}
              Save Profile Changes
            </Button>
            <Button 
              type="button" 
              variant="outline" 
              className="h-14 px-8 rounded-2xl border-2 border-border font-bold text-muted-foreground"
              onClick={() => router.push("/profile")}
            >
              Cancel
            </Button>
          </div>
        </form>

        <section className="mt-12 pt-8 border-t border-border">
          <div className="bg-secondary/20 rounded-3xl p-6 flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center flex-shrink-0">
              <Heart className="w-6 h-6 text-primary" />
            </div>
            <div>
              <h3 className="font-bold text-foreground">Pro-Tip</h3>
              <p className="text-sm text-muted-foreground mt-1">
                Authentic profiles with clear values attract high-intent partners.
              </p>
            </div>
          </div>
        </section>
        </div>
      </main>
    </div>
  );
}
