"use client";

import { useState, useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { approximateLocation, isAdultBirthDate, latestAdultBirthDate, writeDemoProfile } from "@/lib/profile-safety";
import { isDemoContext } from "@/lib/demo-mode";
import { getActiveUser, type CurrentUser } from "@/lib/auth-helper";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { LoadingScreen } from "@/components/loading-screen";
import { Heart, CheckCircle2, ArrowRight, ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

const STEPS = [
  { id: "basics", title: "The Basics", description: "Who are you?" },
  { id: "intent", title: "Your Intent", description: "Why are you here?" },
  { id: "values", title: "Your Values", description: "What matters to you?" },
  { id: "final", title: "Ready to go", description: "Let's find your match." },
];

const INTENTS = [
  { value: "life_partner", label: "Life Partner", description: "I'm looking for my forever person." },
  { value: "long_term", label: "Long-term Dating", description: "I want a serious relationship that lasts." },
  { value: "short_term_open", label: "Short-term, open to long", description: "Starting casual but with an open heart." },
  { value: "friendship", label: "Friendship First", description: "Building a connection through shared interests." },
];

const VALUES = ["Honesty", "Ambition", "Family", "Adventure", "Stability", "Creativity", "Kindness", "Growth"];

export default function OnboardingPage() {
  const [step, setStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const router = useRouter();

  // Surface an OAuth profile-setup failure the callback redirected here with,
  // so a user whose profile row failed to create sees why and can recover.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get("profile_error");
    if (err) setProfileError(err);
  }, []);

  // Form State
  const [formData, setFormData] = useState({
    full_name: "",
    birth_date: "",
    gender: "",
    intent: "",
    bio: "",
    selectedValues: [] as string[],
    location_lat: null as number | null,
    location_lng: null as number | null,
  });

    useEffect(() => {
      const getUser = async () => {
        try {
          const authUser = await getActiveUser();
          if (!authUser) {
            router.push("/auth");
            return;
          }
          setUser(authUser);
        } catch (error) {
          console.warn("Onboarding auth fallback:", error);
          router.push("/auth");
        } finally {
          setLoading(false);
        }
      };
      getUser();
    }, [router]);

  const handleNext = () => {
    if (step === 0 && !isAdultBirthDate(formData.birth_date)) {
      toast.error("Nomance is an adult-only pilot. Enter a valid date of birth.");
      return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };
  const handleBack = () => setStep((s) => Math.max(s - 1, 0));

  if (loading) {
    return <LoadingScreen />;
  }

  const toggleValue = (val: string) => {
    setFormData(prev => ({
      ...prev,
      selectedValues: prev.selectedValues.includes(val) 
        ? prev.selectedValues.filter(v => v !== val)
        : [...prev.selectedValues, val]
    }));
  };

  const handleSubmit = async () => {
    if (!user) {
      toast.error("User not authenticated");
      return;
    }
    if (!isAdultBirthDate(formData.birth_date)) {
      toast.error("Nomance is an adult-only pilot. Enter a valid date of birth.");
      setStep(0);
      return;
    }
    setLoading(true);

    const profileData = {
      id: user.id,
      full_name: formData.full_name || null,
      birth_date: formData.birth_date || null,
      gender: formData.gender || null,
      intent: formData.intent || null,
      bio: formData.bio || null,
      values: formData.selectedValues || [],
      ...approximateLocation(formData.location_lat, formData.location_lng),
    };

    try {
      if (isDemoContext(user)) {
        writeDemoProfile(localStorage, profileData);
        toast.success("Fictional demo profile saved locally.");
      } else {
        const { error } = await supabase.from("profiles").upsert(profileData);
        if (error) throw error;
        toast.success("Profile created successfully!");
      }
      router.push("/matches");
    } catch {
      toast.error("Profile could not be saved. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-screen overflow-y-auto bg-background flex flex-col items-center justify-center py-12 px-4">
      <div className="w-full max-w-2xl">
        {profileError && (
          <div role="alert" className="mb-6 rounded-lg border border-destructive/40 bg-destructive/10 text-destructive px-4 py-3 text-sm">
            {profileError}
          </div>
        )}
        {/* Progress Bar */}
        <div className="flex justify-between mb-8 px-2">
          {STEPS.map((s, i) => (
            <div key={s.id} className="flex flex-col items-center gap-2">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold border-2 transition-all ${
                i <= step ? "bg-primary border-primary text-primary-foreground" : "bg-card border-border text-muted-foreground"
              }`}>
                {i < step ? <CheckCircle2 className="w-5 h-5" /> : i + 1}
              </div>
              <span className={`text-xs font-medium hidden sm:block ${i <= step ? "text-primary" : "text-muted-foreground"}`}>
                {s.title}
              </span>
            </div>
          ))}
        </div>

        <Card className="shadow-2xl border-border bg-card">
          <CardHeader>
            <CardTitle className="text-2xl text-foreground">{STEPS[step].title}</CardTitle>
            <CardDescription className="text-muted-foreground">{STEPS[step].description}</CardDescription>
          </CardHeader>
          <CardContent className="min-h-[300px]">
            {step === 0 && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label className="text-foreground">Full Name</Label>
                  <Input 
                    placeholder="Jane Doe" 
                    value={formData.full_name}
                    onChange={(e) => setFormData({...formData, full_name: e.target.value})}
                    className="bg-background border-border"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="birth-date" className="text-foreground">Birth Date (18+)</Label>
                  <Input 
                    id="birth-date"
                    type="date"
                    max={latestAdultBirthDate()}
                    value={formData.birth_date}
                    onChange={(e) => setFormData({...formData, birth_date: e.target.value})}
                    className="bg-background border-border"
                  />
                  <p className="text-xs text-muted-foreground">Only adults may complete onboarding. Demo users should enter fictional details.</p>
                </div>
                <div className="space-y-2">
                  <Label className="text-foreground">Gender</Label>
                  <Select 
                    value={formData.gender}
                    onValueChange={(val) => setFormData({...formData, gender: val})}
                  >
                    <SelectTrigger className="bg-background border-border">
                      <SelectValue placeholder="Select gender" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="woman">Woman</SelectItem>
                      <SelectItem value="man">Man</SelectItem>
                      <SelectItem value="non-binary">Non-binary</SelectItem>
                      <SelectItem value="prefer-not-to-say">Prefer not to say</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {step === 1 && (
              <div className="grid gap-4">
                {INTENTS.map((intent) => (
                  <button
                    key={intent.value}
                    onClick={() => setFormData({...formData, intent: intent.value})}
                    className={`p-4 rounded-xl border-2 text-left transition-all hover:border-primary/50 ${
                      formData.intent === intent.value ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-border bg-background"
                    }`}
                  >
                    <div className="font-bold text-lg text-foreground">{intent.label}</div>
                    <div className="text-sm text-muted-foreground">{intent.description}</div>
                  </button>
                ))}
              </div>
            )}

            {step === 2 && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <Label className="text-foreground">Bio</Label>
                  <Textarea 
                    placeholder="Tell us about yourself and what you're looking for..." 
                    className="h-32 bg-background border-border"
                    value={formData.bio}
                    onChange={(e) => setFormData({...formData, bio: e.target.value})}
                  />
                </div>
                <div className="space-y-3">
                  <Label className="text-foreground">Select 3-5 core values</Label>
                  <div className="flex flex-wrap gap-2">
                    {VALUES.map((val) => (
                      <Badge
                        key={val}
                        variant={formData.selectedValues.includes(val) ? "default" : "outline"}
                        className={`px-4 py-2 text-sm cursor-pointer transition-colors ${
                          formData.selectedValues.includes(val) 
                            ? "bg-primary text-primary-foreground" 
                            : "bg-background border-border text-muted-foreground hover:bg-secondary/20"
                        }`}
                        onClick={() => toggleValue(val)}
                      >
                        {val}
                      </Badge>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="flex flex-col items-center justify-center text-center space-y-6 py-8">
                <div className="w-20 h-20 bg-accent/20 rounded-full flex items-center justify-center">
                  <Heart className="w-10 h-10 text-primary fill-primary" />
                </div>
                <div>
                <h3 className="text-xl font-bold mb-2 text-foreground">You&apos;re all set!</h3>
                    <p className="text-muted-foreground">
                      We&apos;ve captured your intent. Now we&apos;ll show you high-quality matches based on your values.
                    </p>
                  </div>

                  <div className="w-full max-w-sm space-y-4">
                    <div className="bg-secondary/20 p-4 rounded-lg text-sm text-primary italic">
                      &quot;Remember: Nomance only shows you a few matches per day. Take your time with each one.&quot;
                    </div>

                    <p className="text-xs text-muted-foreground">Location is optional. The app stores a coarse area (0.25-degree grid), not exact GPS; other profiles may access the coarse area. You can clear it later.</p>
                    {!user || isDemoContext(user) ? (
                      <p className="text-xs text-muted-foreground">Location access is disabled in demo mode.</p>
                    ) : formData.location_lat !== null && formData.location_lng !== null ? (
                      <div className="bg-green-500/10 border border-green-500/20 p-3 rounded-lg text-sm text-green-700">
                        ✓ Approximate area enabled for better matches
                        <Button type="button" variant="ghost" onClick={() => setFormData(prev => ({...prev, location_lat:null, location_lng:null}))}>Clear area</Button>
                      </div>
                    ) : (
                      <Button
                        onClick={() => {
                          if (navigator.geolocation) {
                            navigator.geolocation.getCurrentPosition(
                              (pos) => {
                                setFormData(prev => ({
                                  ...prev,
                                  ...approximateLocation(pos.coords.latitude, pos.coords.longitude),
                                }));
                                toast.success("Approximate area selected.");
                              },
                              (err) => {
                                toast.info("Location permission denied. You can enable it later in your profile.");
                              }
                            );
                          } else {
                            toast.error("Geolocation not supported by your browser");
                          }
                        }}
                        variant="outline"
                        className="w-full text-primary border-primary hover:bg-primary/10"
                      >
                        Share Approximate Area (Optional)
                      </Button>
                    )}
                  </div>
              </div>
            )}
          </CardContent>
          <CardFooter className="flex justify-between border-t border-border pt-6">
            <Button variant="ghost" onClick={handleBack} disabled={step === 0} className="text-muted-foreground hover:text-foreground">
              <ArrowLeft className="mr-2 h-4 w-4" /> Back
            </Button>
            {step === STEPS.length - 1 ? (
              <Button onClick={handleSubmit} disabled={loading} className="font-bold">
                {loading ? "Creating Profile..." : "Start Discovery"}
              </Button>
            ) : (
              <Button onClick={handleNext} disabled={
                (step === 0 && (!formData.full_name.trim() || !isAdultBirthDate(formData.birth_date) || !formData.gender)) ||
                (step === 1 && !formData.intent)
              } className="font-bold">
                Continue <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            )}
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}
