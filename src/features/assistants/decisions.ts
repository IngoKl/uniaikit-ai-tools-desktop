/**
 * Deciding an assistant's cards (`decideProposal`, contract 1.2.0): approve,
 * reject or undo, and what each answer means for the card. The mapping
 * follows the web's proposal card (`proposal-card.js`): a card the server no
 * longer knows is „abgeschlossen“, an already decided one takes the
 * server's state, anything else keeps the card open with the reason.
 */
import type { TFunction } from "i18next";
import { useCallback } from "react";
import { unwrap } from "@/api/client";
import { isApiError } from "@/api/errors";
import type { ProposalDecided, ProposalDecision } from "@/api/types";
import { useServices } from "@/app/services";
import { errorMessage } from "@/lib/errorMessage";
import { type CardActivity, type CardProposal, type ProposalState, safeLink } from "./answer";

export function useDecideProposal() {
  const { api } = useServices();
  return useCallback(
    (proposalId: string, body: ProposalDecision): Promise<ProposalDecided> =>
      unwrap(
        api.POST("/api/v1/proposals/{proposal_id}/", {
          params: {
            path: { proposal_id: proposalId },
            header: { "Idempotency-Key": crypto.randomUUID() },
          },
          body,
        }),
      ),
    [api],
  );
}

/** The body of „Ausführen“: the visible fields' values and a batch's kept rows. */
export function approvalBody(proposal: CardProposal): ProposalDecision {
  const params: Record<string, unknown> = {};
  for (const field of proposal.fields) {
    params[field.name] = proposal.values[field.name] ?? (field.type === "checkbox" ? false : "");
  }
  return {
    decision: "approve",
    params,
    ...(proposal.rows !== null && { rows: [...proposal.selected] }),
  };
}

function stateOf(status: unknown): ProposalState {
  return status === "applied" || status === "dismissed" || status === "undone" ? status : "closed";
}

/** The card after an answer to `approve` or `reject`. */
export function afterDecision(
  t: TFunction,
  proposal: CardProposal,
  answer: { ok: ProposalDecided } | { error: unknown },
): CardProposal {
  const base = { ...proposal, notice: "" };
  if ("ok" in answer) {
    const decided = answer.ok;
    if (decided.status === "dismissed") return { ...base, state: "dismissed" };
    if (decided.status === "undone") return { ...base, state: "undone" };
    return {
      ...base,
      state: "applied",
      outcome: {
        message: decided.message ?? "",
        link: safeLink(decided.link) ?? safeLink(decided.activity?.link),
        undoUntil: decided.activity?.undo_until ?? null,
      },
    };
  }
  const error = answer.error;
  if (!isApiError(error)) return { ...base, state: "failed", notice: errorMessage(t, error) };
  if (error.status === 404 || error.status === 410) return { ...base, state: "closed" };
  if (error.status === 409 && error.code === "running") {
    return { ...base, state: "failed", notice: error.detail || t("assistants.proposal.running") };
  }
  if (error.status === 409) {
    const state = stateOf(error.extra.status);
    return state === "applied" && base.outcome === null
      ? {
          ...base,
          state,
          outcome: { message: t("assistants.proposal.alreadyDone"), link: null, undoUntil: null },
        }
      : { ...base, state };
  }
  return { ...base, state: "failed", notice: errorMessage(t, error) };
}

/** The card or activity after an answer to `undo`. */
export function afterUndo<T extends CardProposal | CardActivity>(
  t: TFunction,
  item: T,
  answer: { ok: ProposalDecided } | { error: unknown },
): { item: T; undone: boolean; closed: boolean } {
  const base = { ...item, notice: "" };
  if ("ok" in answer) return { item: base, undone: true, closed: false };
  const error = answer.error;
  if (isApiError(error) && error.status === 409 && error.extra.status === "undone") {
    return { item: base, undone: true, closed: false };
  }
  if (isApiError(error) && error.status === 410) {
    return {
      item: { ...base, notice: t("assistants.proposal.undoExpired"), ...expiredUndo(item) },
      undone: false,
      closed: false,
    };
  }
  if (isApiError(error) && error.status === 404) return { item: base, undone: false, closed: true };
  return { item: { ...base, notice: errorMessage(t, error) }, undone: false, closed: false };
}

function expiredUndo(item: CardProposal | CardActivity): Partial<CardProposal & CardActivity> {
  if ("outcome" in item) {
    return item.outcome === null ? {} : { outcome: { ...item.outcome, undoUntil: null } };
  }
  return { undoUntil: null };
}
