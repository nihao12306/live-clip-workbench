import type { ReviewJob } from "../shared/jianying-review";

/** One writer per clip. Retain the last result for each output until the next run. */
export class ReviewJobs {
  private readonly jobs = new Map<string, ReviewJob>();

  list(id: string, now = Date.now()): ReviewJob[] {
    return [...this.jobs.values()].filter(job => job.candidateId === id)
      .map(job => ({...job, elapsedSec: Math.max(0, ((job.finishedAt ?? now) - job.startedAt) / 1000)}));
  }

  async run<T extends { message: string }>(id: string, kind: ReviewJob["kind"], task: () => Promise<T>): Promise<T> {
    if (this.list(id).some(job => job.state === "running")) throw new Error("这条成片正在重出，请完成后再试。");
    const job: ReviewJob = {
      candidateId: id, kind, state: "running", startedAt: Date.now(), elapsedSec: 0,
      message: kind === "clip" ? "正在合成成片" : "正在处理人像与双封面",
    };
    this.jobs.set(kind + ":" + id, job);
    try {
      const result = await task();
      job.state = "done";
      job.message = result.message;
      return result;
    } catch (error) {
      job.state = "failed";
      job.message = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      job.finishedAt = Date.now();
    }
  }
}
