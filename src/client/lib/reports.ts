import { useMutation } from "@tanstack/react-query";
import type { z } from "zod";
import type { reportTargetType } from "../../shared/schemas/common";
import { reportCreated } from "../../shared/schemas/moderation";
import { apiPost } from "./api";

/** Files a report through the one reports API every post type shares. */
export function useReport() {
  return useMutation({
    mutationFn: (input: {
      targetType: z.infer<typeof reportTargetType>;
      targetId: number;
      reason: string;
    }) => apiPost("/api/reports", reportCreated, input),
  });
}
