import { describe, expect, it } from "vitest";
import { readAnswer } from "@/features/assistants/answer";
import {
  answerMessage,
  historyOf,
  lastQuickReplies,
  type NibMessage,
  pruneTranscript,
  readTranscript,
  storedTranscript,
} from "./transcript";

const question = (content: string, unsent = false): NibMessage => ({
  id: content,
  role: "user",
  content,
  at: "",
  ...(unsent && { unsent: { reason: "Kein Guthaben" } }),
});

describe("Nib transcript", () => {
  it("drops what is older than 30 days and keeps what it cannot date", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    const at = (iso: string): NibMessage => ({ ...question(iso), at: iso });
    const kept = pruneTranscript(
      [
        at("2026-11-20T12:00:00Z"),
        at("2026-11-21T12:00:01Z"),
        at("2026-12-20T12:00:00Z"),
        question("undated"),
      ],
      now,
    );
    expect(kept.map((message) => message.content)).toEqual([
      "2026-11-21T12:00:01Z",
      "2026-12-20T12:00:00Z",
      "undated",
    ]);
  });

  it("sends every sent message, answers with their signature, never an unsent question", () => {
    const answered = answerMessage(
      readAnswer({ response: "Hallo!", signature: "sig-1", quick_replies: ["Ja"] }, ""),
    );
    const unsigned = answerMessage(readAnswer({ response: "Ohne Signatur" }, ""));
    if (answered === null || unsigned === null) throw new Error("answers expected");
    const messages = [answered, question("Frage"), unsigned, question("Offen", true)];
    expect(historyOf(messages)).toEqual([
      { role: "assistant", content: "Hallo!", signature: "sig-1" },
      { role: "user", content: "Frage" },
      { role: "assistant", content: "Ohne Signatur" },
    ]);
    expect(lastQuickReplies([answered])).toEqual(["Ja"]);
    expect(lastQuickReplies(messages)).toEqual([]);
  });

  it("reads back what it stored and drops what it cannot read", () => {
    const answered = answerMessage(
      readAnswer(
        {
          response: "Text",
          signature: "sig",
          proposals: [{ id: "p1", action: "a", summary: "S", status: "pending", params: { x: 1 } }],
        },
        "",
      ),
    );
    if (answered === null) throw new Error("answer expected");
    const proposal = answered.proposals[0];
    if (proposal === undefined) throw new Error("proposal expected");
    // A card left while its decision was on its way is offered again.
    answered.proposals = [{ ...proposal, state: "sending" }];
    const raw = JSON.parse(
      JSON.stringify({
        ...storedTranscript([question("Frage", true), answered]),
        messages: [
          question("Frage", true),
          answered,
          { role: "system", content: "x" },
          { role: "user" },
          "kaputt",
        ],
      }),
    );
    const read = readTranscript(raw);
    expect(read).toHaveLength(2);
    expect(read[0]).toMatchObject({ role: "user", unsent: { reason: "Kein Guthaben" } });
    expect(read[1]).toMatchObject({
      role: "assistant",
      signature: "sig",
      proposals: [{ id: "p1", state: "pending", values: { x: 1 } }],
    });
    expect(readTranscript(null)).toEqual([]);
    expect(storedTranscript([])).toBeNull();
  });

  it("keeps no answer that carries nothing to show", () => {
    expect(answerMessage(readAnswer({ response: "  " }, ""))).toBeNull();
  });
});
