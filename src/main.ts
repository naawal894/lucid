import "reflect-metadata";
import { startTracing, metrics, traced } from "./telemetry";
startTracing("lucid-api");
import {
  Controller,
  Get,
  Header,
  Module,
  ServiceUnavailableException,
  ValidationPipe,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import {
  json,
  NextFunction,
  Request,
  Response,
  static as files,
} from "express";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { collectDefaultMetrics, register } from "prom-client";
import { SpanKind } from "@opentelemetry/api";
import { ArchiveController } from "./archive";
import { AtlasController, AtlasService } from "./atlas";
import { AuthController, loadCredentials, SessionGuard } from "./auth";
import { redis } from "./cache";
import { connect, db } from "./database";
import { DiveController, DiveService } from "./dive";
import { JobController } from "./jobs";
import { Solver } from "./solver";

const node = process.env.NODE_NAME || hostname();
@Controller()
class OpsController {
  @Get("health") live() {
    return { ok: true, node };
  }
  @Get("ready") async ready() {
    try {
      await db.query("SELECT 1");
    } catch {
      throw new ServiceUnavailableException("Database unavailable");
    }
    return { ok: true, node, cache: redis.isReady ? "ready" : "bypassed" };
  }
  @Get("metrics")
  @Header("Content-Type", "text/plain; version=0.0.4")
  metrics() {
    return register.metrics();
  }
}
@Module({
  providers: [Solver, AtlasService],
  controllers: [AtlasController],
  exports: [AtlasService],
})
class AtlasModule {}
@Module({
  imports: [AtlasModule],
  providers: [DiveService],
  controllers: [DiveController, ArchiveController, JobController],
})
class TheatreModule {}
@Module({
  imports: [AtlasModule, TheatreModule],
  providers: [SessionGuard],
  controllers: [AuthController, OpsController],
})
class AppModule {}

async function main() {
  loadCredentials();
  await connect();
  void redis.connect().catch(() => {});
  collectDefaultMetrics();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: ["warn", "error"],
  });
  app.disable("x-powered-by");
  app.use((req: Request, res: Response, next: NextFunction) => {
    const request = randomUUID();
    const stop = metrics.http.startTimer();
    res.setHeader("X-Request-Id", request);
    res.setHeader("X-Node", node);
    res.setHeader("X-Content-Type-Options", "nosniff");
    const api = /^\/(api|login|session)/.test(req.path);
    if (api) res.setHeader("Cache-Control", "no-store");
    const done = new Promise<void>((r) => res.once("close", r));
    void done.then(() => {
      if (req.path.endsWith("/feed")) return;
      const route = String(req.route?.path ?? "static");
      const seconds = stop({
        method: req.method,
        route,
        status: String(res.statusCode),
      });
      if (api)
        console.log(
          JSON.stringify({
            request,
            node,
            method: req.method,
            route,
            status: res.statusCode,
            seconds,
          }),
        );
    });
    if (!api) return next();
    void traced(
      `HTTP ${req.method}`,
      { node },
      async (span) => {
        next();
        await done;
        span.setAttribute("http.route", String(req.route?.path ?? ""));
        span.setAttribute("http.status_code", res.statusCode);
      },
      req.header("traceparent"),
      SpanKind.SERVER,
    );
  });
  app.use(json({ limit: "128kb" }));
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.use(files("public"));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const page = resolve("public/index.html");
    if (
      req.method === "GET" &&
      !/^\/(api|login|session|health|ready|metrics)(\/|$)/.test(req.path) &&
      !req.path.includes(".") &&
      existsSync(page)
    )
      return res.sendFile(page);
    next();
  });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT || 3000);
  await app.listen(port, process.env.HOST || "127.0.0.1");
  console.log(JSON.stringify({ event: "ready", node, port }));
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
