"use client";

import type { RealtimeChannel } from "@supabase/supabase-js";
import type { EventRow, RoomRow } from "@/types/models";
import { useState, useEffect } from "react";
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { isDemoContext } from "@/lib/demo-mode";
import { getActiveUser, type CurrentUser } from "@/lib/auth-helper";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { LoadingScreen } from "@/components/loading-screen";
import { Calendar, MapPin, Users, Zap, Video, Coffee, Palette, BookOpen, Heart, Clock, ChevronRight, Plus, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import {
  eventJoinDecision,
  roomJoinDecision,
  mapJoinEventError,
  isMissingRpcError,
  eventMatchesTab,
  isUnknownColumnError,
  type EventsHostColumn,
} from "@/lib/events-rooms";

const SAMPLE_EVENTS = [
  {
    id: "1",
    title: "Coffee & Conversations",
    description: "Casual meetup for singles who prefer meaningful dialogue over small talk.",
    event_type: "meetup",
    location: "Blue Bottle Coffee, Hayes Valley",
    event_date: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
    max_participants: 12,
    current_participants: 8,
    interest_tags: ["Coffee", "Conversation", "Casual"],
    host: { full_name: "Sarah M.", avatar_url: null },
  },
  {
    id: "2",
    title: "Friday Night Speed Dating",
    description: "5-minute rounds with verified Nomance members. Quality over quantity.",
    event_type: "speed_dating",
    location: "Online via Zoom",
    event_date: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    max_participants: 20,
    current_participants: 14,
    interest_tags: ["Speed Dating", "Online", "Structured"],
    host: { full_name: "Nomance Team", avatar_url: null },
  },
  {
    id: "3",
    title: "Hiking Singles: Lands End Trail",
    description: "Meet active singles while enjoying SF's most scenic coastal trail.",
    event_type: "meetup",
    location: "Lands End Trailhead",
    event_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    max_participants: 15,
    current_participants: 11,
    interest_tags: ["Hiking", "Outdoors", "Active"],
    host: { full_name: "Mike R.", avatar_url: null },
  },
  {
    id: "4",
    title: "Book Club: Attached",
    description: "Discuss attachment theory and relationships with fellow thoughtful daters.",
    event_type: "interest_room",
    location: "Online Discussion",
    event_date: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    max_participants: 25,
    current_participants: 18,
    interest_tags: ["Books", "Psychology", "Growth"],
    host: { full_name: "Emma L.", avatar_url: null },
  },
];

const INTEREST_ROOMS = [
  { id: "1", name: "Foodies & Wine Lovers", members: 234, icon: Coffee, active: true },
  { id: "2", name: "Creative Souls", members: 189, icon: Palette, active: true },
  { id: "3", name: "Book Worms", members: 156, icon: BookOpen, active: false },
  { id: "4", name: "Adventure Seekers", members: 312, icon: MapPin, active: true },
  { id: "5", name: "Dog Parents", members: 278, icon: Heart, active: true },
];

const EVENT_TYPE_STYLES = {
  meetup: { bg: "bg-green-500/10", text: "text-green-600", label: "In-Person Meetup" },
  speed_dating: { bg: "bg-purple-500/10", text: "text-purple-600", label: "Speed Dating" },
  interest_room: { bg: "bg-blue-500/10", text: "text-blue-600", label: "Discussion" },
  online: { bg: "bg-orange-500/10", text: "text-orange-600", label: "Virtual Event" },
};

// The live project's events table carries the ownership column as host_id
// (migration/complete-realtime-setup.sql), while fresh installs and the
// owner-gated phase3 alignment use created_by. A cheap probe detects which
// column the connected schema actually has (once per page load) so the
// queries below work on both shapes instead of assuming one.
let cachedEventsHostColumn: EventsHostColumn | null = null;

async function detectEventsHostColumn(): Promise<EventsHostColumn> {
  if (cachedEventsHostColumn) return cachedEventsHostColumn;
  try {
    const { error } = await supabase.from("events").select("created_by").limit(1);
    cachedEventsHostColumn = isUnknownColumnError(error) ? "host_id" : "created_by";
  } catch {
    cachedEventsHostColumn = "created_by";
  }
  return cachedEventsHostColumn;
}

export default function EventsPage() {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [events, setEvents] = useState<EventRow[]>([]);
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [joinedEvents, setJoinedEvents] = useState<string[]>([]);
  const [joinedRooms, setJoinedRooms] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreateEvent, setShowCreateEvent] = useState(false);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [showCreateRoom, setShowCreateRoom] = useState(false);
  const [creatingRoom, setCreatingRoom] = useState(false);
  // Real participant counts keyed by event id, fetched from event_participants
  // (Phase 6 review fix): the list query does not aggregate them, so the UI
  // never guesses current_participants.
  const [eventCounts, setEventCounts] = useState<Record<string, number>>({});
  const [memberCounts, setMemberCounts] = useState<Record<string, number>>({});
  const [newRoom, setNewRoom] = useState({
    name: "",
    description: "",
    topic: "",
    invite_only: false,
  });
  const [newEvent, setNewEvent] = useState({
    title: "",
    description: "",
    event_type: "meetup",
    location: "",
    event_date: "",
    max_participants: 15,
  });
  const router = useRouter();

  const fetchEventsAndRooms = async (currentUser?: CurrentUser | null) => {
    const activeUser = currentUser || user;
    // Demo isolation (Phase 2): guest mode / unconfigured Supabase get the
    // demo dataset and nothing else. Authenticated users get REAL rows with
    // real empty states; the demo samples are never substituted for them,
    // including on errors.
    if (isDemoContext(activeUser)) {
      setEvents(SAMPLE_EVENTS);
      setRooms(INTEREST_ROOMS);
      setLoading(false);
      return;
    }
    try {
      if (isSupabaseConfigured()) {
        // Fetch Events with the host profile join; fall back to a plain
        // select if the embedded join shape is unavailable.
        let eventsResult: EventRow[] | null = null;
        try {
          const hostColumn = await detectEventsHostColumn();
          const { data, error } = await supabase
            .from('events')
            .select(`*, host:profiles!${hostColumn}(full_name, avatar_url)`)
            .order('event_date', { ascending: true });
          if (!error && data) {
            eventsResult = data as EventRow[];
          }
        } catch (e) {
          console.warn("Event host join failed, trying plain events query:", e);
        }

        if (!eventsResult) {
          const { data } = await supabase
            .from('events')
            .select('*')
            .order('event_date', { ascending: true });
          eventsResult = (data as EventRow[]) || [];
        }

        // Phase 6 review fix: real participant counts from event_participants
        // (grouped client-side over the fetched event ids). Rows get the real
        // count; an event with no rows shows 0, never a stale guess.
        const eventIds = eventsResult.map((e) => e.id);
        const countsByEvent: Record<string, number> = {};
        if (eventIds.length > 0) {
          const { data: participantRows } = await supabase
            .from('event_participants')
            .select('event_id')
            .in('event_id', eventIds);
          for (const row of participantRows || []) {
            countsByEvent[row.event_id] = (countsByEvent[row.event_id] || 0) + 1;
          }
        }
        setEventCounts(countsByEvent);
        setEvents(
          eventsResult.map((e) => ({
            ...e,
            current_participants: countsByEvent[e.id] ?? 0,
          }))
        );

        // Fetch Rooms
        const { data: roomsData } = await supabase
          .from('interest_rooms')
          .select('*')
          .order('name', { ascending: true });

        setRooms((roomsData as RoomRow[]) || []);

        // Member counts for the rooms the caller can see (open rooms plus
        // their own invite-only rooms under the privacy policies).
        const roomIds = (roomsData || []).map((r) => r.id);
        if (roomIds.length > 0) {
          const { data: memberRows } = await supabase
            .from('room_members')
            .select('room_id')
            .in('room_id', roomIds);
          const counts: Record<string, number> = {};
          for (const row of memberRows || []) {
            counts[row.room_id] = (counts[row.room_id] || 0) + 1;
          }
          setMemberCounts(counts);
        } else {
          setMemberCounts({});
        }

        if (activeUser?.id) {
          // Fetch Joined Events
          const { data: joinedEventsData } = await supabase
            .from('event_participants')
            .select('event_id')
            .eq('user_id', activeUser.id);

          setJoinedEvents(joinedEventsData?.map(j => j.event_id) || []);

          // Fetch Joined Rooms
          const { data: joinedRoomsData } = await supabase
            .from('room_members')
            .select('room_id')
            .eq('user_id', activeUser.id);

          setJoinedRooms(joinedRoomsData?.map(j => j.room_id) || []);
        }
      } else {
        setEvents([]);
        setRooms([]);
        setMemberCounts({});
        setEventCounts({});
      }
    } catch (error) {
      console.error("Error fetching events:", error);
      setEvents([]);
      setRooms([]);
      setMemberCounts({});
      setEventCounts({});
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    let eventsChannel: RealtimeChannel | null = null;

    const init = async () => {
      const activeUser = await getActiveUser();
      if (!activeUser) {
        router.push("/auth");
        return;
      }
      if (!mounted) return;
      setUser(activeUser);
      await fetchEventsAndRooms(activeUser);

      if (isSupabaseConfigured()) {
        eventsChannel = supabase
          .channel('events_realtime')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => fetchEventsAndRooms(activeUser))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'event_participants' }, () => fetchEventsAndRooms(activeUser))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'interest_rooms' }, () => fetchEventsAndRooms(activeUser))
          .on('postgres_changes', { event: '*', schema: 'public', table: 'room_members' }, () => fetchEventsAndRooms(activeUser))
          .subscribe();
      }
    };

    init();

    return () => {
      mounted = false;
      if (eventsChannel && isSupabaseConfigured()) {
        supabase.removeChannel(eventsChannel);
      }
    };
  }, [router]);

  const handleJoinEvent = async (eventId: string) => {
    if (!user) return;

    if (isDemoContext(user)) {
      if (joinedEvents.includes(eventId)) {
        setJoinedEvents(prev => prev.filter(id => id !== eventId));
        toast.info("You've left the event");
      } else {
        setJoinedEvents(prev => [...prev, eventId]);
        toast.success("You're in! Check your email for details.");
      }
      return;
    }

    try {
      if (joinedEvents.includes(eventId)) {
        const { error } = await supabase
          .from('event_participants')
          .delete()
          .eq('event_id', eventId)
          .eq('user_id', user.id);
        if (error) throw error;

        setJoinedEvents(prev => prev.filter(id => id !== eventId));
        toast.info("You've left the event");
      } else {
        // Client-side preflight over the REAL participant count; the DB-side
        // guard (join_event RPC from migration/phase6-events-capacity.sql) is
        // authoritative for capacity and races once the owner applies it.
        const decision = eventJoinDecision(
          events.find(e => e.id === eventId),
          eventCounts[eventId]
        );
        if (!decision.allowed) {
          toast.error(decision.reason);
          return;
        }

        // Duplicate preflight: an existing membership is "already in", not an
        // error, and the unique (event_id, user_id) constraint is the backstop.
        const { data: existing } = await supabase
          .from('event_participants')
          .select('event_id')
          .eq('event_id', eventId)
          .eq('user_id', user.id)
          .maybeSingle();
        if (existing) {
          setJoinedEvents(prev => (prev.includes(eventId) ? prev : [...prev, eventId]));
          toast.info("You're already in this event");
          return;
        }

        // Guarded RPC first (atomic capacity + idempotent insert); fall back
        // to the direct insert when the guarded function is not deployed yet.
        const { error: rpcErr } = await supabase.rpc('join_event', { p_event_id: eventId });
        let joinError = rpcErr;
        if (joinError && isMissingRpcError(joinError)) {
          const { error } = await supabase
            .from('event_participants')
            .insert({ event_id: eventId, user_id: user.id });
          joinError = error;
        }

        if (joinError) {
          const mapped = mapJoinEventError(joinError);
          toast.error(mapped.message);
          if (mapped.alreadyJoined) {
            setJoinedEvents(prev => (prev.includes(eventId) ? prev : [...prev, eventId]));
          }
          return;
        }

        setJoinedEvents(prev => [...prev, eventId]);
        toast.success("You're in! Check your email for details.");
      }
    } catch (error) {
      // Honest failure: nothing is faked as joined or left.
      console.warn("Event join/leave failed:", error);
      toast.error("That didn't go through. Please try again.");
    }
  };

  const handleJoinRoom = async (roomId: string) => {
    if (!user) return;

    if (isDemoContext(user)) {
      if (joinedRooms.includes(roomId)) {
        setJoinedRooms(prev => prev.filter(id => id !== roomId));
        toast.info("You've left the room");
      } else {
        setJoinedRooms(prev => [...prev, roomId]);
        toast.success("Welcome to the community!");
      }
      return;
    }

    try {
      if (joinedRooms.includes(roomId)) {
        const { error } = await supabase
          .from('room_members')
          .delete()
          .eq('room_id', roomId)
          .eq('user_id', user.id);
        if (error) throw error;

        setJoinedRooms(prev => prev.filter(id => id !== roomId));
        toast.info("You've left the room");
      } else {
        // Invite-only rooms are visible only to their creator and members
        // (phase 3 privacy policies); this guard is belt-and-braces.
        const decision = roomJoinDecision(rooms.find(r => r.id === roomId), user.id, joinedRooms.includes(roomId));
        if (!decision.allowed) {
          toast.error(decision.reason);
          return;
        }
        const { error } = await supabase
          .from('room_members')
          .insert({ room_id: roomId, user_id: user.id });
        if (error) throw error;

        setJoinedRooms(prev => [...prev, roomId]);
        toast.success("Welcome to the community!");
      }
    } catch (error) {
      // Honest failure: nothing is faked as joined or left.
      console.warn("Room join/leave failed:", error);
      toast.error("That didn't go through. Please try again.");
    }
  };

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };

  const handleCreateRoom = async () => {
    if (!user || !newRoom.name.trim()) {
      toast.error("Please give the room a name");
      return;
    }

    setCreatingRoom(true);
    try {
      if (isDemoContext(user)) {
        const localRoom = {
          id: `local-room-${Date.now()}`,
          name: newRoom.name.trim(),
          description: newRoom.description.trim() || null,
          topic: newRoom.topic.trim() || null,
          invite_only: newRoom.invite_only,
          is_active: true,
          created_by: user.id,
          members: 1,
        };
        setRooms(prev => [localRoom as unknown as RoomRow, ...prev]);
        setJoinedRooms(prev => [...prev, localRoom.id]);
        toast.success("Room created");
        setShowCreateRoom(false);
        setNewRoom({ name: "", description: "", topic: "", invite_only: false });
        return;
      }

      const { data, error } = await supabase
        .from("interest_rooms")
        .insert({
          name: newRoom.name.trim(),
          description: newRoom.description.trim() || null,
          topic: newRoom.topic.trim() || null,
          invite_only: newRoom.invite_only,
          is_active: true,
          created_by: user.id,
        })
        .select();

      if (error) throw error;

      // Phase 6 review fix: no invitation flow exists yet (no invite table or
      // invitee UI), so the copy must not promise invitees.
      toast.success(newRoom.invite_only
        ? "Invite-only room created. Only you can see it for now (invitations aren't supported yet)."
        : "Room created! People will see it in the rooms list.");

      // Creator is the room's first real member so member counts are honest.
      if (data && data.length > 0) {
        const { error: memberErr } = await supabase
          .from('room_members')
          .insert({ room_id: data[0].id as string, user_id: user.id });
        if (memberErr) {
          // The room itself saved and the creator still sees it via the
          // created_by policy; membership can be re-established on retry.
          console.warn("Creator room membership insert failed:", memberErr);
        }
      }
      setShowCreateRoom(false);
      setNewRoom({ name: "", description: "", topic: "", invite_only: false });
      if (data && data.length > 0) {
        setJoinedRooms(prev => [...prev, data[0].id as string]);
      }
      await fetchEventsAndRooms(user);
    } catch (error: unknown) {
      // Honest failure: the room is NOT kept locally pretending it saved.
      console.warn("Room creation failed:", error);
      toast.error("Room creation failed. Please try again.");
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleCreateEvent = async () => {
    if (!user || !newEvent.title || !newEvent.event_date || !newEvent.location) {
      toast.error("Please fill in all required fields");
      return;
    }

    setCreatingEvent(true);
    try {
      if (isDemoContext(user)) {
        const localEvent = {
          id: `local-event-${Date.now()}`,
          ...newEvent,
          current_participants: 1,
          interest_tags: ["Singles", "Community"],
          host: { full_name: user.email?.split('@')[0] || "You", avatar_url: null },
        };
        setEvents(prev => [localEvent, ...prev]);
        toast.success("Event created! People will see it in the discovery feed.");
        setShowCreateEvent(false);
        setNewEvent({
          title: "",
          description: "",
          event_type: "meetup",
          location: "",
          event_date: "",
          max_participants: 15,
        });
        return;
      }

      const hostColumn = await detectEventsHostColumn();
      const eventInsert: Record<string, unknown> = {
        title: newEvent.title,
        description: newEvent.description,
        event_type: newEvent.event_type,
        location: newEvent.location,
        event_date: newEvent.event_date,
        max_participants: newEvent.max_participants,
      };
      eventInsert[hostColumn] = user.id;
      const { data, error } = await supabase
        .from("events")
        .insert(eventInsert)
        .select();

      if (error) throw error;

      // Phase 6 review fix: persist the host as the first participant right
      // here, so counts are real after a reload. If the membership insert
      // fails, the just-created event is removed again (own-row policy):
      // an event without its host as a participant would under-count and
      // could be overbooked.
      if (data && data.length > 0) {
        const createdEventId = data[0].id as string;
        const { error: hostErr } = await supabase
          .from('event_participants')
          .insert({ event_id: createdEventId, user_id: user.id });
        if (hostErr) {
          console.warn("Host membership insert failed, removing the unhosted event:", hostErr);
          await supabase.from('events').delete().eq('id', createdEventId);
          throw hostErr;
        }
      }

      if (data && data.length > 0) {
        const newEventData = {
          id: data[0].id,
          ...newEvent,
          current_participants: 1,
          interest_tags: [],
          host: { full_name: "You", avatar_url: null },
        };

        setEvents(prev => [newEventData, ...prev]);
        toast.success("Event created! People will see it in the discovery feed.");
        setShowCreateEvent(false);
        setNewEvent({
          title: "",
          description: "",
          event_type: "meetup",
          location: "",
          event_date: "",
          max_participants: 15,
        });
      }
    } catch (error: unknown) {
      // Honest failure: the event is NOT kept locally pretending it saved.
      console.warn("Event creation failed:", error);
      toast.error("Event creation failed. Please try again.");
    } finally {
      setCreatingEvent(false);
    }
  };

  const filteredEvents = events.filter(event => 
    event.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (event.interest_tags || []).some((tag: string) => tag.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  if (loading) {
    return <LoadingScreen />;
  }

  return (
    <div className="h-screen bg-background text-foreground overflow-hidden relative">
      {/* Extraordinary Background Elements */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute -top-[20%] -left-[10%] w-[60%] h-[60%] bg-primary/20 blur-[150px] rounded-full" />
        <div className="absolute -bottom-[20%] -right-[10%] w-[60%] h-[60%] bg-accent/20 blur-[150px] rounded-full" />
      </div>

      <main className="h-full overflow-y-auto no-scrollbar scroll-smooth relative z-10">
        <div className="container mx-auto px-4 pt-12 pb-32 max-w-6xl">
        <div className="flex items-center justify-between mb-10">
          <div className="text-center flex-1">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-accent/20 text-primary text-sm font-semibold mb-4">
              <Users className="w-4 h-4" />
              Micro-Communities
            </div>
            <h1 className="text-4xl font-black tracking-tighter text-primary mb-3">Events & Communities</h1>
            <p className="text-muted-foreground max-w-lg mx-auto">
            Move beyond profiles. Meet like-minded singles at curated events and interest-based rooms.
          </p>
          </div>
          <Dialog open={showCreateEvent} onOpenChange={setShowCreateEvent}>
            <DialogTrigger asChild>
              <Button className="rounded-full bg-primary text-primary-foreground font-black h-14 px-6 shadow-lg">
                <Plus className="w-5 h-5 mr-2" />
                Create Event
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>Create a New Event</DialogTitle>
                <DialogDescription>Host an event and meet like-minded people.</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-sm font-medium">Event Title *</label>
                  <Input
                    placeholder="e.g., Coffee & Conversations"
                    value={newEvent.title}
                    onChange={(e) => setNewEvent(prev => ({ ...prev, title: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Description</label>
                  <Textarea
                    placeholder="What's this event about?"
                    value={newEvent.description}
                    onChange={(e) => setNewEvent(prev => ({ ...prev, description: e.target.value }))}
                    className="min-h-[80px]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Type</label>
                    <select
                      value={newEvent.event_type}
                      onChange={(e) => setNewEvent(prev => ({ ...prev, event_type: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg border border-border bg-background text-foreground text-sm"
                    >
                      <option value="meetup">Meetup</option>
                      <option value="speed_dating">Speed Dating</option>
                      <option value="interest_room">Discussion</option>
                      <option value="online">Virtual</option>
                    </select>
                  </div>
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Max People</label>
                    <Input
                      type="number"
                      min="2"
                      max="100"
                      value={newEvent.max_participants}
                      onChange={(e) => setNewEvent(prev => ({ ...prev, max_participants: parseInt(e.target.value) }))}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Location *</label>
                  <Input
                    placeholder="e.g., Blue Bottle Coffee, Hayes Valley"
                    value={newEvent.location}
                    onChange={(e) => setNewEvent(prev => ({ ...prev, location: e.target.value }))}
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Date & Time *</label>
                  <Input
                    type="datetime-local"
                    value={newEvent.event_date}
                    onChange={(e) => setNewEvent(prev => ({ ...prev, event_date: e.target.value }))}
                  />
                </div>
                <Button
                  onClick={handleCreateEvent}
                  disabled={creatingEvent}
                  className="w-full"
                >
                  {creatingEvent ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}
                  {creatingEvent ? "Creating..." : "Create Event"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>

        {/* Search */}
        <div className="max-w-md mx-auto mb-8">
          <div className="relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted-foreground" />
            <Input 
              placeholder="Search events, interests..." 
              className="pl-12 h-12 rounded-full bg-card border-border"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <Tabs defaultValue="events" className="w-full">
          <TabsList className="grid w-full max-w-md mx-auto grid-cols-3 mb-8 bg-secondary/20 p-1 rounded-full">
            <TabsTrigger value="events" className="rounded-full data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
              <Calendar className="w-4 h-4 mr-2" />
              Events
            </TabsTrigger>
            <TabsTrigger value="speed" className="rounded-full data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
              <Zap className="w-4 h-4 mr-2" />
              Speed Dating
            </TabsTrigger>
            <TabsTrigger value="rooms" className="rounded-full data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
              <Users className="w-4 h-4 mr-2" />
              Rooms
            </TabsTrigger>
          </TabsList>

            {/* Events Tab */}
            <TabsContent value="events" className="space-y-6">
              <div className="flex justify-between items-center">
                <h2 className="text-xl font-black tracking-tighter text-primary">Upcoming Meetups</h2>
                <Button variant="outline" className="rounded-full border-primary text-primary hover:bg-primary/10">
                  <Plus className="w-4 h-4 mr-2" />
                  Host Event
                </Button>
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                {filteredEvents.filter(e => eventMatchesTab(e.event_type, "events")).map((event) => (
                  <Card key={event.id} className="border-border bg-card overflow-hidden hover:shadow-lg transition-all">
                    <CardHeader className="pb-3">
                        <div className="flex justify-between items-start">
                          {EVENT_TYPE_STYLES[event.event_type as keyof typeof EVENT_TYPE_STYLES] && (
                            <Badge className={`${EVENT_TYPE_STYLES[event.event_type as keyof typeof EVENT_TYPE_STYLES].bg} ${EVENT_TYPE_STYLES[event.event_type as keyof typeof EVENT_TYPE_STYLES].text} border-none`}>
                              {EVENT_TYPE_STYLES[event.event_type as keyof typeof EVENT_TYPE_STYLES].label}
                            </Badge>
                          )}
                          <div className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Users className="w-3 h-3" />
                          {event.current_participants}/{event.max_participants}
                        </div>
                      </div>
                      <CardTitle className="text-xl font-black tracking-tighter text-primary mt-2">{event.title}</CardTitle>
                      <CardDescription className="text-muted-foreground">{event.description}</CardDescription>
                    </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex items-center gap-4 text-sm text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Calendar className="w-4 h-4 text-primary" />
                        {formatDate(event.event_date)}
                      </div>
                      <div className="flex items-center gap-1">
                        <MapPin className="w-4 h-4 text-primary" />
                        {event.location}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(event.interest_tags || []).map((tag: string) => (
                        <Badge key={tag} variant="secondary" className="bg-secondary/30 text-primary text-xs">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-border">
                      <div className="flex items-center gap-2">
                        <Avatar className="w-6 h-6">
                          <AvatarImage src={event.host?.avatar_url ?? undefined} />
                          <AvatarFallback className="bg-secondary text-primary text-xs">{event.host?.full_name?.[0] || '?'}</AvatarFallback>
                        </Avatar>
                        <span className="text-sm text-muted-foreground">Hosted by {event.host?.full_name || 'Anonymous'}</span>
                      </div>
                      <Button 
                        size="sm" 
                        className={`rounded-full ${joinedEvents.includes(event.id) ? "bg-secondary text-primary" : "bg-primary text-primary-foreground"}`}
                        onClick={() => handleJoinEvent(event.id)}
                      >
                        {joinedEvents.includes(event.id) ? "Joined" : "Join"}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </TabsContent>

            {/* Speed Dating Tab */}
            <TabsContent value="speed" className="space-y-6">
              <div className="text-center mb-8">
                <div className="w-16 h-16 bg-purple-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
                  <Video className="w-8 h-8 text-purple-600" />
                </div>
                <h2 className="text-2xl font-black tracking-tighter text-primary mb-2">Virtual Speed Dating</h2>
                <p className="text-muted-foreground max-w-md mx-auto">
                  5-minute video rounds with verified members. Efficient, intentional, and no awkward goodbyes.
                </p>
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                {filteredEvents.filter(e => eventMatchesTab(e.event_type, "speed")).map((event) => (
                  <Card key={event.id} className="border-border bg-card overflow-hidden hover:shadow-lg transition-all border-2 border-purple-200">
                    <CardHeader className="bg-purple-500/5">
                      <div className="flex justify-between items-start">
                        <Badge className="bg-purple-500/10 text-purple-600 border-none">
                          <Zap className="w-3 h-3 mr-1" />
                          Speed Dating
                        </Badge>
                        <div className="flex items-center gap-1 text-xs text-purple-600 font-bold">
                          <Clock className="w-3 h-3" />
                          5 min rounds
                        </div>
                      </div>
                      <CardTitle className="text-xl font-black tracking-tighter text-primary mt-2">{event.title}</CardTitle>
                      <CardDescription className="text-muted-foreground">{event.description}</CardDescription>
                    </CardHeader>
                  <CardContent className="space-y-4 pt-4">
                    <div className="flex items-center gap-4 text-sm text-muted-foreground">
                      <div className="flex items-center gap-1">
                        <Calendar className="w-4 h-4 text-purple-600" />
                        {formatDate(event.event_date)}
                      </div>
                      <div className="flex items-center gap-1">
                        <Video className="w-4 h-4 text-purple-600" />
                        {event.location}
                      </div>
                    </div>
                    <div className="bg-secondary/20 p-3 rounded-xl">
                      <div className="flex justify-between items-center mb-2">
                        <span className="text-sm font-medium text-foreground">Spots filled</span>
                        <span className="text-sm font-bold text-purple-600">{event.current_participants}/{event.max_participants}</span>
                      </div>
                      <div className="h-2 bg-secondary/30 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-purple-500 rounded-full" 
                          style={{ width: `${((event.current_participants ?? 0) / (event.max_participants || 1)) * 100}%` }}
                        />
                      </div>
                    </div>
                    <Button 
                      className={`w-full rounded-full ${joinedEvents.includes(event.id) ? "bg-purple-100 text-purple-600" : "bg-purple-600 text-white hover:bg-purple-700"}`}
                      onClick={() => handleJoinEvent(event.id)}
                    >
                      {joinedEvents.includes(event.id) ? "You're In!" : "Reserve Your Spot"}
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card className="border-dashed border-2 border-purple-200 bg-purple-500/5">
              <CardContent className="py-8 text-center">
                <h3 className="font-bold text-lg text-foreground mb-2">Want more speed dating sessions?</h3>
                <p className="text-muted-foreground text-sm mb-4">
                  We host events every Friday and Sunday. Premium members get early access.
                </p>
                <Button variant="outline" className="rounded-full border-purple-300 text-purple-600 hover:bg-purple-50">
                  View Full Schedule
                </Button>
              </CardContent>
            </Card>
          </TabsContent>

            {/* Interest Rooms Tab */}
            <TabsContent value="rooms" className="space-y-6">
              <div className="flex justify-between items-center">
                <h2 className="text-xl font-black tracking-tighter text-primary">Interest-Based Rooms</h2>
                <Dialog open={showCreateRoom} onOpenChange={setShowCreateRoom}>
                  <DialogTrigger asChild>
                    <Button variant="outline" className="rounded-full border-primary text-primary hover:bg-primary/10">
                      <Plus className="w-4 h-4 mr-2" />
                      Create Room
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-md">
                    <DialogHeader>
                      <DialogTitle>Create an Interest Room</DialogTitle>
                      <DialogDescription>Gather people around a shared interest. Toggle invite-only to keep the room private to you for now (invitations aren&apos;t supported yet).</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Room Name *</label>
                        <Input
                          placeholder="e.g., Quantum Computing Club"
                          value={newRoom.name}
                          onChange={(e) => setNewRoom(prev => ({ ...prev, name: e.target.value }))}
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Description</label>
                        <Textarea
                          placeholder="What will this room be about?"
                          value={newRoom.description}
                          onChange={(e) => setNewRoom(prev => ({ ...prev, description: e.target.value }))}
                          className="min-h-[70px]"
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Topic</label>
                        <Input
                          placeholder="e.g., Technology"
                          value={newRoom.topic}
                          onChange={(e) => setNewRoom(prev => ({ ...prev, topic: e.target.value }))}
                        />
                      </div>
                      <label className="flex items-center gap-2 text-sm font-medium">
                        <input
                          type="checkbox"
                          checked={newRoom.invite_only}
                          onChange={(e) => setNewRoom(prev => ({ ...prev, invite_only: e.target.checked }))}
                          className="accent-primary"
                        />
                        Invite-only (only people you let in can see and join)
                      </label>
                      <Button onClick={handleCreateRoom} disabled={creatingRoom} className="w-full">
                        {creatingRoom ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Plus className="w-4 h-4 mr-2" />}
                        {creatingRoom ? "Creating..." : "Create Room"}
                      </Button>
                    </div>
                  </DialogContent>
                </Dialog>
              </div>

              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                {rooms.map((room) => (
                  <Card 
                    key={room.id} 
                    className={`border-border bg-card cursor-pointer hover:shadow-lg transition-all ${joinedRooms.includes(room.id) ? "ring-2 ring-primary" : ""}`}
                    onClick={() => handleJoinRoom(room.id)}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-center gap-4">
                        <div className="w-12 h-12 rounded-xl bg-accent/20 flex items-center justify-center text-primary">
                          <Users className="w-6 h-6" />
                        </div>
                        <div className="flex-grow">
                          <div className="flex items-center gap-2">
                            <h3 className="font-black tracking-tighter text-primary">{room.name}</h3>
                            {room.invite_only && (
                              <Badge variant="secondary" className="bg-amber-500/10 text-amber-600 text-[10px] border-none">
                                Invite only
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-sm text-muted-foreground">
                            <Users className="w-3 h-3" />
                            {room.members ?? memberCounts[room.id] ?? 0} members
                            {user && room.created_by === user.id && (
                              <span className="text-primary text-xs">· you created this room</span>
                            )}
                            {room.is_active && (
                              <span className="flex items-center gap-1 text-green-600">
                                <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                                Active
                              </span>
                            )}
                          </div>
                        </div>
                        <ChevronRight className={`w-5 h-5 ${joinedRooms.includes(room.id) ? "text-primary" : "text-muted-foreground"}`} />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>

              {/* Discussion Events */}
              <div className="mt-8">
                <h3 className="text-lg font-black tracking-tighter text-primary mb-4">Upcoming Discussions</h3>
                <div className="space-y-4">
                  {filteredEvents.filter(e => eventMatchesTab(e.event_type, "rooms")).map((event) => (
                    <Card key={event.id} className="border-border bg-card">
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-4">
                            <div className="w-12 h-12 rounded-xl bg-blue-500/10 flex items-center justify-center">
                              <BookOpen className="w-6 h-6 text-blue-600" />
                            </div>
                            <div>
                              <h4 className="font-black tracking-tighter text-primary">{event.title}</h4>
                              <p className="text-sm text-muted-foreground">{formatDate(event.event_date)}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <div className="text-right">
                              <p className="text-sm font-bold text-foreground">{event.current_participants} joined</p>
                              <p className="text-xs text-muted-foreground">{(event.max_participants ?? 0) - (event.current_participants ?? 0)} spots left</p>
                            </div>
                            <Button 
                              size="sm" 
                              className={`rounded-full ${joinedEvents.includes(event.id) ? "bg-blue-100 text-blue-600" : "bg-blue-600 text-white hover:bg-blue-700"}`}
                              onClick={() => handleJoinEvent(event.id)}
                            >
                              {joinedEvents.includes(event.id) ? "Joined" : "Join"}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>
            </TabsContent>
        </Tabs>
        </div>
      </main>
    </div>
  );
}
