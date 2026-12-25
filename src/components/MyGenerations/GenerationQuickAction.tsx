"use client";

import {useRef, useState} from "react";
import {Button} from "@gravity-ui/uikit";
import {confirmGeneration, submitGenerationForReview} from "@/lib/pets/generation/browser-actions";
import {
  notifyGenerationHistory, notifyGenerationSubmission, parseHistoryGeneration,
  parseSubmissionNotice, rememberGenerationSubmission, type HistoryGeneration,
} from "@/lib/pets/generation/history";
import {suggestPublicPetSlug} from "@/lib/pets/public-slug";

export type ApplyActionStatus = (id: string, result: {generation: HistoryGeneration} | {unavailable: true}) => void;

export function GenerationQuickAction({generation, expiresAt, canRun, onStatus}: {
  generation: HistoryGeneration;
  expiresAt: number;
  canRun: () => boolean;
  onStatus: ApplyActionStatus;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const {generationId} = generation;
  const animate = generation.status === "awaiting_confirmation";

  async function run(button: HTMLButtonElement) {
    if (pending.current || !canRun() || Date.now() >= expiresAt) return;
    const focused = document.activeElement === button;
    pending.current = true;
    setBusy(true);
    setError("");
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 30_000);
    try {
      const result = animate
        ? await confirmGeneration(generationId, "", request.signal)
        : await submitGenerationForReview(generationId, suggestPublicPetSlug(generation.pet?.displayName ?? "") || "generated-pet", generation.metadata?.revision ?? 0, request.signal);
      // The loading button loses focus in Chrome and disappears after a successful action.
      if (focused && button.isConnected && (document.activeElement === document.body || document.activeElement === button)) {
        button.parentElement?.querySelector("a")?.focus({preventScroll: true});
      }
      if (!result.ok) {
        if (result.status === 404 || result.status === 410) {
          onStatus(generationId, {unavailable: true});
        } else if (result.code === "metadata_conflict") {
          setError("Данные питомца изменились. Обновите статусы и проверьте их перед отправкой.");
        } else if (animate && result.status === 429) {
          setError("Очередь занята. Попробуйте запустить анимацию позже.");
        } else {
          setError(animate ? "Не удалось запустить анимацию. Попробуйте позже." : "Не удалось отправить на ревью. Откройте питомца и проверьте данные.");
        }
        return;
      }
      if ("receipt" in result) {
        const notice = parseSubmissionNotice({generationId, expiresAt, submission: result.receipt});
        if (!notice) throw new Error("invalid_submission_notice");
        const deadline = new Date(expiresAt).toISOString();
        rememberGenerationSubmission(generationId, deadline, notice.submission);
        notifyGenerationSubmission(generationId, deadline, notice.submission);
      } else {
        const confirmed = parseHistoryGeneration(result.generation, generationId);
        if (!confirmed) throw new Error("invalid_generation_status");
        onStatus(generationId, {generation: confirmed});
        notifyGenerationHistory();
      }
    } catch {
      setError("Не удалось подтвердить результат. Обновите статусы перед повторной попыткой.");
    } finally {
      clearTimeout(timeout);
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    <Button type="button" view="action" loading={busy} disabled={busy || !canRun()} onClick={event => void run(event.currentTarget)}
      title={animate ? "Использовать стандартные движения" : "Использовать сохранённые данные и подобрать адрес по имени питомца"}>
      {animate ? "Запустить анимацию" : "Отправить на ревью"}
    </Button>
    {error && <p role="alert">{error}</p>}
  </>;
}
