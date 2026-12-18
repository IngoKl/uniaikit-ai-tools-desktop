import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MOCK_PLATFORM_URL } from "@/platform/browser";
import { mockServer } from "@/test/renderApp";
import {
  DICTATION_CLEANUP_TOOL,
  DICTATION_TRANSCRIPTION_TOOL,
  MOCK_TRANSCRIPT,
  mockCleanup,
} from "./dictation";

beforeAll(() => mockServer.listen({ onUnhandledFrame: "error" }));
afterEach(() => mockServer.resetHandlers());
afterAll(() => mockServer.close());

const AUTH = { Authorization: "Bearer test-token" };

/** A tiny WAV, as the native core builds it in memory. */
function wav(): Uint8Array {
  const bytes = new Uint8Array(46);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
  return bytes;
}

type Part =
  | { name: string; value: string; contentType?: string }
  | { name: string; filename: string; contentType: string; bytes: Uint8Array };

/** A `multipart/form-data` body built by hand, as the native core builds it (`runs::Form`). */
function multipart(parts: Part[]): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = "uniaikit-test";
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    const file = "filename" in part ? `; filename="${part.filename}"` : "";
    const type = part.contentType ? `Content-Type: ${part.contentType}\r\n` : "";
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"${file}\r\n${type}\r\n`,
      ),
    );
    chunks.push("bytes" in part ? part.bytes : encoder.encode(part.value));
    chunks.push(encoder.encode("\r\n"));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

const wavPart: Part = {
  name: "files",
  filename: "diktat.wav",
  contentType: "audio/wav",
  bytes: wav(),
};

/** `createRun`, then the run's events until `done`, as the core reads them. */
async function run(
  parts: Part[],
  headers: Record<string, string> = AUTH,
): Promise<{ status: number; events: [string, unknown][] }> {
  const { body, contentType } = multipart(parts);
  const created = await fetch(`${MOCK_PLATFORM_URL}/api/v1/runs/`, {
    method: "POST",
    headers: { ...headers, "Content-Type": contentType },
    body,
  });
  if (created.status !== 202) return { status: created.status, events: [] };
  const { run } = (await created.json()) as { run: { events_url: string } };
  const stream = await fetch(`${MOCK_PLATFORM_URL}${run.events_url}`, { headers: AUTH });
  const events = (await stream.text())
    .split("\n\n")
    .filter((frame) => frame.includes("event: "))
    .map((frame): [string, unknown] => {
      const lines = frame.split("\n");
      const event = lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "";
      const data = lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "null";
      return [event, JSON.parse(data)];
    });
  return { status: created.status, events };
}

describe("mock runs for dictation through the platform", () => {
  it("recognizes a WAV recording with transcription-v1", async () => {
    const { status, events } = await run([
      { name: "tool_id", value: DICTATION_TRANSCRIPTION_TOOL },
      { name: "source", value: "dictation" },
      {
        name: "fields",
        value: JSON.stringify({ processing_level: "light" }),
        contentType: "application/json",
      },
      wavPart,
    ]);
    expect(status).toBe(202);
    expect(events.map(([type]) => type)).toEqual(["status", "result", "done"]);
    expect(events[1]?.[1]).toMatchObject({ result: { markdown: MOCK_TRANSCRIPT } });
    expect(events[2]?.[1]).toMatchObject({ status: "succeeded" });
  });

  it("refuses a recognition without a WAV file", async () => {
    const { status } = await run([
      { name: "tool_id", value: DICTATION_TRANSCRIPTION_TOOL },
      { name: "text", value: "kein Ton" },
    ]);
    expect(status).toBe(400);
  });

  it("tidies only text with dictation-cleanup-v1", async () => {
    const { status, events } = await run([
      { name: "tool_id", value: DICTATION_CLEANUP_TOOL },
      { name: "source", value: "dictation" },
      { name: "text", value: MOCK_TRANSCRIPT },
    ]);
    expect(status).toBe(202);
    expect(events[1]?.[1]).toMatchObject({
      result: { markdown: "Das ist ein diktierter Testsatz." },
    });

    const withFile = await run([
      { name: "tool_id", value: DICTATION_CLEANUP_TOOL },
      { name: "text", value: MOCK_TRANSCRIPT },
      wavPart,
    ]);
    expect(withFile.status).toBe(400);
  });

  it("asks for a token like every run", async () => {
    const { status } = await run(
      [
        { name: "tool_id", value: DICTATION_CLEANUP_TOOL },
        { name: "text", value: "hallo" },
      ],
      {},
    );
    expect(status).toBe(401);
  });

  it("leaves other tools' runs to the general handler", async () => {
    const { status, events } = await run([
      { name: "tool_id", value: "summary-v1" },
      { name: "text", value: "Ein langer Text." },
    ]);
    expect(status).toBe(202);
    expect(events.at(-1)?.[0]).toBe("done");
  });

  it("cleans filler words out in the mock's cleanup", () => {
    expect(mockCleanup("ähm hallo äh welt")).toBe("Hallo welt.");
    expect(mockCleanup("äh ähm")).toBe("");
  });
});
