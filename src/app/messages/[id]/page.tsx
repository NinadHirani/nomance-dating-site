"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import type { MatchRow, MessageRow, ProfileRow } from "@/types/models";
import { useState, useEffect, use, useRef, useCallback } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { getActiveUser, type CurrentUser } from "@/lib/auth-helper";
import { DEMO_MATCHES } from "@/lib/demo-data";
import { Navbar } from "@/components/navbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Send, Sparkles, ShieldCheck, AlertCircle, Loader2, MapPin, Coffee, Utensils, Music, Film, X, Calendar, Star, CheckCheck, Check, ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

const DATE_SPOTS = [
  { id: 1, name: "Blue Bottle Coffee", type: "coffee", address: "315 Linden St", rating: 4.8, vibe: "Cozy & Creative", icon: Coffee },
  { id: 2, name: "The Mill", type: "coffee", address: "736 Divisadero St", rating: 4.6, vibe: "Hipster Paradise", icon: Coffee },
  { id: 3, name: "Tartine Manufactory", type: "restaurant", address: "595 Alabama St", rating: 4.7, vibe: "Brunch Goals", icon: Utensils },
];

const ACTIVITY_IDEAS = [
  { id: 1, name: "Sunset Hike at Lands End", type: "outdoor", duration: "2 hours", icon: MapPin },
  { id: 2, name: "Jazz Night at Black Cat", type: "music", duration: "Evening", icon: Music },
  { id: 3, name: "Indie Film at Roxie Theater", type: "movie", duration: "2.5 hours", icon: Film },
  { id: 4, name: "Cooking Class at 18 Reasons", type: "activity", duration: "3 hours", icon: Utensils },
];

