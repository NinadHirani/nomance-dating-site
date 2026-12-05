import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import OpenAI from "openai";
import { requireUser, enforceRateLimit, isGuestRequest, getSupabaseAdmin, resolveApiRouteMode, bindProfileUserId } from "@/lib/api-auth";

// Prevent Next.js from pre-rendering this route at build time
export const dynamic = "force-dynamic";

// Small stable string hash for deterministic fallback selection.
function stableHash(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action, type, bio, message, conversationHistory = [] } = body;
    const requestType = action || type;

    // Phase 4 (D8) + security review: the demo path requires the EXPLICIT
    // guest-mode cookie. A missing admin configuration alone is never
    // permission for demo: requireUser returns 503 when Supabase is not
    // configured, so non-guest callers get Service unavailable, never demo data.
    let sessionUserId: string | null = null;
    let guestRequest = false;
    const mode = resolveApiRouteMode(request, Boolean(getSupabaseAdmin()));
    if (mode.kind === "guest") {
      guestRequest = true;
      const limited = await enforceRateLimit(request, "coach-demo", 10, 60000);
      if (limited) return limited;
    } else if (mode.kind === "authenticated") {
      const auth = await requireUser(request);
      if ("response" in auth) return auth.response;
      const limited = await enforceRateLimit(request, "coach", 20, 60000, auth.context.userId);
      if (limited) return limited;
      sessionUserId = auth.context.userId;
    } else {
      return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
    }

    // Input caps mirror the DB constraints (phase1 migration + phase4 posts cap).
    if (typeof bio === "string" && bio.length > 2000) {
      return NextResponse.json({ error: "Bio too long (max 2000 chars)" }, { status: 400 });
    }
    if (typeof message === "string" && message.length > 4000) {
      return NextResponse.json({ error: "Message too long (max 4000 chars)" }, { status: 400 });
    }
    if (!Array.isArray(conversationHistory) || conversationHistory.length > 50) {
      return NextResponse.json({ error: "conversationHistory too long (max 50 items)" }, { status: 400 });
    }

    const hasOpenAI = Boolean(process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.includes("your-api-key"));
    // PAID-API GATE (security review round 3): the guest cookie is
    // client-forgeable and the in-memory limiter is per-instance, so neither
    // can be trusted to protect the owner's OpenAI spend. Guest requests
    // NEVER reach the OpenAI path: they get deterministic local fallback
    // responses whether or not OPENAI_API_KEY exists. OpenAI-backed answers
    // require a real authenticated session user; the IP/user rate limits
    // remain defense in depth, not the payment control.
    const openai = hasOpenAI && !guestRequest ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

    if (requestType === "analyze_bio") {
      if (openai) {
        try {
          const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              {
                role: "system",
                content: `You are a dating profile coach. Constructive feedback on dating bios: authenticity, specific details, hobbies, inviting tone, no cynicism. Return JSON { "tips": string[], "improved": string }`,
              },
              {
                role: "user",
                content: `Please analyze this dating bio and provide 3 specific tips for improvement, then provide a revised version:\n\n"${bio}"`,
              },
            ],
          });

          const content = response.choices[0].message.content || "{}";
          const parsed = JSON.parse(content.replace(/```json|```/g, "").trim());

          return NextResponse.json({
            tips: parsed.tips || [],
            improved: parsed.improved || "",
          });
        } catch (openaiErr) {
          console.warn("OpenAI bio analysis fallback:", openaiErr);
        }
      }

      // Intelligent heuristic fallback
      return NextResponse.json({
        tips: [
          "Anchor your bio in specific sensory details: instead of saying 'I love outdoors', mention your favorite morning trail or coffee spot.",
          "Include an inviting conversation hook at the end, such as your current debate or hot take.",
          "Highlight your core values and intentions early so matches know what brings you joy."
        ],
        improved: bio 
          ? `${bio.trim()}\n\nAsk me about my latest sourdough attempt or tell me the best live show you've ever seen!`
          : "Curious conversationalist and weekend espresso explorer. When I'm not cycling coastal trails, you can find me testing out new recipes or browsing indie bookstores. Looking for someone genuine with a great sense of humor."
      });
    }

    if (requestType === "analyze_photos") {
      if (openai) {
        try {
          const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              {
                role: "system",
                content: `You are a dating profile photo coach. Help users understand what categories of photos work best. Return JSON { "tips": string[], "scores": object }`,
              },
              {
                role: "user",
                content: `Provide 4-5 actionable tips for building a strong dating photo set and category scores.`,
              },
            ],
          });

          const content = response.choices[0].message.content || "{}";
          const parsed = JSON.parse(content.replace(/```json|```/g, "").trim());

          return NextResponse.json({
            tips: parsed.tips || [],
            scores: parsed.scores || {},
          });
        } catch (openaiErr) {
          console.warn("OpenAI photo analysis fallback:", openaiErr);
        }
      }

      return NextResponse.json({
        tips: [
          "Lead with a crisp, solo headshot featuring natural daylight and an authentic smile.",
          "Include at least one full-body shot in a relaxed, everyday setting.",
          "Add an action photo showing you immersed in a favorite passion or pastime.",
          "Avoid heavy filters, hats, or sunglasses in your primary three photos."
        ],
        scores: {
          headshot: 95,
          full_body: 90,
          activity: 88,
          social: 82,
          genuine_smile: 100
        }
      });
    }

    if (requestType === "chat") {
      if (openai) {
        try {
          // Profile context is bound to the authenticated session user only.
          // A client-supplied userId is ignored (bindProfileUserId), so no
          // caller can read another user's profile context into the prompt.
          // Guest/demo callers have no session and get no profile context.
          let profile = null;
          const contextUserId = bindProfileUserId(sessionUserId, body.userId);
          if (contextUserId) {
            try {
              const supabaseAdmin = getSupabaseAdmin();
              if (supabaseAdmin) {
                const { data } = await supabaseAdmin.from("profiles").select("*").eq("id", contextUserId).single();
                profile = data;
              }
            } catch (e) {}
          }

          const systemPrompt = `You are Aura Coach, a warm, emotionally intelligent dating and relationship advisor. Keep responses conversational, concise, and practical.${profile ? ` User values: ${profile.values?.join(", ")}, intent: ${profile.intent}` : ""}`;

          const messages = [
            ...(conversationHistory || []),
            { role: "user" as const, content: message || "Hello" },
          ];

          const response = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            messages: [
              { role: "system", content: systemPrompt },
              ...messages,
            ],
          });

          const assistantMessage = response.choices[0].message.content || "";
          return NextResponse.json({
            message: assistantMessage,
            response: assistantMessage,
          });
        } catch (openaiErr) {
          console.warn("OpenAI chat fallback:", openaiErr);
        }
      }

      // Thoughtful, context-rich fallback advice. Selection is deterministic
      // (hash of the message + history length), not random, so the same
      // conversation state always yields the same response and the fallback
      // path is testable and reproducible.
      const advicePool = [
        "The best dating profiles aren't about pleasing everyone—they act like a beacon for the right person. What's one passion or quirk you'd love your future partner to appreciate?",
        "When messaging matches, try picking one specific detail from their photos or prompts and asking an open question. For instance: 'I noticed your photo at the pottery wheel—how long did it take to master centering?'",
        "Dating should feel energizing rather than exhausting. If a conversation feels one-sided after 3-4 exchanges, it's okay to redirect your energy to matches who invest reciprocal effort.",
        "A clear intention doesn't scare away the right people; it filters out mismatched expectations early. Celebrate knowing what you're looking for!"
      ];
      const selected = advicePool[stableHash(`${message ?? ""}|${(conversationHistory || []).length}`) % advicePool.length];

      return NextResponse.json({
        message: selected,
        response: selected,
      });
    }

    return NextResponse.json({ error: "Invalid request type" }, { status: 400 });
  } catch (error: unknown) {
    console.error("Coach API error:", error);
    return NextResponse.json({ error: "Coach is unavailable right now. Please try again." }, { status: 500 });
  }
}
