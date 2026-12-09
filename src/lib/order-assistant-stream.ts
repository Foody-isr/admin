import type { AssistantPreview } from "@/lib/api";

export const assistantEventMediaType = "text/event-stream";

/** Read visible text incrementally and return the authoritative recommendation. */
export async function readOrderAssistantStream(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
): Promise<AssistantPreview> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let pending = "";
  let event = "";
  let data: string[] = [];

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Incomplete assistant response");
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) throw new Error("Assistant response is too large");

      const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
      pending = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line.startsWith("event:")) {
          event = line.slice(6).trimStart();
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        } else if (line === "") {
          if (event === "error") throw new Error("Assistant unavailable");
          if (event === "delta" || event === "done") {
            const payload = JSON.parse(data.join("\n"));
            if (event === "done") {
              if (typeof payload?.message !== "string") throw new Error("Invalid assistant response");
              return payload as AssistantPreview;
            }
            if (typeof payload?.text !== "string") throw new Error("Invalid assistant text");
            onText(payload.text);
          }
          event = "";
          data = [];
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
