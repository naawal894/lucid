import { HttpException, Injectable } from "@nestjs/common";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { Atlas, Mode } from "./domain/atlas";
import { analyse, compare, independentDraw } from "./domain/guarantee";
import { casesOf } from "./domain/rules";
import * as S from "./domain/search";
import { metrics } from "./telemetry";

type Task = {
  kind: "compare" | "search" | "map" | "independent" | "conflict";
  atlas: Atlas;
  revision: string;
  mode: Mode;
  underwater?: boolean;
  beat?: number;
};
function perform(t: Task) {
  if (t.kind === "compare")
    return {
      keeper: S.keeper(t.atlas),
      ...compare(t.atlas, t.revision, t.underwater),
    };
  const a = analyse(t.atlas, t.revision, t.mode, t.underwater);
  const { policies, ...rest } = a.catalogue;
  if (t.kind === "search")
    return {
      ...a,
      catalogue: {
        ...rest,
        policies: policies.slice(0, 200),
        truncated: policies.length > 200,
      },
      refutation: a.certificate
        ? null
        : S.refute(t.atlas, t.mode, casesOf(t.atlas, t.underwater)),
    };
  if (!a.certificate) return { status: "No safe policy" };
  if (t.kind === "independent") return independentDraw(t.atlas, a.certificate);
  if (t.kind === "conflict")
    return S.conflict(t.atlas, t.mode, a.catalogue.best!.table, t.beat!);
  return S.informationMap(t.atlas, t.mode, a.catalogue.best!.table);
}
if (!isMainThread && workerData?.lucidSolver)
  parentPort!.postMessage(perform(workerData.task));

/** Searches run off the event loop: two at once, eight waiting, then 429. */
@Injectable()
export class Solver {
  private running = 0;
  private waiting: (() => void)[] = [];
  async run(task: Task): Promise<any> {
    if (this.running >= 2) {
      if (this.waiting.length >= 8)
        throw new HttpException("Analysis queue is full", 429);
      await new Promise<void>((go) => this.waiting.push(go));
    } else this.running++;
    const stop = metrics.solver.startTimer();
    try {
      return await new Promise((resolve, reject) => {
        const w = new Worker(__filename, {
          workerData: { lucidSolver: true, task },
          resourceLimits: { maxOldGenerationSizeMb: 1024 },
        });
        const timer = setTimeout(() => {
          void w.terminate();
          reject(new HttpException("Analysis exceeded 60 seconds", 503));
        }, 60_000);
        w.once("message", resolve);
        w.once("error", reject);
        w.once("exit", () => clearTimeout(timer));
      });
    } finally {
      stop();
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
