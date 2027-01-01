import { appendFileSync } from "node:fs";
import {
  context,
  propagation,
  Span,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import {
  BatchSpanProcessor,
  NodeTracerProvider,
  ReadableSpan,
  SimpleSpanProcessor,
  SpanExporter,
} from "@opentelemetry/sdk-trace-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { Counter, Gauge, Histogram } from "prom-client";

class FileExporter implements SpanExporter {
  constructor(private file: string) {}
  export(spans: ReadableSpan[], done: (r: { code: number }) => void) {
    appendFileSync(
      this.file,
      spans
        .map((s) =>
          JSON.stringify({
            trace: s.spanContext().traceId,
            span: s.spanContext().spanId,
            parent: s.parentSpanContext?.spanId ?? null,
            service: s.resource.attributes["service.name"],
            name: s.name,
            ms: s.duration[0] * 1e3 + s.duration[1] / 1e6,
            attributes: s.attributes,
          }),
        )
        .join("\n") + "\n",
    );
    done({ code: 0 });
  }
  async shutdown() {}
}
export function startTracing(service: string) {
  const spanProcessors = [];
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT)
    spanProcessors.push(new BatchSpanProcessor(new OTLPTraceExporter()));
  if (process.env.TRACE_FILE)
    spanProcessors.push(
      new SimpleSpanProcessor(new FileExporter(process.env.TRACE_FILE)),
    );
  new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": service }),
    spanProcessors,
  }).register();
}
/** Attributes must never hold observations, choices, worlds or credentials. */
export function traced<T>(
  name: string,
  attributes: Record<string, string | number>,
  fn: (span: Span) => Promise<T>,
  parent?: string | null,
  kind = SpanKind.INTERNAL,
): Promise<T> {
  const ctx = parent
    ? propagation.extract(context.active(), { traceparent: parent })
    : context.active();
  return trace
    .getTracer("lucid")
    .startActiveSpan(name, { attributes, kind }, ctx, async (span) => {
      try {
        return await fn(span);
      } catch (e) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw e;
      } finally {
        span.end();
      }
    });
}
export function traceparent() {
  const carrier: { traceparent?: string } = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ?? null;
}
export const metrics = {
  http: new Histogram({
    name: "lucid_http_seconds",
    help: "HTTP latency",
    labelNames: ["method", "route", "status"],
    buckets: [0.005, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  }),
  lock: new Histogram({
    name: "lucid_lock_wait_seconds",
    help: "Wait for the per-dive lock",
    buckets: [0.001, 0.005, 0.02, 0.1, 0.5, 2],
  }),
  cache: new Counter({
    name: "lucid_cache_reads_total",
    help: "Snapshot reads",
    labelNames: ["result"],
  }),
  decisions: new Counter({
    name: "lucid_decisions_total",
    help: "Accepted decisions",
    labelNames: ["action"],
  }),
  solver: new Histogram({
    name: "lucid_solver_seconds",
    help: "Guarantee calculation",
    buckets: [0.01, 0.05, 0.25, 1, 5, 20],
  }),
  projected: new Counter({
    name: "lucid_projections_total",
    help: "Stream messages handled",
    labelNames: ["result"],
  }),
  gauge: (name: string, help: string) => new Gauge({ name, help }),
};