export default function MessageDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const matchId = resolvedParams.id;
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [newMessage, setNewMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [matchInfo, setMatchInfo] = useState<(MatchRow & { otherProfile?: ProfileRow }) | null>(null);
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [showDatePlanner, setShowDatePlanner] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [otherUserTyping, setOtherUserTyping] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [otherUserOnline, setOtherUserOnline] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const router = useRouter();

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, otherUserTyping, scrollToBottom]);

  useEffect(() => {
    let mounted = true;

    const fetchData = async () => {
      try {
        const activeUser = await getActiveUser();
        if (!activeUser) {
          router.push("/auth");
          return;
        }
        if (!mounted) return;
        setUser(activeUser);

        // Demo mode is explicit only: Supabase unconfigured, or the user entered
        // through the guest/demo entry. Real authenticated users never get demo data,
        // no matter what the id in the URL looks like.
        const inDemoMode = !isSupabaseConfigured() || !!activeUser.is_guest;

        if (inDemoMode) {
          const demoMatch = DEMO_MATCHES.find(m => m.id === matchId) || null;
          const matchTarget = demoMatch || DEMO_MATCHES[0];
          setMatchInfo({
            id: matchId,
            user_1: matchTarget.user_1,
            user_2: matchTarget.user_2,
            status: 'accepted',
            otherProfile: matchTarget.otherProfile,
          });

          // Check for cached demo messages in localStorage
          if (typeof window !== "undefined") {
            const cached = localStorage.getItem(`nomance_chat_${matchId}`);
            if (cached) {
              try {
                setMessages(JSON.parse(cached));
                setLoading(false);
                return;
              } catch (e) {}
            }
          }

          setMessages(matchTarget.lastMessage ? [matchTarget.lastMessage] : []);
          setLoading(false);
          return;
        }

        // Live Supabase Mode: a non-UUID id can never be a real match.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(matchId)) {
          if (!mounted) return;
          setUnavailable(true);
          setLoading(false);
          return;
        }

        const { data: matchData, error: matchError } = await supabase
          .from("matches")
          .select("id, user_1, user_2, status")
          .eq("id", matchId)
          .single();

        if (matchError || !matchData || matchData.status !== 'accepted') {
          // Not found, not shared with this user, or not accepted: show a real
          // unavailable state. Never fabricate a conversation.
          if (!mounted) return;
          setUnavailable(true);
          setLoading(false);
          return;
        }

        // Get the other user's profile
        const otherUserId = matchData.user_1 === activeUser.id ? matchData.user_2 : matchData.user_1;
        const { data: otherProfile, error: profileError } = await supabase
          .from("profiles")
          .select("*")
          .eq("id", otherUserId)
          .single();

        if (!mounted) return;
        if (!otherProfile) {
          // The match exists but the counterpart's profile is missing or unreadable:
          // show a real error state. Never substitute a fake profile.
          console.warn("Counterpart profile unavailable:", profileError);
          setUnavailable(true);
          setLoading(false);
          return;
        }
        setMatchInfo({ ...matchData, otherProfile });

        const { data: msgData } = await supabase
          .from("messages")
          .select("*")
          .eq("match_id", matchId)
          .order("created_at", { ascending: true });

        if (!mounted) return;
        setMessages(msgData || []);

        // Delivery receipt for messages that reached this device from the other user.
        await supabase
          .from("messages")
          .update({ delivered_at: new Date().toISOString() })
          .eq("match_id", matchId)
          .neq("sender_id", activeUser.id)
          .is("delivered_at", null);

        // Seen receipts are stamped only while the conversation is open and the tab
        // is actually visible: see the markSeen effect below.
        setupRealtimeSubscription(activeUser.id, otherUserId);
      } catch (error: unknown) {
        console.error("Messages fetch error:", error);
        if (!mounted) return;
        setUnavailable(true);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    const setupRealtimeSubscription = (currentUserId: string, otherUserId: string) => {
      if (!isSupabaseConfigured()) return;
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
      }

      const channel = supabase.channel(`chat:${matchId}`, {
        config: {
          presence: { key: currentUserId },
          broadcast: { self: false },
        },
      });

      channel
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: `match_id=eq.${matchId}`
        }, async (payload) => {
          console.log("New message received via realtime:", payload.new);
          if (!mounted) return;
          const incoming = payload.new as MessageRow;
          setMessages(prev => {
            if (prev.some(m => m.id === incoming.id)) return prev;
            // If one of our own still-pending optimistic rows matches this server row
            // (same sender and content), replace it instead of appending, so the
            // message never shows twice when the realtime echo races the insert
            // response.
            const pendingIdx = prev.findIndex(
              m => m._optimistic && m.sender_id === incoming.sender_id && m.content === incoming.content
            );
            if (pendingIdx >= 0) {
              const next = [...prev];
              next[pendingIdx] = incoming;
              return next;
            }
            return [...prev, incoming];
          });

          if (payload.new.sender_id !== currentUserId) {
            await supabase
              .from("messages")
              .update({ delivered_at: new Date().toISOString() })
              .eq("id", payload.new.id)
              .is("delivered_at", null);
            // Seen only when the chat is actually visible to the recipient.
            if (typeof document === "undefined" || document.visibilityState === "visible") {
              await supabase
                .from("messages")
                .update({ seen_at: new Date().toISOString() })
                .eq("id", payload.new.id);
            }
          }
        })
        .on('postgres_changes', { 
          event: 'UPDATE', 
          schema: 'public', 
          table: 'messages', 
          filter: `match_id=eq.${matchId}` 
        }, (payload) => {
          if (!mounted) return;
          const updated = payload.new as MessageRow;
          setMessages(prev => prev.map(m => m.id === updated.id ? updated : m));
        })
        .on('broadcast', { event: 'typing' }, (payload) => {
          if (!mounted) return;
          if (payload.payload.user_id !== currentUserId) {
            setOtherUserTyping(payload.payload.is_typing);
          }
        })
        .on('presence', { event: 'sync' }, () => {
          if (!mounted) return;
          const state = channel.presenceState();
          const isOnline = Object.keys(state).includes(otherUserId);
          setOtherUserOnline(isOnline);
        })
        .subscribe(async (status) => {
          if (status === 'SUBSCRIBED') {
            await channel.track({ online_at: new Date().toISOString() });
          }
        });

      channelRef.current = channel;
    };

    fetchData();

    return () => {
      mounted = false;
      if (channelRef.current && isSupabaseConfigured()) {
        supabase.removeChannel(channelRef.current);
      }
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
    };
  }, [matchId, router]);

  const broadcastTyping = useCallback(async (typing: boolean) => {
    if (channelRef.current && isSupabaseConfigured()) {
      await channelRef.current.send({
        type: 'broadcast',
        event: 'typing',
        payload: { user_id: user?.id, is_typing: typing }
      });
    }
  }, [user?.id]);

  // Seen receipts are only stamped while this conversation is open AND the tab is
  // actually visible, never speculatively in the background on load.
  const markSeen = useCallback(async () => {
    if (!user || !isSupabaseConfigured()) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    await supabase
      .from("messages")
      .update({ seen_at: new Date().toISOString() })
      .eq("match_id", matchId)
      .neq("sender_id", user.id)
      .is("seen_at", null);
  }, [user, matchId]);

  useEffect(() => {
    if (loading || unavailable) return;
    markSeen();
    const onVisibility = () => {
      if (document.visibilityState === "visible") markSeen();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [loading, unavailable, markSeen, messages.length]);

  const handleTyping = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setNewMessage(e.target.value);
    
    if (!isTyping) {
      setIsTyping(true);
      broadcastTyping(true);
    }

    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    
    typingTimeoutRef.current = setTimeout(() => {
      setIsTyping(false);
      broadcastTyping(false);
    }, 2000);
  };

  // Live send: optimistic append, then persist as the authenticated sender.
  // On failure nothing was saved anywhere: the bubble is marked failed and can be
  // retried by tapping it.
  const sendLive = useCallback(async (content: string) => {
    if (!user || !isSupabaseConfigured()) return;
    const optimisticMessage: MessageRow = {
      id: `msg-${Date.now()}`,
      match_id: matchId,
      sender_id: user.id,
      content,
      created_at: new Date().toISOString(),
      seen_at: null,
      _optimistic: true,
    };
    setMessages(prev => [...prev, optimisticMessage]);

    try {
      const { data, error } = await supabase.from("messages").insert({
        match_id: matchId,
        sender_id: user.id,
        content
      }).select().single();

      if (error) throw error;

      if (data) {
        setMessages(prev => prev.map(m => m.id === optimisticMessage.id ? data : m));
      }
    } catch (err) {
      console.error("Message send error:", err);
      setMessages(prev => prev.map(m => m.id === optimisticMessage.id ? { ...m, _failed: true } : m));
      toast.error("Message failed to send. Tap it to retry.");
    }
  }, [user, matchId]);

  const retryFailedMessage = (failed: MessageRow) => {
    setMessages(prev => prev.filter(m => m.id !== failed.id));
    sendLive(failed.content);
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMessage.trim() || !user) return;

    // Strip control characters and cap length before anything is sent anywhere.
    const messageContent = newMessage
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .trim()
      .slice(0, 4000);
    if (!messageContent) return;
    setNewMessage("");
    setIsTyping(false);
    broadcastTyping(false);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);

    // Demo mode is explicit only (guest entry or unconfigured Supabase); never keyed
    // on the id string.
    if (!isSupabaseConfigured() || !!user?.is_guest) {
      const optimisticMessage = {
        id: `msg-${Date.now()}`,
        match_id: matchId,
        sender_id: user.id,
        content: messageContent,
        created_at: new Date().toISOString(),
        seen_at: null,
        _optimistic: false,
      };

      const nextMessages = [...messages, optimisticMessage];
      setMessages(nextMessages);
      if (typeof window !== "undefined") {
        localStorage.setItem(`nomance_chat_${matchId}`, JSON.stringify(nextMessages));
      }
      
      // Simulate typing indicator and response after 1.5s
      setTimeout(() => {
        setOtherUserTyping(true);
      }, 600);

      setTimeout(() => {
        setOtherUserTyping(false);
        const replyMessage = {
          id: `reply-${Date.now()}`,
          match_id: matchId,
          sender_id: matchInfo?.otherProfile?.id || "demo-partner",
          content: "That sounds wonderful! I'd love that. What time works best for you?",
          created_at: new Date().toISOString(),
          seen_at: null,
        };
        setMessages(prev => {
          const updated = [...prev, replyMessage];
          if (typeof window !== "undefined") {
            localStorage.setItem(`nomance_chat_${matchId}`, JSON.stringify(updated));
          }
          return updated;
        });
      }, 2000);

      return;
    }

    await sendLive(messageContent);
  };

  const suggestDate = (spot: typeof DATE_SPOTS[0]) => {
    setNewMessage(`Hey! I found this great spot - ${spot.name} (${spot.vibe}). Would you be up for meeting there sometime this week?`);
    setShowDatePlanner(false);
  };

  const suggestActivity = (activity: typeof ACTIVITY_IDEAS[0]) => {
    setNewMessage(`I had an idea - how about we try ${activity.name}? It's about ${activity.duration} and could be a fun way to get to know each other better!`);
    setShowDatePlanner(false);
  };

  const starters = matchInfo?.otherProfile?.values ? [
    `I saw you value ${matchInfo.otherProfile.values[0]}. How does that show up in your life?`,
    `Your intent is ${matchInfo.otherProfile.intent?.replace('_', ' ')}. What's been your biggest learning in dating so far?`,
    `What's one thing that always makes you feel like you can trust someone?`
  ] : ["Tell me something real about your day."];

  if (unavailable) {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <Navbar />
        <main className="flex-grow flex flex-col items-center justify-center gap-4 p-6 text-center">
          <AlertCircle className="w-10 h-10 text-muted-foreground" />
          <h1 className="text-xl font-bold text-foreground">Conversation unavailable</h1>
          <p className="text-sm text-muted-foreground max-w-sm">
            This conversation does not exist or is not shared with your account.
          </p>
          <Button onClick={() => router.push('/messages')}>Back to messages</Button>
        </main>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="h-screen bg-background flex flex-col overflow-hidden relative">
      <Navbar />

      <main className="flex-grow overflow-y-auto pt-32 pb-32">
        <div className="container mx-auto px-4 max-w-5xl py-4">
          <div className="flex gap-4 flex-col lg:flex-row">
            <header className="bg-card p-3 rounded-2xl shadow-sm border border-border flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <Button variant="ghost" size="icon" onClick={() => router.push('/messages')} className="md:hidden">
                  <ArrowLeft className="w-5 h-5" />
                </Button>
                <Avatar className="w-10 h-10 border border-primary/10">
                  <AvatarImage src={matchInfo?.otherProfile?.avatar_url || `https://images.unsplash.com/photo-1500648767791-00dcc994a43e?q=80&w=200&auto=format&fit=crop`} />
                  <AvatarFallback className="bg-secondary text-primary">{matchInfo?.otherProfile?.full_name?.[0]}</AvatarFallback>
                </Avatar>
                <div>
                  <h2 className="font-bold text-foreground flex items-center gap-1 text-sm md:text-base">
                    {matchInfo?.otherProfile?.full_name}
                    <ShieldCheck className="w-3 h-3 text-primary fill-primary" />
                  </h2>
                  <p className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <span className={`w-2 h-2 rounded-full ${otherUserOnline ? 'bg-green-500 animate-pulse' : 'bg-muted-foreground/50'}`} /> 
                    {otherUserOnline ? 'Active now' : 'Offline'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="rounded-full border-primary text-primary hover:bg-primary/10 h-8 px-3 text-xs"
                  onClick={() => setShowDatePlanner(!showDatePlanner)}
                >
                  <Calendar className="w-3.5 h-3.5 mr-1.5" />
                  Plan Date
                </Button>
              </div>
            </header>

            <div className="bg-card rounded-3xl shadow-sm border border-border flex flex-col min-h-[500px]">
              <div ref={scrollRef} className="flex-grow overflow-y-auto p-4 space-y-3 max-h-[400px]">
                {messages.length === 0 && (
                  <div className="h-full flex flex-col items-center justify-center text-center space-y-6 max-w-xs mx-auto py-10">
                    <div className="p-4 bg-accent/20 rounded-2xl">
                      <Sparkles className="w-8 h-8 text-primary" />
                    </div>
                    <div>
                      <h3 className="font-bold text-lg mb-2 text-foreground">Break the ice</h3>
                      <p className="text-xs text-muted-foreground">
                        Try a context-aware starter based on their values:
                      </p>
                    </div>
                    <div className="space-y-2 w-full">
                      {starters.map((s, i) => (
                          <button 
                            key={i}
                            onClick={() => setNewMessage(s)}
                            className="w-full text-left p-3 text-xs rounded-xl bg-secondary/20 hover:bg-secondary/40 transition-colors border border-border text-foreground"
                          >
                            &quot;{s}&quot;
                          </button>
                      ))}
                    </div>
                  </div>
                )}
                
                {messages.map((msg, index) => {
                  const isOwn = msg.sender_id === user?.id;
                  const showDate = index === 0 || new Date(messages[index-1].created_at).getTime() < new Date(msg.created_at).getTime() - 1000 * 60 * 30;
                  
                  return (
                    <div key={msg.id} className="space-y-1">
                      {showDate && (
                        <div className="flex justify-center my-4">
                          <span className="text-[10px] text-muted-foreground bg-secondary/20 px-2 py-0.5 rounded-full">
                            {new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                      )}
                      <div className={`flex ${isOwn ? "justify-end" : "justify-start"}`}>
                        <div className="flex flex-col items-end max-w-[85%]">
                          <div
                            onClick={msg._failed ? () => retryFailedMessage(msg) : undefined}
                            title={msg._failed ? "Failed to send. Tap to retry." : undefined}
                            className={`p-3.5 rounded-2xl text-sm font-medium ${
                              isOwn 
                                ? `bg-primary text-primary-foreground rounded-tr-none shadow-sm ${msg._optimistic ? 'opacity-70' : ''} ${msg._failed ? 'opacity-60 ring-1 ring-red-400' : ''}` 
                                : "bg-secondary/30 text-foreground rounded-tl-none border border-border"
                            }`}>
                            {msg.content}
                          </div>
                          {isOwn && (
                            <div className="mt-1 flex items-center gap-1 pr-1">
                              {msg._failed ? (
                                <AlertCircle className="w-3 h-3 text-red-500" />
                              ) : msg._optimistic ? (
                                <Loader2 className="w-3 h-3 text-muted-foreground animate-spin" />
                              ) : msg.seen_at ? (
                                <CheckCheck className="w-3 h-3 text-primary" />
                              ) : (
                                <Check className="w-3 h-3 text-muted-foreground" />
                              )}
                              <span className="text-[9px] text-muted-foreground">
                                {msg._failed ? 'Failed. Tap to retry' : msg._optimistic ? 'Sending...' : msg.seen_at ? 'Seen' : 'Sent'}
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {otherUserTyping && (
                  <div className="flex justify-start">
                    <div className="bg-secondary/30 p-3 rounded-2xl rounded-tl-none border border-border flex gap-1 items-center">
                      <span className="w-1.5 h-1.5 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                      <span className="w-1.5 h-1.5 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                      <span className="w-1.5 h-1.5 bg-primary/40 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                    </div>
                  </div>
                )}
              </div>

              <div className="p-3 border-t border-border bg-secondary/5">
                <form onSubmit={handleSendMessage} className="flex gap-2">
                  <Input 
                    placeholder="Message..." 
                    className="bg-background rounded-full h-11 border-border px-4 text-sm"
                    value={newMessage}
                    onChange={handleTyping}
                  />
                  <Button type="submit" size="icon" disabled={!newMessage.trim()} className="h-11 w-11 rounded-full shrink-0 bg-primary hover:bg-primary/90 shadow-md transition-all active:scale-95">
                    <Send className="w-5 h-5 text-primary-foreground" />
                  </Button>
                </form>
                <div className="flex items-center gap-1 mt-2 px-2">
                  <ShieldCheck className="w-3 h-3 text-primary" />
                  <span className="text-[10px] text-muted-foreground italic">Real-time messaging active</span>
                </div>
              </div>
            </div>
          </div>

          {showDatePlanner && (
            <div className="hidden lg:block w-80 shrink-0 h-full">
              <Card className="border-border bg-card h-full flex flex-col overflow-hidden">
                <CardHeader className="pb-3 shrink-0">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-lg text-foreground flex items-center gap-2">
                      <MapPin className="w-5 h-5 text-primary" />
                      Date Planner
                    </CardTitle>
                    <Button variant="ghost" size="icon" onClick={() => setShowDatePlanner(false)} className="h-8 w-8">
                      <X className="w-4 h-4" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4 overflow-y-auto flex-grow p-4">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1">
                      <Coffee className="w-3 h-3" /> Best Coffee Spots
                    </h4>
                    <div className="space-y-2">
                      {DATE_SPOTS.map((spot) => (
                        <button
                          key={spot.id}
                          onClick={() => suggestDate(spot)}
                          className="w-full p-3 rounded-xl bg-secondary/10 border border-border hover:border-primary/30 transition-all text-left group"
                        >
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="font-medium text-foreground group-hover:text-primary transition-colors text-xs">{spot.name}</p>
                              <p className="text-[10px] text-muted-foreground">{spot.address}</p>
                            </div>
                            <div className="flex items-center gap-1 text-[10px] text-primary">
                              <Star className="w-2.5 h-2.5 fill-primary" />
                              {spot.rating}
                            </div>
                          </div>
                          <Badge variant="secondary" className="mt-2 bg-secondary/30 text-primary text-[9px]">
                            {spot.vibe}
                          </Badge>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="border-t border-border pt-4">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-3 flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> Local Activities
                    </h4>
                    <div className="space-y-2">
                      {ACTIVITY_IDEAS.map((activity) => (
                        <button
                          key={activity.id}
                          onClick={() => suggestActivity(activity)}
                          className="w-full p-3 rounded-xl bg-secondary/10 border border-border hover:border-primary/30 transition-all text-left group flex items-center gap-3"
                        >
                          <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
                            <activity.icon className="w-4 h-4 text-primary" />
                          </div>
                          <div>
                            <p className="font-medium text-foreground group-hover:text-primary transition-colors text-xs">{activity.name}</p>
                            <p className="text-[10px] text-muted-foreground">{activity.duration}</p>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
