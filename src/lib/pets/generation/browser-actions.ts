import {withBasePath} from "@/lib/base-path";
import {parseGenerationSubmission} from "./history";

async function actionFailure(response: Response) {
  let body: unknown;
  try { body = await response.json(); } catch { /* Older servers may omit the error body. */ }
  const code = body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : undefined;
  return {ok: false as const, status: response.status, code};
}

export async function confirmGeneration(generationId: string, animationPrompt: string, signal: AbortSignal) {
  const response = await fetch(withBasePath(`/api/pet-generations/${generationId}/confirm`), {
    method: "POST", cache: "no-store", signal,
    ...(animationPrompt ? {headers: {"Content-Type": "application/json"}, body: JSON.stringify({animationPrompt})} : {}),
  });
  if (!response.ok) return actionFailure(response);
  const {generation}: {generation: unknown} = await response.json();
  if (!generation || typeof generation !== "object" || !("generationId" in generation) || generation.generationId !== generationId ||
      !("baseConfirmed" in generation) || generation.baseConfirmed !== true || !("status" in generation) ||
      typeof generation.status !== "string" || !["queued", "generating", "processing", "completed", "failed"].includes(generation.status)) {
    throw new Error("invalid_confirmation_receipt");
  }
  const savedPrompt = "animationPrompt" in generation ? generation.animationPrompt : undefined;
  if (savedPrompt !== undefined && (typeof savedPrompt !== "string" || savedPrompt.length > 2000)) throw new Error("invalid_confirmation_receipt");
  return {ok: true as const, generation, animationPrompt: savedPrompt ?? ""};
}

export async function submitGenerationForReview(generationId: string, slug: string, metadataRevision: number | undefined, signal: AbortSignal) {
  const response = await fetch(withBasePath(`/api/pet-generations/${generationId}/submission`), {
    method: "PUT", headers: {"Content-Type": "application/json"}, body: JSON.stringify({slug, metadataRevision}),
    cache: "no-store", signal,
  });
  if (!response.ok) return actionFailure(response);
  const {submission}: {submission: unknown} = await response.json();
  const receipt = parseGenerationSubmission(submission);
  if (!receipt) throw new Error("invalid_submission_response");
  return {ok: true as const, receipt};
}
