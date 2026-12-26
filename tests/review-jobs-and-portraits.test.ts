import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ReviewJobs } from "../src/main/review-jobs";
import { storeTeacherPortrait, teacherPortraits } from "../src/main/asset-library";
import { buildRouteACoverHtml } from "../src/main/auto-production-cover";

describe("main-process review jobs", () => {
  afterEach(() => vi.useRealTimers());
  it("retains completion times across tab absences and excludes simultaneous writes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const jobs = new ReviewJobs();
    let finish!: () => void;
    const first = jobs.run("a", "clip", () => new Promise<{message:string}>(resolve => {
      finish = () => resolve({message:"成功"});
    }));
    vi.setSystemTime(3100);
    expect(jobs.list("a")[0]).toMatchObject({state:"running", elapsedSec:2.1});
    expect(jobs.list("b")).toEqual([]);
    await expect(jobs.run("a","cover",async()=>({message:"冲突"}))).rejects.toThrow("正在重出");
    finish();
    await first;
    vi.setSystemTime(26000);
    expect(jobs.list("a")[0]).toMatchObject({state:"done", finishedAt:3100, elapsedSec:2.1});
    await jobs.run("a","cover",async()=>({message:"完成"}));
    expect(jobs.list("a").map(j => j.kind)).toEqual(["clip","cover"]);
  });
  it("shows an error until the next attempt", async () => {
    const jobs = new ReviewJobs();
    await expect(jobs.run("a","cover",async()=>{throw new Error("共享盘断连");})).rejects.toThrow();
    expect(jobs.list("a")[0]).toMatchObject({state:"failed",message:"共享盘断连"});
    await jobs.run("a","cover",async()=>({message:"已连接"}));
    expect(jobs.list("a")[0]?.state).toBe("done");
  });
});

describe("teacher portrait storage", () => {
  it("never overwrites or mixes teachers even on simultaneous saves", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(),"portraits-"));
    try {
      const file = path.join(dir,"frame.png");
      await fs.writeFile(file,"png fixture");
      await Promise.all([storeTeacherPortrait(dir,"甲",file), storeTeacherPortrait(dir,"甲",file)]);
      const paths = await teacherPortraits(dir,"甲");
      expect(new Set(paths).size).toBe(2);
      expect(paths.every(p=>path.dirname(p)===path.join(dir,"_素材库","老师形象库","甲"))).toBe(true);
      expect(await teacherPortraits(dir,"甲乙")).toEqual([]);
      await expect(teacherPortraits(dir,"../甲")).rejects.toThrow("确认");
      await expect(teacherPortraits(dir,"未分老师")).rejects.toThrow("确认");
    } finally {
      await fs.rm(dir,{recursive:true,force:true});
    }
  });
  it("distinguishes a disconnected drive from an empty folder", async () => {
    await expect(teacherPortraits("","甲")).rejects.toThrow("重新连接");
  });
  it.each(["portrait","landscape"] as const)("applies all four adjustments to %s",orientation=>{
    const opts={orientation,fontCss:"",cutoutDataUrl:"data:image/png;base64,",mainHeadline:"标题",subHeadline:"副题"};
    const html=buildRouteACoverHtml({...opts,personScale:1.2,personOffset:-45,mainSizeDelta:6,subSizeDelta:-2});
    expect(html).toContain("translateX(-45px) scale(1.2)");
    const sizes=(s:string)=>[...s.matchAll(/font-size:(\d+)px/g)].map(m=>Number(m[1]));
    const before=sizes(buildRouteACoverHtml(opts));
    expect(sizes(html)).toEqual([before[0]!+6,before[1]!-2]);
    expect(html).toContain("#3B1510");
    expect(html).toContain("font-style:italic");
  });
  it("bundles both WASM variants, graph, model and license offline", async () => {
    const pkg=JSON.parse(await fs.readFile("package.json","utf8"));
    const resource=pkg.build.extraResources.find((r:{to:string})=>r.to==="live-clip-assets/selfie");
    expect(resource.filter).toEqual(expect.arrayContaining(["*.wasm","*.js","*.tflite","*.binarypb"]));
    for(const suffix of [".js",".binarypb",".tflite","_solution_simd_wasm_bin.wasm","_solution_wasm_bin.wasm"]) {
      expect((await fs.stat(path.join(resource.from,"selfie_segmentation"+suffix))).size).toBeGreaterThan(100);
    }
    expect(await fs.readFile("vendor/live-clip-assets/MediaPipe-LICENSE.txt","utf8")).toContain("Apache License");
  });
});
