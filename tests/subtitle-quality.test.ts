import { afterEach, describe, expect, it, vi } from "vitest";
import { semanticLines } from "../src/shared/subtitle-lines";
import { splitBalancedSubtitleLines, buildTimedSubtitleCues, subtitleSrt, correctedCue } from "../src/main/auto-production-cut";
import { acceptCaptionCorrection, planLiveClipDisplayJson } from "../src/main/auto-production-liveclip";
import { parseSrtCaptions } from "../src/main/jianying-review-service";
import { listKnownCrestNames } from "../src/main/asset-library";
import { formatProjectCuesToSrt } from "../src/main/review-rerender";
import type { LiveClipProjectData } from "../src/main/auto-production-liveclip";

describe("semantic subtitle breaks", () => {
  it("keeps every bundled university whole, including at a bad midpoint", () => {
    const schools = listKnownCrestNames();
    expect(schools.length).toBeGreaterThanOrEqual(147);
    for (const name of schools) {
      expect(splitBalancedSubtitleLines("如果你想报考" + name + "就要考虑清楚", 9)
        .some(line => line.includes(name)), name).toBe(true);
    }
  });

  it("prefers a real 220ms breath even under the width limit", () => {
    const words = [
      {text:"选择专业", startSec:1, endSec:2},
      {text:"考虑兴趣", startSec:2.22, endSec:3},
    ];
    const {cues} = buildTimedSubtitleCues([{unitId:"x", startSec:1,endSec:3,
      sourceWords:words,hasWordTimings:true,isHook:false,text:"选择专业考虑兴趣"}]);
    expect(cues.map(c=>c.text)).toEqual(["选择专业","考虑兴趣"]);
    expect(cues[1]!.startSec).toBeCloseTo(1.22);
    expect(cues[1]!.charTimings?.[0]?.startSec).toBeCloseTo(1.22);
  });

  it("never strands short tails or splits a supplied term, percentage or score", () => {
    const term = "生物医学工程";
    const lines = splitBalancedSubtitleLines("考了620分能报985吗比如生物医学工程大约8-9%吧", 10,
      [{text:term,startSec:1,endSec:2}]);
    for (const token of ["620分","985",term,"8-9%"]) expect(lines.some(line=>line.includes(token))).toBe(true);
    expect(lines.every(line=>line.length >= 4)).toBe(true);
    expect(lines.join("")).toBe("考了620分能报985吗比如生物医学工程大约8-9%吧");
  });

  it("honors authored line breaks in the canvas, SRT and review transcript", () => {
    const caption = "第一行\n以及第二行\n\n最后一行";
    expect(semanticLines(caption,4)).toEqual(caption.split("\n"));
    const srt = formatProjectCuesToSrt([{start:0,stop:2,end:2.12,caption,upper:"特效\n标题"}] as LiveClipProjectData["cues"]);
    expect(parseSrtCaptions(srt)[0]).toEqual({start:0,end:2,text:caption});
  });
});

describe("spoken corrections", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([["双飞院校","双非院校"],["大家的通点","大家的痛点"],["中国法政法大学","中国政法大学"]])("accepts local correction %s", (before,after)=>{
    expect(acceptCaptionCorrection(before,after)).toBe(after);
  });

  it.each([["不推荐这个专业","推荐这个专业"],["成绩620分","成绩660分"],["你觉得该怎么选","择校黄金法则"],["这个专业很好","这个专业很好非常适合你"],["为什么要考虑就业","总结：考虑就业"],["保留原话",""]])("rejects changes to %s", (before,after)=>{
    expect(acceptCaptionCorrection(before,after)).toBe(before);
  });

  it("distinguishes travel from university admissions and protects valid schools", () => {
    expect(acceptCaptionCorrection("往返双飞机票","往返双非机票","大学")).toBe("往返双飞机票");
    expect(acceptCaptionCorrection("我推荐中国政法大学","我推荐中国农业大学")).toBe("我推荐中国政法大学");
  });

  it("preserves the time of words following a duplicate syllable", () => {
    const text = "中国法政法大学";
    const source = {id:1, startSec:0, endSec:7, isHook:false, text,
      charTimings:[...text].map((ch,i)=>({ch,startSec:i,endSec:i+1}))};
    const fixed = correctedCue(source, "中国政法大学");
    expect(fixed.charTimings?.map(t=>t.ch).join("")).toBe(fixed.text);
    expect(fixed.charTimings?.at(-2)?.startSec).toBe(5);
    expect(fixed.endSec).toBe(7);
    expect(source.text).toBe(text);
  });

  it("keeps accepted captions even without an upper card or on a spanning cue",async ()=>{
    const cues = ["我们学中国法政法","这是通点","口播不能重写"].map((text,i)=>({
      id:i+1,text,startSec:i,endSec:i+1,isHook:false
    }));
    const edits = {"1":{caption:"我们学中国政法",upper:"院校选择",spanEndCue:2,style:"plain"},
      "2":{caption:"这是痛点"},"3":{caption:"标题：新选择"}};
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({choices:[{message:{content:JSON.stringify({edits})}}]})));
    const plan = await planLiveClipDisplayJson({title:"升学",teacher:"",cues,blackBandMode:true,
      llm:{baseUrl:"https://example.invalid",apiKey:"fixture",model:"fixture"}});
    expect(plan.source).toBe("ai");
    const corrected = cues.map(c=>({...c,text:plan.edits[c.id]!.caption!}));
    expect(parseSrtCaptions(subtitleSrt(corrected)).map(x=>x.text)).toEqual(["我们学中国政法","这是痛点","口播不能重写"]);
    expect(corrected.map(c=>c.startSec)).toEqual([0,1,2]);
  });
});
