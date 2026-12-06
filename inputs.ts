import { z } from "zod";

export const jjWorkspaceInputsSchema = z
  .union([
    z.object({ kind: z.literal("existing"), path: z.string().min(1) }).strict(),
    z
      .object({
        kind: z.literal("new").default("new"),
        target: z.string().trim().min(1, "Enter a revset to start from").max(4096).optional(),
      })
      .strict(),
  ])
  .default({ kind: "new" });
export type JjWorkspaceInputs = z.infer<typeof jjWorkspaceInputsSchema>;

export const jjCheckoutInputsSchema = z
  .union([
    z.object({ kind: z.literal("current").default("current") }).strict(),
    z
      .object({ kind: z.enum(["new", "edit"]), target: z.string().trim().min(1, "Enter a revset").max(4096) })
      .strict(),
  ])
  .default({ kind: "current" });
export type JjCheckoutInputs = z.infer<typeof jjCheckoutInputsSchema>;
