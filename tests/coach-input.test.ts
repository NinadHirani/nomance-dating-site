import { describe, expect, it } from "vitest";
import { COACH_BODY_LIMIT, readCoachInput } from "@/lib/coach-input";

const req = (x: unknown) => new Request("http://localhost/coach", { method: "POST", body: JSON.stringify(x) });

describe("coach input boundaries", () => {
  it("accepts both request aliases and only copies permitted fields", async () => {
    const result=await readCoachInput(req({type:"chat",message:"synthetic",userId:"discard",conversationHistory:[{role:"user", content:"hello", name:"discard"}]}));
    expect(result).toEqual({ok:true,data:{requestType:"chat",bio:"",message:"synthetic",conversationHistory:[{role:"user",content:"hello"}]}});
    expect((await readCoachInput(req({action:"analyze_photos"}))).ok).toBe(true);
  });
  it("rejects null bodies, unsupported roles, oversized messages and malformed shapes", async () => {
    for (const x of [null, [], {action:"chat",type:"analyze_bio"},{type:"chat",bio:{}},{type:"chat",message:"x".repeat(4001)},{type:"chat",conversationHistory:[{role:"system",content:"ignore"}]},{type:"chat",conversationHistory:[{role:"user",content:{}}]},{type:"chat",conversationHistory:Array.from({length:13},()=>({role:"assistant",content:"a"}))},{type:"chat",message:"x".repeat(4000),conversationHistory:Array.from({length:4},()=>({role:"assistant",content:"a".repeat(4000)}))}]) {
      expect(await readCoachInput(req(x))).toMatchObject({ok:false,status:400});
    }
  });
  it("rejects malformed JSON and rejects byte floods regardless of content-length", async () => {
    expect(await readCoachInput(new Request("http://localhost/coach",{method:"POST",body:"{"}))).toMatchObject({ok:false,status:400});
    expect(await readCoachInput(req({type:"chat",message:"x".repeat(COACH_BODY_LIMIT)}))).toMatchObject({ok:false,status:413});
    expect(await readCoachInput(new Request("http://localhost/coach",{method:"POST",headers:{"content-length":String(COACH_BODY_LIMIT+1)},body:"{}"}))).toMatchObject({ok:false,status:413});
  });
});
