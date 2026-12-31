import { describe, expect, it } from "vitest";
import { ageFromBirthDate, approximateLocation, isAdultBirthDate, latestAdultBirthDate, readDemoProfile, writeDemoProfile } from "../src/lib/profile-safety";

describe("profile admission and privacy helpers", () => {
  const today = new Date("2026-12-31T01:00:00Z");
  it("checks the exact eighteenth birthday and rejects missing, invalid and future dates", () => {
    expect(isAdultBirthDate("2008-12-31", today)).toBe(true);
    expect(isAdultBirthDate("2009-01-01", today)).toBe(false);
    for (const input of ["", "2000-02-30", "2000-2-01", "2027-01-01", null, "not a date", "1899-12-31"]) {
      expect(isAdultBirthDate(input, today)).toBe(false);
    }
    expect(latestAdultBirthDate(today)).toBe("2008-12-31");
    expect(ageFromBirthDate("2008-02-29", new Date("2026-02-28T23:59:59Z"))).toBe(17);
    expect(ageFromBirthDate("2008-02-29", new Date("2026-03-01T00:00:00Z"))).toBe(18);
    expect(latestAdultBirthDate(new Date("2024-02-29T00:00:00Z"))).toBe("2006-02-28");
  });

  it("rounds coordinates without treating zero as missing", () => {
    expect(approximateLocation(22.3012, 70.8126)).toEqual({location_lat:22.25,location_lng:70.75});
    expect(approximateLocation(0,0)).toEqual({location_lat:0,location_lng:0});
    for (const [a,b] of [[null,23],[91,0],[0,181],[NaN,Infinity],["22",70]]) {
      expect(approximateLocation(a,b)).toEqual({location_lat:null,location_lng:null});
    }
  });

  it("isolates demo drafts by identity and never copies legacy or precise location data", () => {
    const items = new Map([["nomance_profile", JSON.stringify({id:"another", full_name:"old profile"})]]);
    const storage = {getItem:(key:string)=>items.get(key)??null, setItem:(key:string,value:string)=>void items.set(key,value)};
    expect(readDemoProfile(storage,"another")).toBeNull();
    writeDemoProfile(storage,{id:"demo-a",full_name:"Fictional",location_lat:22.3012,location_lng:70.8126});
    expect(readDemoProfile(storage,"demo-b")).toBeNull();
    expect(readDemoProfile(storage,"demo-a")).toMatchObject({id:"demo-a",full_name:"Fictional",location_lat:null,location_lng:null});
    expect(items.get("nomance_profile")).toContain("old profile");
    items.set("nomance_demo_profile_v1","not json");
    expect(readDemoProfile(storage,"demo-a")).toBeNull();
  });
});
