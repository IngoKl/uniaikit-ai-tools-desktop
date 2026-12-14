import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/errors";
import { canUndo, readAnswer, readProposal, readSuggestion, safeLink } from "./answer";
import { afterDecision, afterUndo, approvalBody } from "./decisions";

const t = ((key: string) => key) as never;

describe("assistant answers", () => {
  it("reads an answer field by field and drops what it does not know", () => {
    const answer = readAnswer(
      {
        response: "Antwort",
        signature: "sig",
        proposals: [
          { id: "p1", action: "a", summary: "S", status: "pending" },
          { nope: 1 } as never,
        ],
        activities: [
          { id: "a1", action: "x", state: "applied", summary: "Erledigt", link: "javascript:x" },
        ],
        suggestions: [{ id: "t1", name: "Werkzeug", full_url: "//evil.example/" }, { id: "x" }],
        quick_replies: ["Ja", "  ", 3 as never],
        notices: ["Hinweis"],
        unlocked_achievements: [{ title: "Erfolg", icon: "🎉" }, { icon: "x" }],
        pending_level_ups: [{ title: "Stufe 2" }],
        future_field: { anything: true },
      },
      "Fallback",
    );
    expect(answer.response).toBe("Antwort");
    expect(answer.proposals.map((p) => p.id)).toEqual(["p1"]);
    expect(answer.activities[0]?.link).toBeNull();
    expect(answer.suggestions).toEqual([
      { id: "t1", name: "Werkzeug", description: "", icon: null, webPath: null },
    ]);
    expect(answer.quickReplies).toEqual(["Ja"]);
    expect(answer.notices).toEqual(["Hinweis"]);
    expect(answer.rewards.map((r) => r.title)).toEqual(["Erfolg", "Stufe 2"]);
    expect(readAnswer(undefined, "Fallback").response).toBe("Fallback");
  });

  it("keeps only http(s) links and paths on the instance", () => {
    expect(safeLink("https://platform.mock/x")).toBe("https://platform.mock/x");
    expect(safeLink("mailto:a@b.de")).toBeNull();
    expect(readSuggestion({ name: "A", full_url: "/tools/a/" })?.webPath).toBe("/tools/a/");
  });

  it("maps decisions as the web card does", () => {
    const proposal = readProposal({
      id: "p1",
      action: "a",
      summary: "S",
      status: "pending",
      fields: [
        { name: "text", label: "Text", type: "textarea" },
        { name: "send", label: "Senden", type: "checkbox" },
        { name: "odd", label: "?", type: "unknown" },
      ],
      params: { text: "Hallo" },
      rows: [{ key: "r1", label: "Eins" }, { key: "r2" }],
    });
    if (proposal === null) throw new Error("proposal expected");
    expect(proposal.fields.map((f) => f.name)).toEqual(["text", "send"]);
    expect(approvalBody({ ...proposal, selected: ["r2"] })).toEqual({
      decision: "approve",
      params: { text: "Hallo", send: false },
      rows: ["r2"],
    });

    const applied = afterDecision(t, proposal, {
      ok: {
        success: true,
        status: "applied",
        message: "Gemacht",
        link: null,
        activity: {
          id: "p1",
          action: "a",
          state: "applied",
          summary: "",
          link: "https://x.example/",
          undo_until: "2099-01-01T00:00:00Z",
        },
      },
    });
    expect(applied).toMatchObject({
      state: "applied",
      outcome: { message: "Gemacht", link: "https://x.example/" },
    });
    expect(canUndo(applied.outcome?.undoUntil ?? null, Date.now())).toBe(true);

    const decided = new ApiError({
      status: 409,
      code: "proposal_not_pending",
      detail: "",
      extra: { status: "dismissed" },
    });
    expect(afterDecision(t, proposal, { error: decided }).state).toBe("dismissed");
    const gone = new ApiError({ status: 404, code: "proposal_not_found", detail: "" });
    expect(afterDecision(t, proposal, { error: gone }).state).toBe("closed");
    const failed = new ApiError({ status: 502, code: "action_failed", detail: "Ging nicht." });
    expect(afterDecision(t, proposal, { error: failed })).toMatchObject({
      state: "failed",
      notice: "Ging nicht.",
    });

    const expired = new ApiError({ status: 410, code: "undo_expired", detail: "" });
    const undo = afterUndo(t, applied, { error: expired });
    expect(undo.undone).toBe(false);
    expect(undo.item.outcome?.undoUntil).toBeNull();
  });
});
